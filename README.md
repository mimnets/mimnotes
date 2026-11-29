# mimnotes

A small, self-hosted notes app you can install on your phone and computer (PWA).

- **Notes** in Markdown, with `[[wiki links]]` and to-do lists
- **Folders** inside folders, and **sub-notes** inside notes. One folder tree holds notes, links and secrets. Double-click a note in the list to edit it; use **⋯** on any row to move, rename or delete.
- **Journal**: one entry per day, with **reminders** (one-time or repeating) that show a **notification even when the app is closed** and can **email you** through Resend
- **Links** with previews: title, description and picture are filled in for you (Open Graph). GitHub repos show stars and language; YouTube, X, TikTok, Vimeo and Spotify use their official embeds. YouTube videos play inside the app. **Tags** are suggested from the site, title and description, and you can filter by tag or folder.
- **Files** in three sections, up to 500 MB each, in the same folders: **Audio** with a music player (queue, shuffle, repeat, speed, lock-screen controls), **Documents** (PDFs open in the browser's viewer) and **Media**: photos and videos (grid and full-screen viewer).
- **Secrets**: API keys, passwords and variables, encrypted on your device, with a strong-passphrase generator
- **Import** from Obsidian, Logseq, Notion, Bear, Joplin, Evernote, Google Keep, Simplenote, Markdown/text/HTML files and .zip exports (**⋯ → Import notes**). **Folders and sub-pages are kept as they were.**
- **Bangla typing** (Avro phonetic): type `amar sOnar bangla` and get আমার সোনার বাংলা, word by word as you press space. Turn it on with the **A/অ** button or **Ctrl+M**.
- Works **offline**; changes sync when you are back online
- **More room to read**: drag the divider to resize the list, hide the list, collapse the sidebar, move the menu to the top (**⋯ → Menu at top**), or use **Full window** (`Esc` to leave)
- **Nightly backup to Google Drive** (30 days kept), connected from inside the app

Files need the server: the list works offline, opening a file does not.

## How it works

```
 phone / laptop (PWA, works offline)
        │  HTTPS
        ▼
 your reverse proxy (Caddy / nginx / NPM)
        │  http://server:3000
        ▼
 ┌─────────────── docker compose on OCI ──────────────────┐
 │  mimnotes   Node server + SQLite (./data)               │
 │    ├─ 02:00 nightly: snapshot + Markdown → ./backups    │
 │    ├─ hourly: rclone copies ./backups → Google Drive    │
 │    └─ every minute: reminder notifications + emails     │
 └─────────────────────────────────────────────────────────┘
```

- Notes live in `./data/notes.sqlite` on your server. Each device keeps an offline copy.
- If the same note is edited on two devices, both versions are kept (one is named "… (conflict copy)").
- Secrets are encrypted in the browser (AES-256-GCM, key made from your Secrets passphrase with PBKDF2, 600,000 rounds). The server, the database and the Drive backups only ever hold encrypted data. Even which folder a secret is in is stored encrypted. **If you forget the Secrets passphrase, the secrets cannot be recovered.**
- No third-party JavaScript packages: Node's built-in SQLite, plus `marked`, `DOMPurify` and OmicronLab's [jsAvroPhonetic](https://github.com/torifat/jsAvroPhonetic) (MPL 1.1, unchanged) copied into `public/vendor`. The Docker image adds `rclone` from Alpine's packages for the Drive upload.

The images run on ARM64 (OCI Ampere) and x86-64.

## 1. Run it on the OCI server

```bash
git clone <this repo> mimnotes && cd mimnotes
cp .env.example .env
nano .env            # set TZ (e.g. Asia/Dhaka). Nothing else is required.
docker compose up -d --build
```

`curl http://127.0.0.1:3000/api/health` should print `{"ok":true}`.

## 2. Put it behind HTTPS (Nginx Proxy Manager)

The app only works over HTTPS: on plain `http://` browsers refuse its sign-in cookie (you are signed out right after signing in), its encryption and offline mode. Port 3000 only listens inside the server (`127.0.0.1`), so the proxy is the only way in.

**1. Let Nginx Proxy Manager reach mimnotes over a shared Docker network.** Find NPM's network:

```bash
docker ps --format '{{.Names}}'                       # find the NPM container's name
docker inspect <npm-container> -f '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}'
```

Next to `docker-compose.yml`, create `docker-compose.override.yml` (Compose picks it up automatically), with that network name:

```yaml
services:
  mimnotes:
    networks: [default, npm]
networks:
  npm:
    external: true
    name: npm_default        # the name you found above
```

Then `docker compose up -d --build --remove-orphans`.

**2. In NPM: Hosts → Proxy Hosts → Add Proxy Host**

- Domain name: your domain, or with no domain of your own your IP with dashes plus `.sslip.io`, e.g. `150-136-150-227.sslip.io`
- Scheme `http`, Forward Hostname `mimnotes`, Forward Port `3000`
- Turn on *Block Common Exploits*
- **SSL** tab: *Request a new SSL Certificate*, turn on *Force SSL* and *HTTP/2 Support*, agree, Save

NPM already sends `X-Forwarded-For`, which the login rate limit uses.

**3. Close port 3000.** In the OCI console, remove any ingress rule for port 3000. Only 80 and 443 (NPM) need to be open.

Using another proxy on the host itself (nginx, Caddy)? Forward to `http://127.0.0.1:3000`:

```nginx
location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

## 3. First start (in the browser)

Open `https://notes.example.com` **within an hour of starting the server**. The welcome screen makes two things for you on your device:

1. your **sign-in password**, and
2. your **Secrets passphrase**.

Save both (copy them into a password manager, or tap **Download both as a text file** and move it somewhere safe), tick **I have saved both**, and you're in.

- The welcome screen only appears until a password exists, and only for an hour after the server starts, so nobody else can claim a server you set up and forgot. If the hour passed, run `docker compose restart mimnotes` and reload.
- Prefer to set the password yourself? Put `APP_PASSWORD=…` in `.env`; the welcome screen is then skipped.
- **Change the sign-in password**: **⋯ → Change sign-in password**. It asks for the current one and signs out your other devices (untick to keep them signed in). If the password comes from `APP_PASSWORD` in `.env`, change it there instead.
- **Forgot the sign-in password?** On the server: `rm data/auth.json && docker compose restart mimnotes`, then open the app to make a new one. Your notes are not touched. (A lost **Secrets passphrase** cannot be reset.)
- **Unlock Secrets without typing**: when you unlock with the passphrase, leave **Unlock with fingerprint or face on this device next time** ticked. From then on that device unlocks with its fingerprint, face or PIN (Chrome on Android and Windows, Safari on iPhone/iPad with iOS 18+, recent Edge/Firefox). The passphrase is still needed once on each new device, after signing out, and if the passphrase is changed. On a device without this, the box reads **Remember on this device**: one tap unlocks, so only use it on a device that is yours alone. Turn it off on the unlocked Secrets page. Password managers can also save and fill the passphrase: it is saved under the name *mimnotes Secrets*, apart from the sign-in password.

## 4. Connect Google Drive (in the app)

**⋯ → Google Drive → Set up**, then:

1. Tap **Open Google sign-in** and choose your Google account.
2. Press **Allow**. Google then opens a page that **does not load** ("This site can't be reached", address starting with `http://127.0.0.1:53682/?state=…&code=…`). That is expected.
3. Copy that page's whole address from the address bar, paste it into the app, and tap **Finish**.

The app only gets Google's `drive.file` access: it can see the files it creates and nothing else in your Drive. Do the three steps within 10 minutes; the code in that address works only once.

In Google Drive you'll get a folder **mimnotes backup** with:

- `db/notes-YYYY-MM-DD.sqlite`: full snapshot each night, 30 days kept (the full restore file)
- `markdown/`: every note in its folders, journal entries, `Links.md` (grouped by folder, with tags) and `Reminders.md` (open ones first, then done). Secrets are not included.
- `markdown-removed/YYYY-MM-DD/`: Markdown files that were deleted or changed that day, as they were before. Kept 30 days, so a mistake never wipes the Drive copy.

A server whose database is empty (for example a new server before you copied your data in) does not back up or upload anything, so it cannot replace your good copies.

**⋯ → Back up now** makes a backup and uploads it right away. **⋯ → Google Drive → Manage** shows the last upload and has **Upload now** and **Disconnect**.

## 5. Reminder notifications and emails

**Notifications** (each device separately): **⋯ → Notifications on this device → Turn on**, and allow notifications when the browser asks. A test notification arrives right away. From then on every reminder shows up on that device at its time, even when mimnotes is closed. **Test** sends another one; **Turn off** stops them for that device. Signing out of a device stops its notifications too.

- **Android, Windows, Mac, Linux** (Chrome, Edge, Firefox): works in the browser or the installed app.
- **iPhone / iPad** (iOS 16.4 or newer): add mimnotes to the Home Screen first (Share → **Add to Home Screen**), open it from there, then turn notifications on.
- The server sends them through the browser's own push service (Google, Mozilla, Apple or Microsoft), encrypted so the service cannot read them. The server makes its keys on first start and keeps them, with the list of devices, in `data/push.json`.
- A notification is only sent up to an hour late (for example, after the server was down). While mimnotes is open you also see the reminder in the app.

To also get reminders by **email**:

1. Make a free account at [resend.com](https://resend.com) (100 emails a day).
2. In Resend: **API Keys → Create API key**, permission **Sending access**. Copy the key (it starts with `re_`).
3. In mimnotes: **⋯ → Email reminders → Set up**: paste the key, enter your email, **Send test email**, **Save**.

Until you add your own domain in Resend, keep the "from" as `onboarding@resend.dev`; Resend then only delivers to the address you signed up with. The key is stored in `data/email.json` on your server (not in the database, so it is never part of the Drive backups) and is never sent back to the app.

Then, in **Journal**, tap the bell (or the bell in a day's entry), set the time and repeat, and tick **Email me too**. Each reminder keeps the time zone of the device it was set on, so notifications and emails come at that clock time even if the server's `TZ` is different.

## 6. Install on your devices

- **Android (Chrome)**: menu → *Add to Home screen* / *Install app*
- **Windows (Chrome/Edge)**: install icon in the address bar, or **⋯ → Install app on this device**

## Folders, sub-notes and import

- **Notes list → Folders view**: tap a folder to open it, **⋯** for *New note here*, *New folder inside*, *Rename*, *Move*, *Delete*. Double-click a folder to rename it.
- **Folder order**: drag a folder by its grip (the six dots that appear next to **⋯**) up or down. Drop it on the middle of another folder to put it inside. On a phone, the grip works with a finger too, or use **⋯ → Move up / Move down**. New folders then go at the bottom; **⋯ → Sort these folders A–Z** goes back to alphabetical. The order syncs to all devices. With the keyboard: focus the grip and press ↑ / ↓.
- **Sub-notes**: **⋯ → Add a sub-note** on a note, or the sub-note button in the editor. A note with sub-notes opens like a folder.
- **Move** anything with **⋯ → Move…** or the **Move** link above a note's title. Type in the box to find a folder, or a note to put it under.
- Deleting a folder or a note never deletes what's inside: those move up one level.
- **Recent** shows all notes by last edit, with their folder.
- **Import** keeps the structure: Obsidian/Markdown folders become folders; Notion sub-pages, Obsidian folder notes (`Docker.md` next to `Docker/`) and Logseq `parent/child` pages become sub-notes; each Evernote `.enex` notebook becomes a folder. If you imported a vault before folders existed, import it again: notes that are already here are moved into their folders instead of copied.

## Files

**Files** in the sidebar, with **Audio**, **Documents** and **Media** under it (on phones and with a narrow sidebar, as tabs at the top of the page). Tap **Upload** or drop files on the page (several at once). **Upload folder** (computers and Android) takes a whole folder; to send several folders at once, drop them on the page. Folders keep their sub-folders: matching folders are made inside the folder picked on the page, and a folder with the same name there is reused. Three files go up at a time; `.DS_Store`, `Thumbs.db` and `desktop.ini` are skipped. They go into the folder picked in the folder box, and into the right section by type. Each file can be up to 500 MB (`MAX_FILE_MB` in `.env`).

- **Audio**: tap a track to play it; **Play all** / **Shuffle** play the tracks shown (folder and search apply), **+≡** adds one to the queue. The player stays at the bottom while you use the rest of the app: previous/next, play/pause, ±10 s, seek, speed (0.75–2×), volume, shuffle, repeat (off / all / one), and the queue (tap to jump, × to remove, Clear). On phones the lock screen and headphone buttons control it. The queue and position are remembered on each device; signing out clears them.
- **Documents**: PDFs open in a new tab; other files download.
- **Media** (photos and videos): a grid of pictures and video frames. Tap one for the full-screen viewer: ← / → (or swipe) for the previous and next one, videos play there, Esc closes. **⋯** on a tile: download, rename, move, delete.
- SVG, HEIC, MKV and similar are offered as downloads only (an SVG or HTML file could run code if shown).
- **⋯ → Upload or see files here** on a folder opens Files for that folder; the folder tree shows how many files a folder holds.
- **Rename, move, delete** with the buttons on each file. A deleted file stays on the server 30 more days, then it is removed.
- **Where they are**: on the server in `data/files/` (named by id), not in the database, so snapshots stay small. Google Drive gets every file **except videos** in `mimnotes backup/files/`, and `markdown/Files.md` says which id is which file. Videos are only on the server: they move with the `mimnotes` folder (see *Move to a new server*), but they are not in the Drive backup.
- **Uploads fail with "too large"** although the file is under 500 MB: raise the proxy's limit. In NPM: the proxy host → **Advanced** → `client_max_body_size 600m;` → Save.

## Bangla typing

Tap **A** (bottom of the side menu, or in the editor toolbar) or press **Ctrl+M**. It turns into **অ** and each word you type becomes Bangla when you press space or Enter. It follows the Avro Phonetic rules, the same as the Avro keyboard:

| Type | Get |
| --- | --- |
| `amar sOnar bangla` | আমার সোনার বাংলা |
| `ami tOmay valObashi.` | আমি তোমায় ভালোবাশি। |
| `kemon acho` | কেমন আছ |
| `Dhaka`, `2026` | ঢাকা, ২০২৬ |

Capital `O` gives ো (`sOnar` → সোনার; `sonar` → সনার). Links, emails, Markdown marks around a word, and fields like passwords, secret values, tags and web addresses are left alone. Press Ctrl+Z to undo a conversion. On a phone with a Bangla keyboard (Ridmik, Gboard Bangla), you don't need it; it is off by default and remembered per device.

## Restore from a backup

```bash
docker compose stop mimnotes
rm -f data/notes.sqlite data/notes.sqlite-wal data/notes.sqlite-shm
cp backups/db/notes-2026-11-28.sqlite data/notes.sqlite     # or a file downloaded from Drive (mimnotes backup/db/)
docker compose start mimnotes
```

The server notices that its database went back in time (log: *Sync epoch renewed*). Each device then downloads everything again on its next sync and says so. Changes a device had not sent yet are kept and sent after. Devices that signed in after that backup was made have to sign in again.

## Move to a new server

Your data is the `mimnotes` folder: `data/` (notes, files and videos, sign-in password, email settings, notification keys), `rclone/` (Google Drive connection), `backups/`, `.env` and `docker-compose.override.yml`. Moving the whole folder keeps everything: nobody has to sign in again, Drive keeps uploading to the same folder, and notifications keep working.

**1. New server:** install Docker and Nginx Proxy Manager, open ports 80 and 443 (see sections 1 and 2). Don't start mimnotes yet.

**2. Old server:** update it first (see *Update*) and let it run a minute, then stop the app (so the database is complete) and pack the folder:

```bash
cd ~/mimnotes && git pull && docker compose up -d --build    # skip if already up to date
docker compose stop
cd ~ && sudo tar czf mimnotes-move.tgz mimnotes
```

With many videos the archive can get big: check free space first (`du -sh ~/mimnotes/data/files`, `df -h ~`).

**3. Copy it over** (from your computer, or from the old server to the new one):

```bash
scp ubuntu@OLD-IP:~/mimnotes-move.tgz .
scp mimnotes-move.tgz ubuntu@NEW-IP:~/
```

**4. New server:** unpack and start:

```bash
cd ~ && sudo tar xzf mimnotes-move.tgz       # sudo keeps the owners and permissions of data/ and rclone/
cd mimnotes
nano docker-compose.override.yml             # only if NPM's network name differs on the new server
docker compose up -d --build
docker compose logs mimnotes | tail          # no "Sync epoch renewed" line = the data came across as it was
```

**5. Point your domain at the new server's IP** at your DNS provider (with `sslip.io`, the address changes with the IP: see *New domain* below). Wait until `ping your-domain` shows the new IP.

**6. NPM on the new server:** add the proxy host as in section 2. The SSL certificate can only be made once the domain points here. Then open the app: all your notes are there. Keep the old server stopped (don't delete it) for a few days, in case something was missed.

- **Same domain:** devices just carry on.
- **New domain:** browsers treat it as a new app. On each device open the new address, sign in, install it again, and turn on notifications and fingerprint unlock again. Your Secrets passphrase stays the same.
- **The old server is gone?** Set up the new server as in sections 1 and 2, but before `docker compose up` put the newest Drive snapshot in place: download `mimnotes backup/db/notes-YYYY-MM-DD.sqlite`, then `mkdir -p data && cp notes-YYYY-MM-DD.sqlite data/notes.sqlite`. Also copy Drive's `mimnotes backup/files/` folder into `data/files/` (the files keep their id names). Then start it and open the app within the hour: make a new sign-in password, connect Google Drive again (⋯ → Google Drive) and re-enter the email settings. Your notes and the Secrets passphrase are in the snapshot. Videos were never in Drive: they show in the list but say they are not on this server. Each device downloads everything again on its own; phones re-register for notifications the next time the app is opened.

## Update

```bash
git pull
docker compose up -d --build --remove-orphans
```

`--remove-orphans` removes the old `mimnotes-backup` container from earlier versions; uploading now happens inside `mimnotes`. An existing `./rclone/rclone.conf` keeps working.

## Settings (`.env`)

All optional.

| Variable | Default | Meaning |
| --- | --- | --- |
| `APP_PASSWORD` | (made in the app) | Sign-in password, at least 8 characters. Leave out to use the welcome screen. |
| `SETUP_WINDOW_MINUTES` | `60` | How long after start the welcome screen accepts a new password |
| `APP_PORT` | `3000` | Port the proxy forwards to |
| `APP_BIND` | `127.0.0.1` | Where port 3000 listens. Keep it; use `0.0.0.0` only for a proxy on another machine |
| `TZ` | `UTC` | Time zone, e.g. `Asia/Dhaka` (the nightly backup time; reminders use the time zone of the device that set them) |
| `BACKUP_TIME` | `02:00` | Nightly backup time |
| `BACKUP_KEEP_LOCAL` | `7` | Snapshots kept on the server |
| `BACKUP_KEEP_DAYS` | `30` | Days of snapshots kept in Google Drive |
| `RCLONE_REMOTE` | `gdrive` | rclone remote name |
| `RCLONE_DEST` | `mimnotes backup` | Folder in Google Drive |
| `UPLOAD_EVERY` | `3600` | Seconds between uploads to Drive |
| `MAX_FILE_MB` | `500` | Largest file you can upload (Files) |
| `RESEND_API_KEY`, `REMINDER_EMAIL_TO`, `REMINDER_EMAIL_FROM` | | Email settings, if you prefer `.env` to the app |
| `APP_URL` | | Link put in reminder emails (otherwise taken from the address you saved email settings from) |
| `PUSH_CONTACT` | (your app's address) | Contact sent to push services with each notification, `mailto:you@example.com` or `https://…` |
| `COOKIE_SECURE` | `true` | Set `false` only for plain-http local testing |
| `SESSION_DAYS` | `90` | How long a device stays signed in |
| `TRUST_PROXY` | `true` | Use `X-Forwarded-For` for the login rate limit |

## Security notes

- Login is limited to 10 failed tries per IP every 15 minutes. Sessions are HttpOnly, SameSite=Strict cookies. The password is stored only as a scrypt hash (`data/auth.json`).
- All Markdown is sanitized and a strict Content-Security-Policy is set. Only YouTube's privacy-friendly player (`youtube-nocookie.com`) can be embedded.
- Link previews are fetched by the server for signed-in users only. It refuses private and internal addresses (including the cloud metadata address 169.254.169.254), re-checks every redirect, and limits size and time. Preview pictures are passed through the server, so the linked sites never see your devices.
- `./rclone/rclone.conf` holds the Google Drive token, `./data/email.json` the Resend key and `./data/push.json` the notification keys: keep the server folder private.
- Notification subscriptions are only accepted for the known push services (Google, Mozilla, Apple, Microsoft), so a subscription can never make the server call another address.
- To sign out every other device, change the password in the app (**⋯ → Change sign-in password**). To sign out every device at once, clear the saved sessions: `docker compose exec mimnotes node -e "new (require('node:sqlite').DatabaseSync)('/data/notes.sqlite').exec('DELETE FROM sessions')"`.

## Local development

```bash
COOKIE_SECURE=false node server/server.js      # first visit shows the welcome screen
# or: APP_PASSWORD=local-test-password COOKIE_SECURE=false node server/server.js
# open http://localhost:3000
```

Regenerate the PNG icons with `node tools/make-icons.mjs`.
