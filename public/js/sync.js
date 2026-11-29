// Offline-first data layer: every change is saved on the device first, then pushed to the server.
import * as db from './store.js';

export class AuthError extends Error {}

async function call(method, url, body) {
  const res = await fetch(url, {
    method,
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { 'X-Notes-App': '1', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  if (res.status === 401) throw new AuthError(data?.error || 'Please sign in');
  if (!res.ok && res.status !== 409) {
    const err = new Error(data?.error || `Server error ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return { status: res.status, data };
}

export { call as apiCall }; // for small API calls elsewhere (trash.js)

export const api = {
  login: (password) => call('POST', '/api/login', { password }),
  setupStatus: () => call('GET', '/api/setup'),
  setup: (password) => call('POST', '/api/setup', { password }),
  logout: () => call('POST', '/api/logout'),
  me: () => call('GET', '/api/me'),
  backup: () => call('POST', '/api/backup'),
  preview: (url) => call('GET', `/api/preview?url=${encodeURIComponent(url)}`),
  email: () => call('GET', '/api/email'),
  emailSave: (body) => call('POST', '/api/email', body),
  emailTest: () => call('POST', '/api/email/test'),
  drive: () => call('GET', '/api/drive'),
  driveConnect: () => call('POST', '/api/drive/connect'),
  driveFinish: (url) => call('POST', '/api/drive/finish', { url }),
  driveCancel: () => call('POST', '/api/drive/cancel'),
  driveUpload: () => call('POST', '/api/drive/upload'),
  driveDisconnect: () => call('POST', '/api/drive/disconnect'),
  restoreList: () => call('GET', '/api/restore'),
  restoreStart: (source, name) => call('POST', '/api/restore', { source, name }),
  changePassword: (current, password, signOutOthers) => call('POST', '/api/password', { current, password, signOutOthers }),
  push: () => call('GET', '/api/push'),
  pushSubscribe: (subscription) => call('POST', '/api/push/subscribe', { subscription }),
  pushUnsubscribe: (endpoint) => call('POST', '/api/push/unsubscribe', { endpoint }),
  pushTest: (endpoint) => call('POST', '/api/push/test', { endpoint }),
};

const newId = () => crypto.randomUUID().replace(/-/g, '');

export class Sync extends EventTarget {
  constructor() {
    super();
    this.items = new Map();
    this.state = 'idle'; // idle | syncing | offline | error | auth
    this.running = null;
    this.again = false;
    this.pushTimer = null;
  }

  async load() {
    for (const [id, item] of await db.entries('items')) this.items.set(id, item);
    for (const [id, p] of await db.entries('pending')) {
      if (p.op === 'put') this.items.set(id, { ...this.items.get(id), ...p.item });
      if (p.op === 'delete') this.items.delete(id);
    }
  }

  emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  setState(s, message = '') {
    this.state = s;
    this.emit('state', { state: s, message });
  }

  list(type) {
    return [...this.items.values()].filter((i) => i.type === type && !i.deleted);
  }

  get(id) {
    const it = this.items.get(id);
    return it && !it.deleted ? it : null;
  }

  async pendingCount() {
    return (await db.entries('pending')).length;
  }

  // Save locally now; push to the server shortly after.
  async save(fields) {
    const id = fields.id || newId();
    const prev = this.items.get(id);
    const now = Date.now();
    const item = {
      ...(prev || { createdAt: now, version: 0, title: '', body: '', url: '', day: '', parent: '' }),
      ...fields,
      id,
      updatedAt: now,
      deleted: false,
    };
    this.items.set(id, item);
    const pending = await db.get('pending', id);
    await db.put('pending', id, {
      op: 'put',
      item,
      baseVersion: pending ? pending.baseVersion : prev?.version || 0,
      queuedAt: now,
    });
    this.emit('change', { ids: [id] });
    this.schedulePush();
    return item;
  }

  async remove(id) {
    const prev = this.items.get(id);
    if (!prev) return;
    this.items.delete(id);
    const pending = await db.get('pending', id);
    const baseVersion = pending ? pending.baseVersion : prev.version || 0;
    if (baseVersion === 0) {
      await db.del('pending', id); // never reached the server
    } else {
      await db.put('pending', id, { op: 'delete', baseVersion, queuedAt: Date.now() });
    }
    await db.del('items', id);
    this.emit('change', { ids: [id] });
    this.schedulePush();
  }

  schedulePush(delay = 1500) {
    clearTimeout(this.pushTimer);
    this.pushTimer = setTimeout(() => this.sync(), delay);
  }

  sync() {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      do {
        this.again = false;
        this.setState('syncing');
        try {
          await this.push();
          await this.pull();
          this.setState('idle');
        } catch (err) {
          if (err instanceof AuthError) this.setState('auth', err.message);
          else if (err instanceof TypeError || !navigator.onLine) this.setState('offline');
          else this.setState('error', err.message);
          break;
        }
      } while (this.again);
      this.running = null;
    })();
    return this.running;
  }

  async push() {
    const queue = (await db.entries('pending')).sort((a, b) => a[1].queuedAt - b[1].queuedAt);
    for (const [id, p] of queue) {
      if (p.op === 'put') {
        const { status, data } = await call('PUT', `/api/items/${encodeURIComponent(id)}`, {
          item: p.item,
          baseVersion: p.baseVersion,
        });
        if (status === 409) await this.resolveConflict(id, p, data.item);
        else await this.acceptServer(id, data.item, p.queuedAt);
      } else if (p.op === 'delete') {
        const { status, data } = await call('DELETE', `/api/items/${encodeURIComponent(id)}?baseVersion=${p.baseVersion}`);
        await db.del('pending', id);
        if (status === 409) {
          // Edited on another device before this delete arrived: keep the newer version.
          await this.storeServer(data.item);
          this.emit('notice', { message: `"${data.item.title || 'An item'}" was changed on another device, so it was kept.` });
        } else if (data?.item) {
          await db.put('items', id, data.item);
        }
      }
    }
  }

  // Server confirmed our write. If the user typed more meanwhile, keep that edit queued on top of the new version.
  async acceptServer(id, serverItem, sentQueuedAt) {
    const current = await db.get('pending', id);
    await db.put('items', id, serverItem);
    if (current && current.queuedAt !== sentQueuedAt) {
      await db.put('pending', id, { ...current, baseVersion: serverItem.version });
      this.again = true;
      const local = this.items.get(id);
      if (local) local.version = serverItem.version;
    } else {
      await db.del('pending', id);
      this.items.set(id, serverItem);
    }
  }

  // Someone else changed this item first. Keep theirs and save ours as a copy, so nothing is lost.
  async resolveConflict(id, p, serverItem) {
    await db.del('pending', id);
    await this.storeServer(serverItem);
    if (p.item.type === 'vault') {
      this.emit('notice', { message: 'Secrets were already set up on another device. Unlock with that passphrase.' });
      this.emit('vault-replaced');
      return;
    }
    if (p.item.type === 'reminder') {
      // Two devices giving an old reminder its time zone at once: nothing worth telling.
      const same = (a, b) => a.title === b.title && a.body === b.body && a.day === b.day && a.meta?.time === b.meta?.time && a.meta?.repeat === b.meta?.repeat;
      if (!serverItem.deleted && same(serverItem, p.item)) return;
      this.emit('notice', { message: `Reminder "${serverItem.title || p.item.title}" was changed on another device. That version was kept.` });
      return;
    }
    if (p.item.type === 'folder') {
      // Folders: the other device's name wins; items inside are not affected.
      if (serverItem.deleted) this.emit('notice', { message: `Folder "${p.item.title?.startsWith('enc:') ? 'in Secrets' : p.item.title}" was deleted on another device. Its contents moved up a level.` });
      return;
    }
    if (serverItem.deleted || serverItem.body !== p.item.body || serverItem.title !== p.item.title || serverItem.url !== p.item.url) {
      const copy = { ...p.item };
      delete copy.id;
      delete copy.version;
      delete copy.seq;
      if (copy.type === 'note') copy.title = `${copy.title || 'Untitled'} (conflict copy)`;
      else if (copy.type === 'journal') copy.body = `> Conflict copy from this device\n\n${copy.body}`;
      await this.save(copy);
      this.emit('notice', { message: `"${serverItem.title || p.item.title || 'An item'}" was edited on two devices. Both versions were kept.` });
    }
  }

  async storeServer(item) {
    await db.put('items', item.id, item);
    if (item.deleted) this.items.delete(item.id);
    else this.items.set(item.id, item);
  }

  async pull() {
    let since = (await db.get('kv', 'seq')) || 0;
    const known = await db.get('kv', 'epoch');
    const changed = [];
    for (;;) {
      const { data } = await call('GET', `/api/changes?since=${since}`);
      if (data.behind || (known && data.epoch && data.epoch !== known)) return this.redownload(data.epoch);
      // A copy made before the server had epochs can't be checked: download it all once, quietly.
      if (!known && data.epoch && since > 0) return this.redownload(data.epoch, true);
      if (data.epoch && data.epoch !== known) await db.put('kv', 'epoch', data.epoch);
      for (const item of data.items) {
        if (await db.get('pending', item.id)) continue; // local edit wins until it is pushed
        await this.storeServer(item);
        changed.push(item.id);
      }
      since = data.seq;
      await db.put('kv', 'seq', since);
      if (!data.more) break;
    }
    if (changed.length) this.emit('change', { ids: changed, remote: true });
  }

  // The server's database was restored from a backup or replaced: drop this device's copy of the
  // server data and download it all again. Changes not yet sent (the outbox) are kept and sent after.
  async redownload(epoch, quiet = false) {
    const vaultBefore = this.list('vault')[0]?.body;
    await db.clear('items');
    await db.put('kv', 'seq', 0);
    if (epoch) await db.put('kv', 'epoch', epoch);
    else await db.del('kv', 'epoch');
    this.items.clear();
    await this.load(); // puts the outbox items back on top
    if (!quiet) this.emit('notice', { message: 'The data on the server was restored or moved, so this device downloaded everything again.' });
    await this.pull();
    this.emit('change', { ids: [...this.items.keys()], remote: true, all: true });
    if (this.list('vault')[0]?.body !== vaultBefore) this.emit('vault-replaced');
    if ((await this.pendingCount()) > 0) this.again = true;
  }

  async reset() {
    await db.clearAll();
    this.items.clear();
  }
}
