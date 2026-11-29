# mimnotes: handoff

State as of 2026-11-29. Last commit: `20d9e78` ("Includes multiple files and folders uploads in the files section"). **Not committed yet:** the narrow-screen fix for the note editor bar and Menu at top (`public/js/editor.js`, `public/app.css`), **separate folders per page**, **files in notes**, **encrypted Secrets folder names**, `.gitattributes`, **thumbnails**, **notes in hand-set order**, **deleted files leave Drive**, **reminder time zones**, **Trash**, **views (list / grid / table + sort)**, **Files browsed by folder**, **Logs**, **uploads in parts**, README split into `docs/` (see below; `sw.js` → cache `v30`) and this file. For whoever picks this up next, person or agent. User-facing docs: a short `README.md` plus topic pages in `docs/` (setup, kiri, using, reminders, backups, troubleshooting, settings, security; `docs/kiri.md` = running at home with no domain through Kiri Share, with screenshots in `docs/images/kiri/`, private details blurred); keep README short and put details in docs/; this file covers status, how the code fits together and the traps.

## Status

Production: an OCI server behind Nginx Proxy Manager (NPM) with HTTPS, deployed with `git pull && docker compose up -d --build` in `/home/ubuntu/mimnotes`. Whether `f916db1` / `20d9e78` are deployed yet is not known here: ask the user.

