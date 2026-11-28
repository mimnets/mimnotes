// Notifications when the app is closed (Web Push).
import { api } from './sync.js';
import { $, toast } from './ui.js';

// The server sends reminders to the browser's push service; the service worker shows them (see sw.js).
export const pushState = { on: false };

const isIOS = /iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

const runsInstalled = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

function keyBytes(b64url) {
  const bin = atob(b64url.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

// Was this subscription made with the server's current key? (It changes if push.json is deleted.)
function sameKey(sub, publicKey) {
  const have = sub.options?.applicationServerKey;
  if (!have) return true; // the browser does not say: assume so
  const a = new Uint8Array(have);
  const b = keyBytes(publicKey);
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

// The service worker registration, or null if it is not running (e.g. plain http).
async function pushReg() {
  if (!pushSupported()) return null;
  return Promise.race([navigator.serviceWorker.ready, new Promise((r) => setTimeout(() => r(null), 5000))]);
}

async function currentSub() {
  const reg = await navigator.serviceWorker?.getRegistration();
  return (await reg?.pushManager?.getSubscription()) || null;
}

async function subscribeDevice(reg) {
  const { data } = await api.push();
  let sub = await reg.pushManager.getSubscription();
  if (sub && !sameKey(sub, data.publicKey)) {
    await sub.unsubscribe();
    sub = null;
  }
  sub ||= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(data.publicKey) });
  await api.pushSubscribe(sub.toJSON());
  pushState.on = true;
  return sub;
}

async function enablePush() {
  const perm = await Notification.requestPermission(); // first, while the click still counts
  if (perm !== 'granted') {
    throw new Error(perm === 'denied' ? 'Notifications are blocked for this site. Allow them in the browser’s site settings, then try again.' : 'Notifications were not allowed.');
  }
  const reg = await pushReg();
  if (!reg) throw new Error('The app’s background worker is not running. Reload the page and try again.');
  const sub = await subscribeDevice(reg);
  await api.pushTest(sub.endpoint);
}

export async function disablePush() {
  const sub = await currentSub();
  if (sub) {
    try { await api.pushUnsubscribe(sub.endpoint); } catch { /* offline: the server drops it once the push service says it is gone */ }
    await sub.unsubscribe();
  }
  pushState.on = false;
}

// On start: make sure the server still has this device (it may have been reset, or the session changed).
export async function resyncPush() {
  if (!pushSupported() || Notification.permission !== 'granted') return;
  try {
    const sub = await currentSub();
    pushState.on = !!sub;
    if (sub) await subscribeDevice(await pushReg());
  } catch { /* offline: try again next start */ }
}

export async function showPushInfo() {
  const info = $('#pushInfo');
  const btn = $('#pushBtn');
  const test = $('#pushTestBtn');
  test.hidden = true;
  btn.hidden = false;
  btn.textContent = 'Turn on';
  if (!pushSupported()) {
    info.textContent = isIOS && !runsInstalled()
      ? 'On iPhone and iPad, add mimnotes to the Home Screen first (Share → Add to Home Screen), then turn this on from there.'
      : 'This browser cannot show notifications while mimnotes is closed.';
    btn.hidden = true;
    return;
  }
  if (Notification.permission === 'denied') {
    info.textContent = 'Blocked for this site. Allow notifications in the browser’s site settings first.';
    return;
  }
  const sub = await currentSub();
  pushState.on = !!sub && Notification.permission === 'granted';
  info.textContent = pushState.on ? 'On: reminders arrive even when mimnotes is closed' : 'Off: reminders only alert while mimnotes is open';
  btn.textContent = pushState.on ? 'Turn off' : 'Turn on';
  test.hidden = !pushState.on;
}

$('#pushBtn').addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  const turnOn = !pushState.on;
  btn.disabled = true;
  btn.textContent = turnOn ? 'Turning on…' : 'Turning off…';
  try {
    if (turnOn) {
      await enablePush();
      toast('Notifications are on. A test one is on its way.');
    } else {
      await disablePush();
      toast('Notifications are off for this device.');
    }
  } catch (err) {
    toast(err.message);
  } finally {
    btn.disabled = false;
    showPushInfo();
  }
});

$('#pushTestBtn').addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  btn.disabled = true;
  try {
    const sub = await currentSub();
    if (!sub) throw new Error('This device is not subscribed. Turn notifications on first.');
    await api.pushTest(sub.endpoint);
    toast('Test notification sent.');
  } catch (err) {
    toast(err.message);
  } finally {
    btn.disabled = false;
  }
});
