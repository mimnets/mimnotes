// End-to-end encryption for secrets and variables.
// The passphrase is turned into an AES-256-GCM key in the browser (PBKDF2-SHA256, 600k rounds).
// Only encrypted text is sent to the server, so the server and the Google Drive backups cannot read it.

export const VAULT_ID = 'mimnotesvault0001';
const CHECK = 'mimnotes-vault-check-v1';
const ITERATIONS = 600_000;
const te = new TextEncoder();
const td = new TextDecoder();

function toB64(bytes) {
  const arr = new Uint8Array(bytes);
  let s = '';
  for (let i = 0; i < arr.length; i += 0x8000) s += String.fromCharCode(...arr.subarray(i, i + 0x8000));
  return btoa(s);
}
const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function deriveKey(passphrase, salt, iterations, extractable = false) {
  const base = await crypto.subtle.importKey('raw', te.encode(passphrase.normalize('NFC')), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    base,
    { name: 'AES-GCM', length: 256 },
    extractable, // normally false: the key can never be exported from the browser
    ['encrypt', 'decrypt'],
  );
}

// Random passphrase like K7QM-X9TP-4HRW-N3CF-V8JD: 20 characters from 32 easy-to-read ones = 100 bits.
export function generatePassphrase(groups = 5, size = 4) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32 characters, no 0/O or 1/I
  const bytes = crypto.getRandomValues(new Uint8Array(groups * size));
  const chars = [...bytes].map((b) => alphabet[b % 32]); // 256 is a multiple of 32, so no bias
  const out = [];
  for (let g = 0; g < groups; g++) out.push(chars.slice(g * size, (g + 1) * size).join(''));
  return out.join('-');
}

export async function encrypt(key, value) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, te.encode(JSON.stringify(value)));
  return JSON.stringify({ v: 1, alg: 'AES-GCM', iv: toB64(iv), ct: toB64(ct) });
}

export async function decrypt(key, text) {
  const { iv, ct } = JSON.parse(text);
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(iv) }, key, fromB64(ct));
  return JSON.parse(td.decode(pt));
}

// Returns the key plus the vault settings to store (salt and an encrypted check value, never the passphrase).
export async function createVault(passphrase) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await deriveKey(passphrase, salt, ITERATIONS);
  const check = await encrypt(key, { check: CHECK });
  const body = JSON.stringify({ v: 1, kdf: 'PBKDF2-SHA256', iterations: ITERATIONS, salt: toB64(salt), check });
  return { key, body };
}

async function checkKey(key, cfg) {
  try {
    const c = await decrypt(key, cfg.check);
    return c.check === CHECK;
  } catch {
    return false;
  }
}

export async function unlockVault(passphrase, vaultBody) {
  const cfg = JSON.parse(vaultBody);
  const key = await deriveKey(passphrase, fromB64(cfg.salt), cfg.iterations);
  if (!(await checkKey(key, cfg))) throw new Error('Wrong passphrase');
  return key;
}

// Same, but also returns the raw key bytes once, so quick unlock (quickunlock.js) can keep it
// wrapped on this device. The key used from then on is a non-exportable copy.
export async function unlockVaultRaw(passphrase, vaultBody) {
  const cfg = JSON.parse(vaultBody);
  const exportable = await deriveKey(passphrase, fromB64(cfg.salt), cfg.iterations, true);
  if (!(await checkKey(exportable, cfg))) throw new Error('Wrong passphrase');
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', exportable));
  return { key: await importRawKey(raw), raw };
}

export const importRawKey = (raw) => crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);

// True when the key opens this vault (false after the passphrase was changed on another device).
export const keyFitsVault = (key, vaultBody) => checkKey(key, JSON.parse(vaultBody));
export const vaultSalt = (vaultBody) => JSON.parse(vaultBody).salt;