| Area | State |
| --- | --- |
| Folders, sub-notes, current folder / Inbox | Done, tested locally |
| Import keeping folder structure | Done, tested locally |
| Link tags (suggested + filter) | Done, tested locally |
| Journal reminders: in-app alerts | Done, tested locally |
| Reminder emails (Resend) | Done. The user's real test email arrived (2026-11-28). A reminder email at its time not yet confirmed |
| Reminder notifications when the app is closed (Web Push) | Done. Tested locally in Chrome through Google's push service. Not yet tried in production, on Android or on iOS |
| Change sign-in password in the app | Done, tested locally |
| Reminders in the Markdown backup (`Reminders.md`) | Done, tested locally |
| Secrets quick unlock (fingerprint/face via passkey PRF, one-tap fallback) | Done. Tested in Chrome with a stand-in passkey and the real one-tap path. Real fingerprint prompt not tried on any device, nor in an installed PWA (see *Quick unlock in installed apps*) |
| Restore/move safety (sync epoch, empty-DB guard, Drive `markdown-removed/`) | Done. Restore tested end to end (server + Chrome device with an offline edit). rclone flags tested in the Docker image with local folders, not against real Drive |
| Readable addresses (`#/notes/shopping-list-3f335c27`, `#/journal/2026-11-28`, `#/files/audio`) | Done, tested in Chrome (Bangla titles, rename, old full-id links, back button) |
| **Uploads in parts** (files over 48 MB, for Cloudflare's 100 MB limit; a failed part is tried again) | **Uncommitted.** Tested: protocol with node (130 MB in 3 parts, a part sent twice = confirmed, out of order = 409, a part cut off then sent again, the saved file byte-identical), Chrome (220 MB in 5 parts through the Files page with part 2 dropped once: retried after 2 s, byte-identical; cancel mid-way: nothing added, parts removed on the server). Not yet tried through Cloudflare on the OCI server |
| **Logs** (⋯ → Logs: server + devices; filters Problems / Uploads / Player / Server; copy, download, clear) | **Uncommitted.** Tested: server lines (start, upload start / 25 % steps / done, an upload cut off at 20 of 60 MB logged with the reason), device lines in Chrome (an upload stuck at 3 % for 30 s via a stand-in XHR, play / a pause not from a button / a missing file with the server's 404 / slow loading), the dialog. Not tried on a phone with the screen locked (the case the player logging is for) |
| **Files browsed by folder** (folders + loose files at the top; go into a folder, path bar, ▸ open in place in List view) | **Uncommitted.** Tested in Chrome with real uploaded folders: top level, open in place (indented), go into a folder (path bar, Play all = 3 tracks, uploads go there), Up, grid tile and table folder rows, search finds files inside folders (with their path), each section only lists folders holding its kind (+ empty ones). The folder you are in is not in the address (Back button / reload go to the top) |
| **Views: List / Grid / Table + Sort** on Files (per section), Links, Secrets, Notes list | **Uncommitted.** Tested in Chrome (1440 px): every page and view, header sorting both ways (menu follows), choice kept after reload, long names cut with … (a 220 MB mix name had pushed the page sideways before the fix), secret Show in the table, note opened from the table is marked, Folders view hides Sort. Not seen at phone width (the window could not be resized): under 700 px tables hide the optional columns |
| **Trash** (⋯ → Trash: restore or delete forever, 30 days) | **Uncommitted.** Tested in Chrome: delete a note (real button), link, file, secret; restore a note (text, folder, server version) and a file (opens again); delete forever; empty trash (file bytes removed, others kept); secret name shown only when unlocked. Items deleted before this version are not in the trash (their text was already wiped) |
| **Reminder time zones** (`meta.tz`) | **Uncommitted.** Tested: `remind.js` against the old version on 40,000 random cases in `node:26-alpine` with TZ UTC / London / New York / Sydney / Dhaka (identical except one case where the old code was wrong: a 02:30 daily reminder starting on the skipped DST hour drifted to 03:30), zone cases (Dhaka, New York DST both ways and the skipped hour, Tokyo weekdays, London month ends), server drops an invalid tz, Chrome: old reminders get the device zone silently, dialog hint + keeping another zone, new ones get the device zone. Not tried: a real push/email at the time on a server whose TZ differs |
| **Deleted files leave Google Drive** (30 days after deleting) | **Uncommitted.** Tested: the rclone step with `rclone/rclone:1` on local folders (only listed files removed), `deletedIds` on a copy of a test DB (a file deleted today is kept, one deleted 31 days ago listed). Not run against real Drive |
| **Note order** (drag a note by its grip, onto a folder to move it; Move up/down, Sort these notes A–Z) | **Uncommitted.** Tested in Chrome with real mouse drags: reorder, drag into another folder, Move down, Sort A–Z (server keeps/clears `meta.order`), folder drag still works. Touch not tried |
| Folder order (drag by grip, Move up/down, Sort A–Z) | Done. Real mouse drags tested. Touch on a real phone not tried |
| Files: upload, download, rename, move, delete, 500 MB limit | Done. Server API tested with curl; Chrome tested with real files. NPM upload limit and Drive copy of files not tried |
| Files sub-menu: Audio / Documents / Media | Done, tested in Chrome (sidebar sub-items; tabs in the page when the sidebar is narrow) |
| Audio player (queue, shuffle, repeat, speed, ±10 s, Media Session) | Done, tested in Chrome with real WAV files. Lock-screen controls on a phone not tried |
| Media grid + full-screen viewer | Done, tested in Chrome (thumbnails, video frame, ←/→, video plays, tall photo fits). Swipe not tried |
| Folder upload (Upload folder button, drop several folders) | Done (`20d9e78`). Tested through `uploadFiles(entries)` with nested paths: folders made/reused, junk skipped, max 3 parallel. A real Explorer drop and the real folder picker not tried (automation can't do either) |
| **Narrow screens: note editor bar + Menu at top** | **Uncommitted.** The editor bar needed 528 px on a 375 px phone, so the page scrolled sideways to reach the buttons. Now: container query on `.editor`, ≤620 px moves sub-note / move / list / full window / delete (journal: reminder) into a ⋯ More menu. Measured in Chrome at 900 → 305 px, write and read mode, with the phone's Back button: always fits. Menu at top: icons only up to 920 px (needs 414 px; with labels 853 px). That media query not seen in a real narrow window yet |
| **Separate folders per page** (Notes / Links / Files / Secrets) | **Uncommitted.** Each folder has `meta.space`; each page shows and picks only its own folders. Old shared folders are split once by `spaces.js`. Tested locally in Chrome: split of mixed folders (notes + links in a sub-folder, links-only, empty), new Files folder + sub-folder from the filter's ⋯ menu, Move dialog lists only the page's folders, a secret in a Notes folder moved into a Secrets copy, Markdown backup. Not tried with real production data or two devices at once |
| **Files in notes** (📎 picker, paste/drop upload, pictures/audio/video/cards in read mode) | **Uncommitted.** Tested in Chrome: picker (picture, WAV, PDF), Markdown inserted on own lines, read mode (picture → viewer, audio card → player bar, PDF card opens a tab, link inside a sentence, missing file message), pasted picture uploaded to Files → "From notes" and placeholder replaced, delete warning names the note, editor bar fits from 900 to 305 px. Not tried: a real Ctrl+V of a screenshot, drop from Explorer onto the text, phones |
| **Secrets folder names encrypted** | **Uncommitted.** Tested in Chrome: existing plain names encrypted on unlock (server only has `enc:…`), new folder + rename through the UI, a plain name arriving later is encrypted again, locked → "Locked folder", passphrase change re-encrypts the names and they open with the new passphrase. Not tried with two devices |
| **Thumbnails** for pictures and videos (Media grid, pictures in notes, video posters) | **Uncommitted.** Tested in Chrome: old pictures get one on first view (81 KB PNG → 1 KB), a new 3000 px JPEG at upload (264 KB → 20 KB), a recorded WebM at upload and (after the first try failed) from the grid, reload shows thumbnails, server refuses PDFs, PNG data, missing header, signed out. Not tried: real phone photos (EXIF rotation), Safari (JPEG instead of WebP), big real videos |
| `app.js` split into modules | Done (29 files in `public/js`) |
| First-run setup (generated password + Secrets passphrase) | Done, tested locally |
| Google Drive set up in the app (rclone in image) | **Working in production**: `mimnotes backup/` has `db/`, `markdown/`, `last-backup.json` |
| Bangla phonetic typing (Avro) | Done, tested with real typing |

### Deploying the current work (user's side)

1. Commit and push (the user does this), `git pull && docker compose up -d --build` on the server.
2. First start of this version logs *Sync epoch renewed* once and every device re-downloads its data once, quietly. Expected.
3. If a file upload under 500 MB fails with "too large": NPM → the proxy host → **Advanced** → `client_max_body_size 600m;`.
4. Server and app must go out together (folder `meta.order`, `file` items and `/api/files` are new on both sides).
5. First start of the new app on any device splits shared folders once (toast: *Each page now has its own folders…*). Folders that held only secrets are split the first time Secrets is unlocked.
6. Files in notes need nothing on the server side (they use the existing `/api/files`).
7. After deploying, ask the user to try on each device: fingerprint unlock in Secrets (installed app), a real folder drop / Upload folder, the audio player's lock-screen controls on a phone, and the note editor on the phone (no sideways scrolling).

### Resolved: stale front end after deploy (2026-11-28)

After a deploy the browser kept getting the old front end while the container had the new one. Cause: NPM's proxy-level cache (**Cache Assets**) was serving a stale copy. The user fixed it in NPM.

If it ever comes back, compare the app and the proxy directly:

```bash
curl -s http://127.0.0.1:3000/js/notes.js | grep -c "New notes go to"   # from the app
curl -s https://<domain>/js/notes.js     | grep -c "New notes go to"    # through NPM; a mismatch = proxy cache
```

NPM on the OCI server: the mimnotes proxy host is `proxy-host-11` (container `ngnix-proxy-manager-app-1`, logs in `/data/logs/proxy-host-11_*.log`). `proxy-host-10` is an old host for the same domain pointing at a dead upstream (`:5320`) and can be deleted. Suggested Advanced settings for host 11: `client_max_body_size 600m; proxy_request_buffering off; proxy_read_timeout 600s; proxy_send_timeout 600s;`.

Keep **Cache Assets** off on the mimnotes proxy host (the service worker already handles caching; see `CACHE` in `public/sw.js`). With 29 front-end files, a proxy cache could serve a mix of old and new modules.

## Layout

```
server/
  server.js     HTTP server, auth (APP_PASSWORD or data/auth.json), /api/setup, /api/password, /api/files, routes,
                CSP, sync epoch (data/sync-state.json), requestTimeout 2 h
  db.js         node:sqlite store. items table (+ parent, meta), reminder_sent, sessions, meta (seq, epoch)
  backup.js     nightly snapshot + Markdown export (folder tree, Links.md, Reminders.md, Files.md); skips an empty DB
  drive.js      rclone: in-app Google sign-in (authorize + paste-back), hourly upload (db, markdown, files except video)
  reminders.js  every minute: push notifications (all reminders) + Resend emails ("Email me" ones)
  push.js       Web Push without dependencies: VAPID (ES256) + RFC 8291 aes128gcm; data/push.json
  files.js      Files tab uploads/downloads: data/files/<id>, Range, safe inline types, 30-day purge
  preview.js    link previews (SSRF-guarded)
public/js/
  app.js        entry: routing (go/render), sync events, startup; side-effect imports menu/importer/layout/reorder
  core.js       shared state: `sync`, `state`, `vault` (unlocked key + decrypted secrets), newId
  ui.js         $, el, fill, icon, dates, toast, confirm/name/action dialogs. Imports nothing from the app
  tree.js       folder tree: ancestors, parentId, buildTree (counts links/secrets/files), folderOptions, openSet,
                folder sort (byPosition); readable addresses: routeHash / resolveRoute
  folders.js    current folder, new/rename/move/delete folder, note & folder menus, folderFilter
  reorder.js    hand-set order of folders AND notes: drag by the grip (pointer events: mouse + touch; a note onto a folder
                moves it there), Move up/down, Sort A–Z, arrow keys on a grip
  notes.js      notes list (tree, recent, search), newNote
  journal.js    journal list, openDay
  editor.js     note/journal editor, full window, deleteItem; ⋯ More menu (editorMenu) for narrow bars
  reminders.js  reminder list + dialog, in-app alerts, email settings dialog
  links.js      links page, previews, tags
  sealed.js     encrypted Secrets folder names: sealName / openNames cache; ui.js noteTitle asks it via titleHooks
  devlog.js     this device's log lines (uploads, player, sync, page errors) → POST /api/logs, kept while offline
  logview.js    ⋯ → Logs dialog
  views.js      List / Grid / Table switch + Sort menu per page (localStorage mimnotes.views), sorting, dataTable() with sortable headers
  trash.js      ⋯ → Trash dialog: list (from the server), Restore, Delete forever, Empty trash
  thumbs.js     thumbnails: made in the browser (after upload from the File, or from the full picture/frame when none exists), PUT/GET /api/files/<id>/thumb
  attach.js     files in notes: 📎 picker dialog, uploads from a note (paste/drop/picker → Files "From notes"), clicks on files in read mode
  spaces.js     one-time (self-healing) split of folders shared by several pages; see *Folders per page*
  files.js      Files page: sections audio / docs / media (state.fileSection, #/files/<section>), uploads
                (files, folder picker, dropped folders; queue of 3), media grid + viewer (<dialog>)
  player.js     audio player bar + queue: one Audio element outside #app, Media Session, saved in localStorage
  secrets.js    Secrets UI (encryption itself is vault.js); quick unlock UI
  quickunlock.js  Secrets quick unlock on this device: passkey PRF or stored non-exportable key
  login.js      sign-in and first-run setup screens
  menu.js       options menu: backup, change password, sign out (also forgets quick unlock + player), install
  drive.js      Google Drive dialog
  notifications.js  Web Push on/off/test per device, resync on start
  layout.js     list width, hidden list, menu at top, sidebar, Bangla button
  importer.js   import dialog (parsers are in import.js)
  sync.js       offline-first sync (IndexedDB outbox, conflict copies, epoch re-download), api client
  import.js     Obsidian/Logseq/Notion/Evernote/Keep/Simplenote parsers → items with `folders: [...]`
  remind.js     reminder occurrence math in the reminder's time zone (meta.tz), shared by app AND server (server imports
                ../public/js/remind.js; db.js uses its validTz)
  vault.js      Secrets crypto (PBKDF2 → AES-GCM)
  tags.js, bangla.js, render.js, store.js   helpers
```

Module rules: `core.js` and `ui.js` must stay leaves (no imports from app modules), because other modules use their `const`s while loading. The other modules import each other in cycles; that is fine as long as top-level code only registers listeners and calls hoisted functions. Imported bindings are read-only: share mutable values as object properties (`state.x`, `vault.x`, `pushState.on`), never as reassigned `let`s across modules.

## Data model (one `items` table, synced as a change feed)

- Types: `note`, `journal`, `link`, `secret`, `vault`, `folder`, `reminder`, `file`.
- `parent` (column): folder id, or for a note also a note id (sub-note). Server keeps it for `note`, `link`, `folder`, `file`.
- **Secrets keep their folder inside the encrypted body** (`data.folder`) so the server never sees it.
- `meta` JSON: links `{description,image,site,tags[]}`; reminders `{time,repeat,email,done,tz}`, with `day` as start date (day + time are clock time in `tz`, an IANA zone from the device that saved it; see `remind.js`); folders `{order, space}` (server `cleanFolder`); notes `{order}` (server `cleanNote`, hand-set order among the notes next to it); files `{size,ext,kind,view}` (set only by the upload).
- Missing parents and parent loops (possible after offline moves on two devices) are shown at the top level: see `ancestors()` in `tree.js` and `makePathOf()` in `backup.js`. Nothing is ever deleted because of a bad parent.
- Deleting a folder or a note moves its children (notes, links, files, folders, secrets) up one level; it never deletes them.
- **Trash**: deleting turns the item into an empty tombstone (that is what syncs), so `store.remove` first copies its content into the `trash` table (`{title, body, url, day, meta, parent}`, not for `vault`). `GET /api/trash` lists rows whose item is still deleted (bodies cut to 300 characters, secrets whole so the app can decrypt the name); `POST /api/trash/<id>/restore` writes the content back as a new version (devices get it like any change; a file only if its bytes are still there); `DELETE /api/trash/<id>` and `DELETE /api/trash` remove rows for good, and a file's bytes + thumbnail at once. `files.purge()` also prunes trash rows older than 30 days, matching the file bytes. A restored item whose folder is gone shows at the top level.

## Files in notes: how it fits together

- In the note text a file is plain Markdown: `![name](/api/files/<id>)` for pictures, audio and video (shown in place), `[name](/api/files/<id>)` for PDFs and other files (a card when alone on a line, a normal link inside a sentence). `fileMarkdown()` in `attach.js` picks the form. The Markdown backup keeps these lines as they are.
- `render.js` (after DOMPurify) turns them into: picture in a link (`.note-image`), `<video controls>`, or a file card (`.file-card`, reusing `.link-card`). The name shown is always the file's current title (renames show). Unknown id → "File not found…" (deleted, or the list not synced yet). Every file node has `data-file-id` + `data-file-act` (`view` / `play` / `open` / `download`, from `fileAction()`); the hrefs also work alone (new tab or `?dl=1`).
- Clicks in read mode: `editor.js` `onPreviewClick` → `attach.js` `openFileFrom`: `view` opens the media viewer (`files.js` `openViewer`) with all pictures/videos of the note, `play` starts the player with all audio of the note, `open`/`download` follow the link.
- Adding: the 📎 tool (write mode) opens a picker of all Files (search, kind chips, newest first, 200 shown) with "Upload from this device". Paste (only when the clipboard has files and no text: copying from Word also carries a picture) and drop onto the textarea upload too. Uploads use `files.js` `putFile` (the same single-file upload the Files page uses) into the Files folder "From notes" (made when needed). A placeholder `![Uploading name…](uploading:…)` goes in at the cursor first and is replaced when the file is up, also when the note was closed meanwhile (then the saved body is changed), or removed if the upload fails.
- Deleting a file on the Files page names the notes that show it (`notesUsing`).

## Logs: how they fit together

- Server: every `log()` line also goes to `server/logs.js` (`DATA_DIR/logs.jsonl`, newest 3000 lines, rewritten past 4500). Level: a leading `[info] ` / `[warn] ` / `[error] ` (stripped), else guessed from words (`levelOf`) — give the level explicitly when a message contains user text (a file named "Cut off.mp3" was marked as a problem). Refused requests (413, validation) are logged too; aborted requests are not logged twice (the upload code logs them in words).
- Uploads ≥ 20 MB are logged on the server at start, every 25 % and at the end; a failure says how far it got and why (connection closed / too large / disk full). If a device shows an upload stuck while the server log has no "Upload started", the proxy (NPM) is holding the request (request buffering, size limit, Cloudflare's 100 MB).
- Devices (`devlog.js`): uploads ≥ 10 MB (start, stall = no progress 30 s, "all sent but no answer for 30 s" = a proxy holding it, done, failure with HTTP status + hint), the player (`player.js`: what played, pauses not asked for by a button = the phone/browser, plays the browser refused with the reason, media errors + a HEAD of the file for 401/404, waiting 10 s, background/freeze/resume, end of queue, tracks dropped from the queue), sync sign-out / failures, page errors. Sent in batches to `POST /api/logs` (50 per request; lines kept on the device while offline and shown in the dialog anyway).
- `GET /api/logs?limit=`, `DELETE /api/logs` (signed in only, like everything under /api).

## Thumbnails: how they fit together

- The server has no image library (no dependencies at all), so the **browser** makes thumbnails: max 960 px, WebP q0.8 (JPEG where `toBlob` can't make WebP, i.e. Safari), max 400 KB. `thumbs.js`.
- Made (1) right after an upload in `files.js` `putFile`, from the local `File` (`createImageBitmap`, or a `<video>` frame at 10 % / max 1 s; recordings with an endless duration use the first frame), so nothing is downloaded; (2) for files without one: `thumbImage` / `thumbVideo` ask for `/thumb`, on 404 show the full picture (or the video's first second) and make one from what is on screen. One try per file per page load (`made` set).
- Server (`server/files.js`): `PUT /api/files/<id>/thumb` (live image/video items only, JPEG/WebP checked by magic bytes, ≤ 400 KB, replaces the old one) and `GET` (404 when none; `no-cache` + ETag like files; CSP sandbox). Stored in `data/files/thumbs/<id>.webp|jpg`, not in the Drive copy (can be made again). `purge()` removes thumbnails of files deleted over 30 days ago or whose bytes are gone.
- Used by: the Media grid tiles, pictures in notes (`render.js`; tapping opens the full picture in the viewer), `poster` of videos in notes. The full-screen viewer always loads the full file.

## Folders per page: how it fits together

- A folder belongs to one page: `meta.space` = `notes` | `links` | `files` | `secrets` (missing = `notes`, i.e. made before this). Journal has no folders. Sub-folders take their parent's space (`newFolder(parent, space)`).
- `tree.js`: `folderSpace`, `spaceOf`, `foldersIn(space)`, `buildTree(space)`, `folderOptions(sel, {space})`, `liveFilter(v, space)`. `validParent` only accepts a folder of the child's own space, so an item in another page's folder shows at the top level (never lost).
- Notes keep their folder tree (drag, ⋯ menu). Links/Files/Secrets manage folders through the filter: New folder, and a ⋯ button (`folderMenu`) when a folder is picked: new folder inside, rename, move up/down, A–Z, move, delete.
- `spaces.js` `separateFolders()` runs (debounced) at start, after every sync change and after Secrets decrypt. Step 1: each folder without a space gets one from its contents (notes first, else the page with most items; empty = notes, but an empty-looking folder waits while Secrets are locked and secrets exist). Step 2: anything in a folder of another page moves into a copy of that folder for its own page: id `<folder id>-<space>`, same title/parent chain/order, so two devices make the same copy (folder conflicts keep the server's). Secrets are re-encrypted with the new folder (only while unlocked). Nothing is deleted. Afterwards the open list is redrawn and a toast says how many copies were made.
- Server: `cleanFolder` keeps `space`. Backup: only Notes folders become directories under `Notes/`; Links.md/Files.md use their own folder paths. An old app version still running somewhere would drop nothing (it sends meta back unchanged) but may put items into another page's folder; step 2 fixes that.
- **Secrets folder names are encrypted**: the title of a `secrets` folder is `enc:` + `encrypt(vault key, name)` (`sealed.js`). The server, Drive and logs only see that a folder exists, its parent and order. `ui.js` `noteTitle()` shows the name from an in-memory cache filled by `openNames()` (on unlock, in `decryptAll`, before `renderSecrets` draws pickers); locked → "Locked folder"; wrong passphrase → "Folder (saved with another passphrase)". New/rename go through `sealName` (needs the vault unlocked); names over 500 characters encrypted are shortened. `spaces.js` step 3 encrypts any plain-named Secrets folder while unlocked (folders made before this, or by an old app). Changing the passphrase re-encrypts folder names with the new key (refused if a name can't be opened). The split never makes a Secrets folder copy while locked.
- The split's page redraw is skipped while something is typed into the page (a half-written secret or link would be cleared); the lists still update.
- Known small risk: two devices unlocked at the same moment moving the same secret can make a conflict copy of that secret (re-encryption changes the body).

## Web Push: how it fits together

- Server keys (VAPID, P-256) are made on first start and stored with the device list in `data/push.json` (mode 600, not in backups). Deleting it makes new keys; devices then resubscribe on their next app start (`resyncPush` compares the key).
- `POST /api/push/subscribe` stores `{endpoint, keys, session}` where `session` is the hash of the sign-in session that made it. Devices whose session is gone (sign-out, password change with "sign out other devices", expiry) are dropped before each send. Logout also drops it right away and the client unsubscribes first.
- Endpoints are only accepted for Google (fcm), Mozilla, Apple and Microsoft (WNS) push hosts: an SSRF guard, since the server POSTs to that URL.
- The reminder tick sends one push per occurrence (`reminder_sent` row with occurrence `push@<iso>`; emails keep plain `<iso>`), only up to 1 hour late, with TTL so a late delivery expires. Same notification tag (`rem-<id>`) as the in-app alert, so they replace each other instead of doubling.
- `sw.js` handles `push`, `notificationclick` (opens `data.url`) and `pushsubscriptionchange` (re-posts the new subscription).
- Time zones: reminders made before `meta.tz` get the device's zone once (`reminders.js` `addTimeZones`, on every `checkReminders`); two devices doing that at once conflict, and `sync.js` keeps that quiet when only `tz` differs. Editing keeps the reminder's zone (the dialog says so when it is not the device's); emails write the time in that zone.
- iOS: only works when installed to the Home Screen (iOS 16.4+); the menu row says so on iPhone/iPad in Safari.

## Secrets quick unlock: how it fits together

- Unlocking with the passphrase and the box ticked derives the vault key once as exportable (`unlockVaultRaw`), keeps a non-exportable copy for use, and hands the raw bytes to `enableQuickUnlock`. The raw bytes are wiped afterwards, or when the vault locks.
- `prf` kind: a platform passkey is made (`navigator.credentials.create`, no server involved; the challenge is random and never checked). Its PRF output goes through HKDF into an AES-GCM key that wraps the vault key. Stored: credential id, PRF salt, IV, wrapped key. Without the fingerprint/face the stored data is useless.
- `tap` kind (no PRF on the device, or PRF not enabled on the new passkey): the non-exportable CryptoKey itself is stored. Anyone using the signed-in device can unlock.
- Stored in IndexedDB `kv` under `vault.quick`, together with the vault salt. A different salt (passphrase changed elsewhere), or a key that no longer opens the vault check, forgets the record and asks for the passphrase.
- Sign-out forgets it and tells the password manager the passkey is unused (`signalUnknownCredential`, where supported). Changing the passphrase on this device turns it off.
- Hidden `username` field "mimnotes Secrets" on the vault forms, so password managers keep the passphrase apart from the sign-in password.

### Quick unlock in installed apps (PWA)

WebAuthn works in installed web apps; nothing in the code depends on browser vs installed. Expected, not yet verified on devices:

- **Android, installed from Chrome:** same as Chrome; passkey in Google Password Manager, unlocked with the screen lock. PRF supported.
- **Windows, installed from Chrome/Edge:** Windows Hello. If that authenticator gives no PRF, the code falls back to `tap` and says so (toast).
- **iPhone/iPad, Add to Home Screen:** Face ID / Touch ID; PRF needs iOS 18+. The Home Screen app has its own storage (separate from Safari), so quick unlock is set up once inside it.
- Passkeys belong to the domain: a new domain means setting quick unlock up again (docs/backups.md, *Move to a new server*).
- Changing the passphrase (Secrets → Change passphrase) re-encrypts every secret, then saves the new vault settings last. If the tab dies midway, already re-encrypted secrets can't be opened with either passphrase (offered to the user as a fix; not requested).

## Restores and server moves: how it fits together

- Devices sync by change number (`seq`, in the DB `meta` table) and remember the last one they saw. A restored older DB hands out numbers devices think they already have, so they would skip changes.
- `server.js` keeps `data/sync-state.json` = `{epoch, seq}`, written after every write (`store.onChange`). On start, if the DB's epoch differs from the file, or the DB's seq is lower, or the file is missing, it makes a new epoch (`meta.epoch`) and logs *Sync epoch renewed*. Moving the whole folder keeps both, so nothing happens.
- `/api/changes` returns `epoch`, and `behind: true` when `since` > the DB's seq. The client (`sync.js` `pull`) calls `redownload()` when the epoch differs from the one it stored, or on `behind`: clears its `items` copy and `seq`, keeps the `pending` outbox, downloads all, shows a notice. A device with no stored epoch but `seq > 0` (made before this version) re-downloads once, quietly.
- Restoring also restores the `sessions` table: devices that signed in after the snapshot get signed out.
- `backup.run()` throws and `drive.upload()` skips when `store.itemCount()` is 0, so an empty new server cannot overwrite good copies. The Markdown `sync` to Drive uses `--backup-dir markdown-removed/<date>`, pruned after `BACKUP_KEEP_DAYS` (`delete --min-age` then `rmdirs --leave-root`; exit code 3 = folder not there yet, ignored).
- docs/backups.md has the step-by-step *Move to a new server* (whole folder with `tar`, or rebuild from a Drive snapshot + `files/`).

## Files: how it fits together

- `PUT /api/files/<id>?name=&parent=` with the raw body: streamed to `data/files/.tmp`, size counted against `MAX_FILE_MB` (also without Content-Length), renamed into place, then `store.put(id, {type:'file'…}, 0, fileMeta)` makes the item. `fileMeta` = `{size, ext, kind, view}` only comes from the upload: through sync a file item can't be created ("Upload the file first") and its meta is kept from the existing row.
- `GET /api/files/<id>[?dl=1]`: Range (206/416), `Cache-Control: private, no-cache` + ETag (so deleted files and signed-out devices don't open from cache). Inline only for `INLINE` types (`view: true`); everything else (SVG, HTML, HEIC, MKV…) `application/octet-stream` + attachment. Media/images get CSP `sandbox`; PDFs only `frame-ancestors 'none'`, since Chrome's PDF viewer breaks under `sandbox`/`object-src`.
- Deleting = normal tombstone. `files.purge()` (start + every 6 h) removes bytes of items deleted over 30 days ago and stale `.tmp`. Files with **no** item are kept (after a restore they are newer uploads).
- Drive: `copy data/files → <dest>/files --files-from backups/drive-files.txt` (live, non-video, on disk). Files deleted in the app over 30 days ago (same rule as `purge()`) are then removed from Drive: `delete <dest>/files --files-from backups/drive-files-removed.txt` (`store.deletedIds('file', …)`). Only ids the database knows as deleted are removed; unknown files in Drive (newer uploads after restoring an older DB) are left alone. Tested with `rclone/rclone:1` on local folders: only the listed top-level files go, exit 3 when the folder is missing (ignored). `Files.md` in the Markdown backup maps id → name/folder.
- Browsing: `state.fileFolder` is the folder you are in (`''` = top; no more 'all'). A level shows its sub-folders (those holding files of the section, or no files at all) and the files directly in it; List view can open folders in place (`openSet`, shared with the Notes tree). Search looks through the current folder and everything inside. Play all / Shuffle take the tracks of the current folder and all folders inside it, grouped by folder. Uploads go to the current folder. The path bar (`crumbs()`) replaces the folder select; folder options (rename, move, order, delete) are in ⋯ on each folder and in the path bar.
- Sections: `kind` audio → Audio, image/video → Media, pdf/other → Documents. Sidebar sub-items `.rail-sub` show only with the full sidebar (>1000 px, not collapsed, not menu-at-top); otherwise the in-page `.file-tabs` do the job. `#/files/<section>` sets `state.fileSection` (also kept in localStorage).
- **Big files go up in parts** (`putFile`: over 48 MB, parts of 48 MB) because the production domain goes through **Cloudflare**, whose free plan refuses any request over 100 MB (seen 2026-11-29: a 220 MB upload stuck at 4 %, never reached NPM; NPM's log showed client IPs 172.68.x.x = Cloudflare). Server: `PUT /api/files/<id>/part?n=&of=&size=&name=&parent=` (≤ 64 MB each, in order; a part sent again replaces what arrived of it, one already received is confirmed; after the last the total size is checked and the item made as for a normal upload), `GET …/part` = `{ next, bytes }` or `{ done, item }` (to carry on), `DELETE …/part` = cancelled. State in `data/files/.tmp/<id>.parts(.json)`, removed by `purge()` after a day without a new part. Client: a part with no answer / 409 / 408 / 429 / 5xx is tried again after 2, 5, 10, 20, 30 s (and waits for `online`), asking the server where to carry on first. Files up to 48 MB still go in one request.
- Uploads (`files.js`): XHR for progress, queue of 3 in parallel, summary line for batches, one toast at the end. Folders: the folder picker gives `webkitRelativePath`; a drop is walked with `webkitGetAsEntry` (entries must be taken synchronously in the `drop` handler; `readEntries` returns ~100 at a time, so it loops). `makeFolders` finds a folder with the same name (case-insensitive) under the same parent or makes one (at the bottom if that level has a hand-set order). Junk (`.DS_Store`, `Thumbs.db`, `desktop.ini`, `._*`) is skipped. After a 200 the item goes in with `sync.storeServer(item)` + a `change` event.
- Player (`player.js`): one `Audio` element, `#player` bar appended to `<body>` (outside `#app`, so it survives re-renders). Phone: sits above the bottom bar; when the bottom bar is hidden (notes/journal editor) `#app.has-detail[...] ~ .player` drops it down. Queue/track/position/rate/volume in `localStorage` `mimnotes.player`; `restorePlayer()` at startup, `resetPlayer()` on sign-out.

## Files on the server that are not in git

`.env`, `data/` (SQLite, `files/` uploaded files, `auth.json` password hash, `email.json` Resend key, `push.json` notification keys + devices, `sync-state.json` sync epoch + newest change number), `backups/` (also `drive-files.txt`), `rclone/` (Drive token), `docker-compose.override.yml` (joins NPM's Docker network). `git pull` does not touch them. Port 3000 is bound to `127.0.0.1` (`APP_BIND`), so only NPM can reach the app.

## Traps already hit (read before changing things)

1. **`replaceChildren(null)` prints "null".** Always use the `fill(node, ...kids)` helper in `ui.js`, which skips null/false. `el()` already skips them.
2. **`el()` used to drop `spellcheck: false`** (it skipped every `false` prop). It now special-cases it. Bangla typing relies on `spellcheck="false"` to stay out of secret, tag and URL fields.
3. **Drive upload marker:** an async IIFE that returns before its first `await` runs `finally` before the assignment `this.uploading = ...` finishes, which left the marker set forever and silently blocked every upload. Fixed with `await null` at the top of the IIFE plus an ownership token. Keep that pattern.
4. **HTTPS is required.** On plain http the session cookie (Secure) is dropped, so users are signed out right after signing in, and `crypto.subtle` / `randomUUID` / push / passkeys are unavailable. (`localhost` counts as secure for local tests.)
5. **First-run setup** only accepts a password for `SETUP_WINDOW_MINUTES` (60) after start, and only while none exists. Lost password: `rm data/auth.json` and restart. If `APP_PASSWORD` is set in `.env`, setup is skipped and in-app password change is refused (409) with a pointer to `.env`.
6. **Run rclone by hand as `-u node`** (`docker compose exec -u node mimnotes rclone --config /config/rclone/rclone.conf ...`). As root it can leave `rclone.conf` owned by root, which the app (user `node`) then cannot read.
7. **Windows dev box:** files must stay LF. Git Bash heredocs swallow or turn backslashes into real line breaks (`'\n'` inside a JS string broke `drive.js` once) and rewrite `/paths` in `docker exec`; use `MSYS_NO_PATHCONV=1`, and write edit scripts to a file with the Write tool, or use the Edit tool.
8. **Bump `CACHE` in `public/sw.js`** when changing front-end files (currently `v30`), and add new files to its `SHELL` list (all modules are listed). When testing locally, unregister the service worker and clear caches before reloading, or the old files keep loading.
9. **Don't answer a wrong password with 401 on signed-in routes.** The client treats any 401 as "session expired" and shows the sign-in screen. `/api/password` answers 403 for a wrong current password.
10. **Dialog forms with Cancel first:** Enter in a field presses the first submit button (Cancel). Each dialog handles Enter itself (`requestSubmit` on the real button) and checks `e.submitter`.
11. **`.sr-only` on an `<input>`** was overridden by the general `input[type=...]` width rule and made the page 2000px wide. `input.sr-only[type]` in `app.css` handles it.
12. **`rclone delete --rmdirs`** fails on folders that still hold newer files, which would mark every upload as failed. Use `delete --min-age` then `rmdirs --leave-root`.
13. **Local test data lives per origin (host + port) in the browser.** An old IndexedDB on a reused port looks like real data (this is how the restore bug was first seen). Use a new port or clear IndexedDB first.
14. **Scripted clicks don't count as a user gesture:** `audio.play()` after `element.click()` from a script is blocked; use a real click (or the computer tool) when testing playback.
15. **Readable addresses:** `history.replaceState` (used by `fixAddress`) does not fire `hashchange`; `state.route.id` is always the real item id, never the slug.
16. **Nothing in a bar may be wider than the screen.** The note editor bar once needed 528 px on a 375 px phone and the whole page scrolled sideways (also "Menu at top" in a narrow window). The editor bar now uses a container query on `.editor` (≤620 px: `wide-only` buttons move into the ⋯ More menu `editorMenu`); Menu at top shows icons only up to 920 px. When adding a button to a bar, check it at 320 px.
17. **Injected `<style>` tags are blocked by the app's CSP** (`style-src 'self'`). When testing layout from the console, set `element.style` instead.

## Test locally

```bash
COOKIE_SECURE=false PORT=3123 APP_PASSWORD=testpass12345 DATA_DIR=/tmp/mn/data BACKUP_DIR=/tmp/mn/backups node server/server.js
# without APP_PASSWORD the first visit shows the welcome screen
docker build -t mimnotes-test . && docker run --rm -p 3124:3000 -e COOKIE_SECURE=false mimnotes-test
```

- Push: on `http://localhost:<port>` in Chrome: ⋯ → Notifications → Turn on, then `await (await navigator.serviceWorker.getRegistration()).getNotifications()` in the console.
- Files: real test files can be made in the page (WAV built by hand, canvas → PNG/JPEG, `MediaRecorder` on a canvas → WebM) and put into `#filePicker` with a `DataTransfer`.
- Restore: upload notes, `POST /api/backup`, add more, stop, copy `backups/db/notes-<day>.sqlite` over `data/notes.sqlite`, start: the log says *Sync epoch renewed* and `/api/changes?since=<old seq>` answers `behind: true`.

No automated test suite exists; everything above was checked by hand in Chrome plus small Node/curl scripts.

## Planned (agreed with the user 2026-11-29, to do one at a time)

Suggested after the folders-per-page work; "files in notes" was done first. The rest, in the suggested order:

1. ~~`.gitattributes`~~ done (`* text=auto eol=lf`; the CRLF warnings are gone).
2. ~~Encrypt Secrets folder names~~ done (see *Folders per page*).
3. ~~Don't clear a half-typed secret on the folder-split redraw~~ done.
4. ~~Thumbnails~~ done (made in the browser; see *Thumbnails*).
5. ~~Notes in hand-set order~~ done (drag by the grip, or Move up/down in the note's ⋯ menu).
6. ~~Remove deleted files from Google Drive~~ done (30 days after deleting, like on the server).
7. ~~Reminder time zones~~ done (`meta.tz`; the server's `TZ` now only sets the nightly backup time).
8. ~~Trash with Restore~~ done (⋯ → Trash).
9. Real-device checks after deploying (see *Deploying*): fingerprint unlock in the installed app, lock-screen audio controls, the editor bar on a phone, a real folder drop, a real screenshot paste into a note.

## Not done / ideas

- Verify on real devices: fingerprint unlock (installed app on Android, Windows, iPhone), Menu at top icons-only in a narrow window, the editor bar on a 320 px phone.

- Folder upload: try a real Explorer/Finder drop and the real folder picker; Android folder picker support varies.
- Files: big video libraries make `tar` moves slow; rsync would be better. Thumbnails are made by browsers, so a file nobody has opened in the app yet has none.
- After a restore, items a device had that the snapshot lacks are dropped from that device (it mirrors the restored server). Recovering them would need a "keep my newer items" option.
- Push and quick unlock not yet tried on a real Android phone or iPhone (installed PWA). Watch `docker compose logs mimnotes | grep -i push` after the first reminder.
- Bangla: no dictionary/suggestions (riti's dictionary is ~4 MB); Avro spelling rules apply (`sOnar` → সোনার).

## Working with the user

- **Never commit or push.** The user always commits and pushes themselves, then deploys with `git pull` on the server. Don't offer to commit either; finish the change and list the changed files.
- The user's server-side work (NPM, OCI firewall, DNS) is done manually; give commands rather than bundling infrastructure (a bundled Caddy service was removed at their request).
- **Docs:** keep `README.md` short (what it is, quick start, update, links). Details go in `docs/*.md`; update the matching page with every feature or change (asked for 2026-11-29).
- They like work done one feature at a time ("one by one"), and plain-language summaries of what changed and what was or wasn't tested.
