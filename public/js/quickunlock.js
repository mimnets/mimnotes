// Quick unlock for Secrets on this device, so the passphrase is only typed once per device.
// - 'prf': fingerprint, face or device PIN. A passkey's PRF output (WebAuthn) unwraps the vault key,
//   so the key stored here is useless without the device's own unlock.
// - 'tap': where PRF is not available, the vault key itself is stored (non-exportable) and one tap unlocks.
// Stored in the app's IndexedDB 'kv' store, so signing out (sync.reset) forgets it.
import * as db from './store.js';
import { importRawKey, keyFitsVault, vaultSalt } from './vault.js';

const KV = 'vault.quick';
const INFO = new TextEncoder().encode('mimnotes vault quick unlock v1');
const rand = (n) => crypto.getRandomValues(new Uint8Array(n));

// Can this device do fingerprint/face unlock with PRF? null means "maybe": try it and see.
export async function prfSupport() {
  if (!window.PublicKeyCredential || !navigator.credentials) return false;
  try {
    if (PublicKeyCredential.getClientCapabilities) {
      const caps = await PublicKeyCredential.getClientCapabilities();
      if (caps.userVerifyingPlatformAuthenticator === false) return false;
      if ('extension:prf' in caps) return Boolean(caps['extension:prf']);
    }
    return (await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()) ? null : false;
  } catch {
    return false;
  }
}

// 'prf', 'tap' or null.
export async function quickKind() {
  const rec = await db.get('kv', KV).catch(() => null);
  return rec?.kind || null;
}

async function wrappingKey(prfOutput) {
  const base = await crypto.subtle.importKey('raw', prfOutput, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: INFO },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

async function prfGet(credId, prfSalt) {
  const cred = await navigator.credentials.get({
    publicKey: {
      challenge: rand(32), // nothing is checked by a server: the passkey is only used for its PRF output
      allowCredentials: [{ type: 'public-key', id: credId }],
      userVerification: 'required',
      timeout: 60_000,
      extensions: { prf: { eval: { first: prfSalt } } },
    },
  });
  const out = cred?.getClientExtensionResults().prf?.results?.first;
  if (!out) throw new Error('This device did not return the unlock key.');
  return out;
}

class NoPrf extends Error {}

async function setUpPrf(raw) {
  const prfSalt = rand(32);
  const cred = await navigator.credentials.create({
    publicKey: {
      rp: { name: 'mimnotes' },
      user: { id: rand(16), name: 'Secrets vault', displayName: 'mimnotes Secrets' },
      challenge: rand(32),
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'discouraged' },
      hints: ['client-device'],
      timeout: 60_000,
      extensions: { prf: { eval: { first: prfSalt } } },
    },
  });
  const ext = cred.getClientExtensionResults().prf;
  if (!ext?.enabled) {
    forgetPasskey(cred.rawId);
    throw new NoPrf();
  }
  const credId = new Uint8Array(cred.rawId);
  const out = ext.results?.first || (await prfGet(credId, prfSalt)); // some devices only answer on a second ask
  const iv = rand(12);
  const wrapped = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await wrappingKey(out), raw);
  return { kind: 'prf', credId, prfSalt, iv, wrapped };
}

// Turns quick unlock on. `raw` is the vault key from unlockVaultRaw. Returns { kind, fellBack }.
// Throws when the person cancels the fingerprint prompt.
export async function enableQuickUnlock(raw, vaultBody, want) {
  let rec = null;
  let fellBack = false;
  if (want === 'prf') {
    try {
      rec = await setUpPrf(raw);
    } catch (err) {
      if (!(err instanceof NoPrf)) {
        throw new Error(err?.name === 'NotAllowedError'
          ? 'Fingerprint unlock was not set up (cancelled, or not allowed here).'
          : `Fingerprint unlock could not be set up: ${err.message}`);
      }
      fellBack = true;
    }
  }
  if (!rec) rec = { kind: 'tap', key: await importRawKey(raw) };
  await db.put('kv', KV, { ...rec, vaultSalt: vaultSalt(vaultBody), at: Date.now() });
  return { kind: rec.kind, fellBack };
}

// Returns the vault key, or throws with a message to show (then the passphrase is needed).
export async function quickUnlock(vaultBody) {
  const rec = await db.get('kv', KV);
  if (!rec) throw new Error('Quick unlock is not set up on this device.');
  if (rec.vaultSalt !== vaultSalt(vaultBody)) {
    await forgetQuickUnlock();
    throw new Error('The passphrase was changed on another device. Type the new one.');
  }
  let key = rec.key;
  if (rec.kind === 'prf') {
    let out;
    try {
      out = await prfGet(rec.credId, rec.prfSalt);
    } catch (err) {
      throw new Error(err?.name === 'NotAllowedError' ? 'Not unlocked (cancelled). Try again or type the passphrase.' : err.message);
    }
    const raw = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: rec.iv }, await wrappingKey(out), rec.wrapped));
    key = await importRawKey(raw);
    raw.fill(0);
  }
  if (!key || !(await keyFitsVault(key, vaultBody))) {
    await forgetQuickUnlock();
    throw new Error('Quick unlock no longer fits this vault. Type the passphrase.');
  }
  return key;
}

// Tells the device's password manager the passkey is no longer used, where the browser supports it.
function forgetPasskey(credId) {
  try {
    if (!PublicKeyCredential.signalUnknownCredential) return;
    const b64url = btoa(String.fromCharCode(...new Uint8Array(credId))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    PublicKeyCredential.signalUnknownCredential({ rpId: location.hostname, credentialId: b64url }).catch(() => {});
  } catch { /* not supported */ }
}

export async function forgetQuickUnlock() {
  const rec = await db.get('kv', KV).catch(() => null);
  if (rec?.kind === 'prf') forgetPasskey(rec.credId);
  await db.del('kv', KV);
}
