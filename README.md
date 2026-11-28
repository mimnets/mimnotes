# mimnotes

A small, self-hosted notes app you can install on your phone and computer (PWA).

- **Notes** in Markdown, with `[[wiki links]]` and to-do lists
- **Folders** inside folders, and **sub-notes** inside notes. One folder tree holds notes, links and secrets. Double-click a note in the list to edit it; use **⋯** on any row to move, rename or delete.
- **Journal**: one entry per day, with **reminders** (one-time or repeating) that alert you in the app and can **email you** through Resend
- **Links** with previews: title, description and picture are filled in for you (Open Graph). GitHub repos show stars and language; YouTube, X, TikTok, Vimeo and Spotify use their official embeds. YouTube videos play inside the app. **Tags** are suggested from the site, title and description, and you can filter by tag or folder.
- **Secrets**: API keys, passwords and variables, encrypted on your device, with a strong-passphrase generator
- **Import** from Obsidian, Logseq, Notion, Bear, Joplin, Evernote, Google Keep, Simplenote, Markdown/text/HTML files and .zip exports (**⋯ → Import notes**). **Folders and sub-pages are kept as they were.**
- **Bangla typing** (Avro phonetic): type `amar sOnar bangla` and get আমার সোনার বাংলা, word by word as you press space. Turn it on with the **A/অ** button or **Ctrl+M**.
- Works **offline**; changes sync when you are back online
- **More room to read**: drag the divider to resize the list, hide the list, collapse the sidebar, move the menu to the top (**⋯ → Menu at top**), or use **Full window** (`Esc` to leave)
- **Nightly backup to Google Drive** (30 days kept), connected from inside the app

No photo uploads: text and links only (link preview pictures are shown, loaded through your server).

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
 │    └─ every minute: reminder emails (Resend)            │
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
- **Forgot the sign-in password?** On the server: `rm data/auth.json && docker compose restart mimnotes`, then open the app to make a new one. Your notes are not touched. (A lost **Secrets passphrase** cannot be reset.)

## 4. Connect Google Drive (in the app)

**⋯ → Google Drive → Set up**, then:

1. Tap **Open Google sign-in** and choose your Google account.
2. Press **Allow**. Google then opens a page that **does not load** ("This site can't be reached", address starting with `http://127.0.0.1:53682/?state=…&code=…`). That is expected.
3. Copy that page's whole address from the address bar, paste it into the app, and tap **Finish**.

The app only gets Google's `drive.file` access: it can see the files it creates and nothing else in your Drive. Do the three steps within 10 minutes; the code in that address works only once.

In Google Drive you'll get a folder **mimnotes backup** with:

- `db/notes-YYYY-MM-DD.sqlite`: full snapshot each night, 30 days kept (the full restore file)
- `markdown/`: every note in its folders, journal entries, and `Links.md` (grouped by folder, with tags). Secrets are not included.

**⋯ → Back up now** makes a backup and uploads it right away. **⋯ → Google Drive → Manage** shows the last upload and has **Upload now** and **Disconnect**.

## 5. Email reminders (optional)

Reminders always alert you in the app (allow notifications when asked). To also get them by **email**:

1. Make a free account at [resend.com](https://resend.com) (100 emails a day).
2. In Resend: **API Keys → Create API key**, permission **Sending access**. Copy the key (it starts with `re_`).
3. In mimnotes: **⋯ → Email reminders → Set up**: paste the key, enter your email, **Send test email**, **Save**.

Until you add your own domain in Resend, keep the "from" as `onboarding@resend.dev`; Resend then only delivers to the address you signed up with. The key is stored in `data/email.json` on your server (not in the database, so it is never part of the Drive backups) and is never sent back to the app.

Then, in **Journal**, tap the bell (or the bell in a day's entry), set the time and repeat, and tick **Email me too**. Times use your server's `TZ`, so keep it the same as your phone's time zone.

## 6. Install on your devices

- **Android (Chrome)**: menu → *Add to Home screen* / *Install app*
- **Windows (Chrome/Edge)**: install icon in the address bar, or **⋯ → Install app on this device**

## Folders, sub-notes and import

- **Notes list → Folders view**: tap a folder to open it, **⋯** for *New note here*, *New folder inside*, *Rename*, *Move*, *Delete*. Double-click a folder to rename it.
- **Sub-notes**: **⋯ → Add a sub-note** on a note, or the sub-note button in the editor. A note with sub-notes opens like a folder.
- **Move** anything with **⋯ → Move…** or the **Move** link above a note's title. Type in the box to find a folder, or a note to put it under.
- Deleting a folder or a note never deletes what's inside: those move up one level.
- **Recent** shows all notes by last edit, with their folder.
- **Import** keeps the structure: Obsidian/Markdown folders become folders; Notion sub-pages, Obsidian folder notes (`Docker.md` next to `Docker/`) and Logseq `parent/child` pages become sub-notes; each Evernote `.enex` notebook becomes a folder. If you imported a vault before folders existed, import it again: notes that are already here are moved into their folders instead of copied.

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
cp backups/db/notes-2026-11-28.sqlite data/notes.sqlite     # or a file downloaded from Drive
docker compose start mimnotes
```

Devices pick the restored data up on their next sync. To start clean on a device, use **⋯ → Sign out of this device**, then sign in again.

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
| `TZ` | `UTC` | Time zone, e.g. `Asia/Dhaka` (backups and reminder times) |
| `BACKUP_TIME` | `02:00` | Nightly backup time |
| `BACKUP_KEEP_LOCAL` | `7` | Snapshots kept on the server |
| `BACKUP_KEEP_DAYS` | `30` | Days of snapshots kept in Google Drive |
| `RCLONE_REMOTE` | `gdrive` | rclone remote name |
| `RCLONE_DEST` | `mimnotes backup` | Folder in Google Drive |
| `UPLOAD_EVERY` | `3600` | Seconds between uploads to Drive |
| `RESEND_API_KEY`, `REMINDER_EMAIL_TO`, `REMINDER_EMAIL_FROM` | | Email settings, if you prefer `.env` to the app |
| `APP_URL` | | Link put in reminder emails (otherwise taken from the address you saved email settings from) |
| `COOKIE_SECURE` | `true` | Set `false` only for plain-http local testing |
| `SESSION_DAYS` | `90` | How long a device stays signed in |
| `TRUST_PROXY` | `true` | Use `X-Forwarded-For` for the login rate limit |

## Security notes

- Login is limited to 10 failed tries per IP every 15 minutes. Sessions are HttpOnly, SameSite=Strict cookies. The password is stored only as a scrypt hash (`data/auth.json`).
- All Markdown is sanitized and a strict Content-Security-Policy is set. Only YouTube's privacy-friendly player (`youtube-nocookie.com`) can be embedded.
- Link previews are fetched by the server for signed-in users only. It refuses private and internal addresses (including the cloud metadata address 169.254.169.254), re-checks every redirect, and limits size and time. Preview pictures are passed through the server, so the linked sites never see your devices.
- `./rclone/rclone.conf` holds the Google Drive token and `./data/email.json` the Resend key: keep the server folder private.
- To sign out every device at once, clear the saved sessions: `docker compose exec mimnotes node -e "new (require('node:sqlite').DatabaseSync)('/data/notes.sqlite').exec('DELETE FROM sessions')"`.

## Local development

```bash
COOKIE_SECURE=false node server/server.js      # first visit shows the welcome screen
# or: APP_PASSWORD=local-test-password COOKIE_SECURE=false node server/server.js
# open http://localhost:3000
```

Regenerate the PNG icons with `node tools/make-icons.mjs`.
