# mimnotes: handoff

State as of 2026-11-28 (on top of commit `855e58a`; the changes below are not committed yet). For whoever picks this up next, person or agent. User-facing setup lives in `README.md`; this file covers status, how the code fits together and the traps.

## Status

Running on an OCI server behind Nginx Proxy Manager (NPM) with HTTPS. Deployed with `git pull && docker compose up -d --build` in `/home/ubuntu/mimnotes`.

| Area | State |
| --- | --- |
| Folders, sub-notes, current folder / Inbox | Done, tested locally |
| Import keeping folder structure | Done, tested locally |
| Link tags (suggested + filter) | Done, tested locally |
| Journal reminders: in-app alerts | Done, tested locally |
| Reminder emails (Resend) | Done; Resend API round trip tested with a fake key. Real send not yet tried by the user |
| **Reminder notifications when the app is closed (Web Push)** | New. Tested end to end locally in Chrome through Google's push service (test push and a reminder sent by the server tick). Not yet tried in production, on Android, or on iOS |
| **Change sign-in password in the app** | New. API and dialog tested locally (wrong current, mismatch, other devices signed out) |
| **Reminders in the Markdown backup** (`Reminders.md`) | New. Tested locally |
| **Secrets quick unlock** (fingerprint/face via passkey PRF, one-tap fallback) | New. Tested in Chrome with a stand-in passkey (real fingerprint prompt not tried) and the real one-tap path; not yet tried on a phone |
| **Restore/move safety** (sync epoch, empty-DB guard, Drive `markdown-removed/`) | New. Restore tested end to end (server + Chrome device with an offline edit); rclone flags tested in the Docker image with local folders, not against real Drive |
| **Readable addresses** (`#/notes/shopping-list-3f335c27`, `#/journal/2026-11-28`) | New. Tested in Chrome: Bangla titles, rename updates the address, old full-id links and stale titles still open the note, back button |
| **Folder order** (drag, Move up/down, A–Z) | New. Tested in Chrome with real mouse drags (before/inside), menu, keyboard path not clicked, server stores `meta.order`. Touch not tried on a real phone |
| **Files tab** (upload, play/show, PDF, download, rename, move, delete) | New. Tested: server API with curl (limit incl. chunked, Range, 416, HTML/SVG forced download, file item can't be made or resized through sync, 30-day keep); in Chrome real WAV/WebM/PNG/PDF made in the page: upload with progress, drop on page, audio seek, video play, image, PDF in Chrome's viewer, Bangla name, folder count, rename/move/delete. Not tried: NPM upload limit, phones, Drive copy of files (rclone `--files-from` not run against Drive) |
| **Files sections + audio player + photo viewer** | New. Tested in Chrome with real WAV/JPEG/WebM made in the page: auto-advance, end of queue, repeat all wrap, speed, remove from queue, restore after reload (track + position), Play all / Shuffle, row highlight; grid thumbnails and video frame, viewer ←/→ wrap, video plays, tall photo fits. Not tried: lock-screen controls on a phone, swipe |
| **Folder upload** (Upload folder button, drop several folders) | New. Tested in Chrome through `uploadFiles(entries)` with nested paths: folders made/reused in the picked folder, junk skipped, max 3 parallel, summary + one toast, server has all. Not tried with a real Explorer drop or the real folder picker (automation can't do either) |
| **`app.js` split into modules** | New. Every area clicked through in Chrome with no errors; Docker image builds and starts |
| First-run setup (generated password + Secrets passphrase) | Done, tested locally |
| Google Drive set up in the app (rclone in image) | **Working in production**: `mimnotes backup/` has `db/`, `markdown/`, `last-backup.json` |
| Bangla phonetic typing (Avro) | Done, tested with real typing |

### Resolved: stale front end after deploy (2026-11-28)

After a deploy the browser kept getting the old front end while the container had the new one. Cause: NPM's proxy-level cache (**Cache Assets**) was serving a stale copy. The user fixed it in NPM.

If it ever comes back, compare the app and the proxy directly:

```bash
curl -s http://127.0.0.1:3000/js/notes.js | grep -c "New notes go to"   # from the app
curl -s https://<domain>/js/notes.js     | grep -c "New notes go to"    # through NPM; a mismatch = proxy cache
```

Keep **Cache Assets** off on the mimnotes proxy host (the service worker already handles caching; see `CACHE` in `public/sw.js`). This matters more now that the front end is 17 files: a proxy cache could serve a mix of old and new modules.

## Layout

```
server/
  server.js     HTTP server, auth (APP_PASSWORD or data/auth.json), /api/setup, /api/password, routes, CSP
  db.js         node:sqlite store. items table (+ parent, meta), reminder_sent, sessions
  backup.js     nightly snapshot + Markdown export (folder tree, Links.md, Reminders.md)
  drive.js      rclone: in-app Google sign-in (authorize + paste-back), hourly upload
  reminders.js  every minute: push notifications (all reminders) + Resend emails ("Email me" ones)
  push.js       Web Push without dependencies: VAPID (ES256) + RFC 8291 aes128gcm; data/push.json
  files.js      uploads/downloads for the Files tab: data/files/<id>, Range, safe inline types, 30-day purge
  preview.js    link previews (SSRF-guarded)
public/js/
  app.js        entry: routing (go/render), sync events, startup; imports menu/importer/layout for their listeners
  core.js       shared state: `sync`, `state`, `vault` (unlocked key + decrypted secrets), newId
  ui.js         $, el, fill, icon, dates, toast, confirm/name/action dialogs. Imports nothing from the app
  tree.js       folder tree queries: ancestors, parentId, buildTree, folderOptions, openSet;
                readable addresses: routeHash / resolveRoute (#/notes/<title-slug>-<first 8 of id>, #/journal/<day>)
  folders.js    current folder, new/rename/move/delete folder, note & folder menus, folderFilter
  notes.js      notes list (tree, recent, search), newNote
  journal.js    journal list, openDay
  editor.js     note/journal editor, full window, deleteItem
  reminders.js  reminder list + dialog, in-app alerts, email settings dialog
  links.js      links page, previews, tags
  secrets.js    Secrets UI (encryption itself is vault.js)
  login.js      sign-in and first-run setup screens
  menu.js       options menu: backup, change password, sign out, install
  drive.js      Google Drive dialog
  notifications.js  Web Push on/off/test per device, resync on start
  layout.js     list width, hidden list, menu at top, sidebar, Bangla button
  importer.js   import dialog (parsers are in import.js)
  sync.js       offline-first sync (IndexedDB outbox, conflict copies), api client
  import.js     Obsidian/Logseq/Notion/Evernote/Keep/Simplenote parsers → items with `folders: [...]`
  remind.js     reminder occurrence math, shared by app AND server (server imports ../public/js/remind.js)
  quickunlock.js  Secrets quick unlock on this device (see below)
  files.js      Files page: sections Audio / Documents / Photos & videos (state.fileSection), upload (XHR
                for progress), drop on page, photo grid + full-screen viewer (<dialog>), rename/move/delete
  player.js     audio player bar + queue: one Audio element outside #app, Media Session, saved in localStorage
  reorder.js    folder order: drag by the grip (pointer events: mouse + touch), Move up/down, Sort A–Z.
                Saved as folder meta.order (1, 2, 3… renumbered per level); no order = A–Z after the ordered ones
  tags.js, bangla.js, vault.js, render.js, store.js   helpers (vault.js = Secrets crypto)
```

Module rules: `core.js` and `ui.js` must stay leaves (no imports from app modules), because other modules use their `const`s while loading. The other modules import each other in cycles; that is fine as long as top-level code only registers listeners and calls hoisted functions. Imported bindings are read-only: share mutable values as object properties (`state.x`, `vault.x`, `pushState.on`), never as reassigned `let`s across modules.

## Web Push: how it fits together

- Server keys (VAPID, P-256) are made on first start and stored with the device list in `data/push.json` (mode 600, not in backups). Deleting it makes new keys; devices then resubscribe on their next app start (`resyncPush` compares the key).
- `POST /api/push/subscribe` stores `{endpoint, keys, session}` where `session` is the hash of the sign-in session that made it. Devices whose session is gone (sign-out, password change with "sign out other devices", expiry) are dropped before each send. Logout also drops it right away and the client unsubscribes first.
- Endpoints are only accepted for Google (fcm), Mozilla, Apple and Microsoft (WNS) push hosts: an SSRF guard, since the server POSTs to that URL.
- The reminder tick sends one push per occurrence (`reminder_sent` row with occurrence `push@<iso>`; emails keep plain `<iso>`), only up to 1 hour late, with TTL so a late delivery expires. Same notification tag (`rem-<id>`) as the in-app alert, so they replace each other instead of doubling.
- `sw.js` handles `push`, `notificationclick` (opens `data.url`) and `pushsubscriptionchange` (re-posts the new subscription).
- iOS: only works when installed to the Home Screen (iOS 16.4+); the menu row says so on iPhone/iPad in Safari.

## Secrets quick unlock: how it fits together

- Unlocking with the passphrase and the box ticked derives the vault key once as exportable (`unlockVaultRaw`), keeps a non-exportable copy for use, and hands the raw bytes to `enableQuickUnlock`. The raw bytes are wiped afterwards, or when the vault locks.
- `prf` kind: a platform passkey is made (`navigator.credentials.create`, no server involved; the challenge is random and never checked). Its PRF output goes through HKDF into an AES-GCM key that wraps the vault key. Stored: credential id, PRF salt, IV, wrapped key. Without the fingerprint/face the stored data is useless.
- `tap` kind (no PRF on the device, or PRF not enabled on the new passkey): the non-exportable CryptoKey itself is stored. Anyone using the signed-in device can unlock.
- Stored in IndexedDB `kv` under `vault.quick`, together with the vault salt. A different salt (passphrase changed elsewhere), or a key that no longer opens the vault check, forgets the record and asks for the passphrase.
- Sign-out forgets it and tells the password manager the passkey is unused (`signalUnknownCredential`, where supported). Changing the passphrase on this device turns it off.
- Hidden `username` field "mimnotes Secrets" on the vault forms, so password managers keep the passphrase apart from the sign-in password.

## Restores and server moves: how it fits together

- Devices sync by change number (`seq`, in the DB `meta` table) and remember the last one they saw. A restored older DB hands out numbers devices think they already have, so they would skip changes.
- `server.js` keeps `data/sync-state.json` = `{epoch, seq}`, written after every write (`store.onChange`). On start, if the DB's epoch differs from the file, or the DB's seq is lower, or the file is missing, it makes a new epoch (`meta.epoch`) and logs *Sync epoch renewed*. Moving the whole folder keeps both, so nothing happens.
- `/api/changes` returns `epoch`, and `behind: true` when `since` > the DB's seq. The client (`sync.js` `pull`) calls `redownload()` when the epoch differs from the one it stored, or on `behind`: clears its `items` copy and `seq`, keeps the `pending` outbox, downloads all, shows a notice. A device with no stored epoch but `seq > 0` (made before this version) re-downloads once, quietly.
- Restoring also restores the `sessions` table: devices that signed in after the snapshot get signed out.
- `backup.run()` throws and `drive.upload()` skips when `store.itemCount()` is 0, so an empty new server cannot overwrite good copies. The Markdown `sync` to Drive uses `--backup-dir markdown-removed/<date>`, pruned after `BACKUP_KEEP_DAYS` (`delete --min-age` then `rmdirs --leave-root`; exit code 3 = folder not there yet, ignored).

## Files: how it fits together

- `PUT /api/files/<id>?name=&parent=` with the raw body: streamed to `data/files/.tmp`, size counted against `MAX_FILE_MB` (also without Content-Length), renamed into place, then `store.put(id, {type:'file'…}, 0, fileMeta)` makes the item. `fileMeta` = `{size, ext, kind, view}` only comes from the upload: through sync a file item can't be created ("Upload the file first") and its meta is kept from the existing row.
- `GET /api/files/<id>[?dl=1]`: Range (206/416), `Cache-Control: private, no-cache` + ETag (so deleted files and signed-out devices don't open from cache). Inline only for `INLINE` types; everything else `application/octet-stream` + attachment. Media/images get CSP `sandbox`; PDFs only `frame-ancestors 'none'`, since Chrome's PDF viewer breaks under `sandbox`/`object-src`.
- Deleting = normal tombstone. `files.purge()` (start + every 6 h) removes bytes of items deleted over 30 days ago and stale `.tmp`. Files with **no** item are kept (after a restore they are newer uploads).
- Drive: `copy data/files → <dest>/files --files-from backups/drive-files.txt` (live, non-video, on disk). Copy only: deleted files stay in Drive. `Files.md` in the Markdown backup maps id → name/folder.
- `server.requestTimeout` is 2 h (Node's default 5 min would cut slow uploads).
- Client: `files.js`; uploads via XHR for progress, then `sync.storeServer(item)` + `change` event. The item syncs to other devices like any other.

## Data model (one `items` table, synced as a change feed)

- Types: `note`, `journal`, `link`, `secret`, `vault`, `folder`, `reminder`.
- `parent` (column): folder id, or for a note also a note id (sub-note). Only `note`/`link`/`folder` have it server-side.
- **Secrets keep their folder inside the encrypted body** (`data.folder`) so the server never sees it.
- `meta` JSON: links `{description,image,site,tags[]}`; reminders `{time,repeat,email,done}`, with `day` as start date; folders `{order}` (server `cleanFolder`).
- Missing parents and parent loops (possible after offline moves on two devices) are shown at the top level: see `ancestors()` in `tree.js` and `makePathOf()` in `backup.js`. Nothing is ever deleted because of a bad parent.
- Deleting a folder or a note moves its children up one level; it never deletes them.

## Files on the server that are not in git

`.env`, `data/` (SQLite, `files/` uploaded files, `auth.json` password hash, `email.json` Resend key, `push.json` notification keys + devices, `sync-state.json` sync epoch + newest change number), `backups/`, `rclone/` (Drive token), `docker-compose.override.yml` (joins NPM's Docker network). `git pull` does not touch them. Port 3000 is bound to `127.0.0.1` (`APP_BIND`), so only NPM can reach the app.

## Traps already hit (read before changing things)

1. **`replaceChildren(null)` prints "null".** Always use the `fill(node, ...kids)` helper in `ui.js`, which skips null/false. `el()` already skips them.
2. **`el()` used to drop `spellcheck: false`** (it skipped every `false` prop). It now special-cases it. Bangla typing relies on `spellcheck="false"` to stay out of secret, tag and URL fields.
3. **Drive upload marker:** an async IIFE that returns before its first `await` runs `finally` before the assignment `this.uploading = ...` finishes, which left the marker set forever and silently blocked every upload. Fixed with `await null` at the top of the IIFE plus an ownership token. Keep that pattern.
4. **HTTPS is required.** On plain http the session cookie (Secure) is dropped, so users are signed out right after signing in, and `crypto.subtle` / `randomUUID` / push are unavailable. (`localhost` counts as secure for local tests.)
5. **First-run setup** only accepts a password for `SETUP_WINDOW_MINUTES` (60) after start, and only while none exists. Lost password: `rm data/auth.json` and restart. If `APP_PASSWORD` is set in `.env`, setup is skipped and in-app password change is refused (409) with a pointer to `.env`.
6. **Run rclone by hand as `-u node`** (`docker compose exec -u node mimnotes rclone --config /config/rclone/rclone.conf ...`). As root it can leave `rclone.conf` owned by root, which the app (user `node`) then cannot read.
7. **Windows dev box:** files must stay LF. Git Bash heredocs swallow backslashes and rewrite `/paths` in `docker exec`; use `MSYS_NO_PATHCONV=1`, or write scripts to a file first (this bit twice again on 2026-11-28).
8. Bump `CACHE` in `public/sw.js` when changing front-end files (currently `v17`), and add new files to its `SHELL` list (all modules are listed).
11. **`.sr-only` on an `<input>`** was overridden by the general `input[type=...]` width rule and made the page 2000px wide. `input.sr-only[type]` in `app.css` handles it.
9. **Don't answer a wrong password with 401 on signed-in routes.** The client treats any 401 as "session expired" and shows the sign-in screen. `/api/password` answers 403 for a wrong current password.
10. **Dialog forms with Cancel first:** Enter in a field presses the first submit button (Cancel). Each dialog handles Enter itself (`requestSubmit` on the real button) and checks `e.submitter`.

## Test locally

```bash
COOKIE_SECURE=false PORT=3123 DATA_DIR=/tmp/mn/data BACKUP_DIR=/tmp/mn/backups node server/server.js
# first visit shows the welcome screen; or set APP_PASSWORD=... to skip it
docker build -t mimnotes-test . && docker run --rm -p 3124:3000 -e COOKIE_SECURE=false mimnotes-test
```

Push can be tested on `http://localhost:<port>` in Chrome (secure context): ⋯ → Notifications → Turn on, then check `await (await navigator.serviceWorker.getRegistration()).getNotifications()` in the console.

No automated test suite exists; everything above was checked by hand in Chrome plus small Node scripts (e.g. `remind.js` occurrence math; push encryption decrypted back per RFC 8291 from the browser side).

## Not done / ideas

- After a restore, items a device had that the snapshot lacks are dropped from that device (it mirrors the restored server). Recovering them from a device would need a "keep my newer items" option.
- The first start of the epoch version logs *Sync epoch renewed* once (no `sync-state.json` yet), and every existing device re-downloads once, quietly. Expected.
- Files: deleted files are never removed from Drive (copy only). Big video libraries make `tar` moves slow; rsync would be better. No thumbnails; no in-note embedding of files yet (`[[file]]` or a picker in the editor would be the next step).
- Push not yet tried on a real Android phone, iPhone (installed PWA), or Firefox/Edge. Watch `docker compose logs mimnotes | grep -i push` after the first reminder.
- Reminder times use the server's `TZ`; a device in another time zone gets them at the server's clock time.
- Bangla: no dictionary/suggestions (riti's dictionary is ~4 MB); Avro spelling rules apply (`sOnar` → সোনার).
- No `.gitattributes`: git on Windows warns "LF will be replaced by CRLF". Adding `* text=auto eol=lf` would make the LF rule (trap 7) automatic.

## Working with the user

- Don't commit or push unless asked. The user commits and pushes themselves, then deploys with `git pull` on the server.
- The user's server-side work (NPM, OCI firewall) is done manually; give commands rather than bundling infrastructure (a bundled Caddy service was removed at their request).
