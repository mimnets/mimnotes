# mimnotes

A small, self-hosted notes app you can install on your phone and computer (PWA).

- **Notes** in Markdown, with `[[wiki links]]` and to-do lists
- **Journal**: one entry per day
- **Links** with previews: title, description and picture are filled in for you (Open Graph). GitHub repos show stars and language; YouTube, X, TikTok, Vimeo and Spotify use their official embeds. YouTube videos play inside the app.
- **Secrets**: API keys, passwords and variables, encrypted on your device, with a strong-passphrase generator
- **Import** from Obsidian, Logseq, Notion, Bear, Joplin, Evernote, Google Keep, Simplenote, Markdown/text/HTML files and .zip exports (**⋯ → Import notes**)
- Works **offline**; changes sync when you are back online
- **More room to read**: drag the divider to resize the list, hide the list, collapse the sidebar, move the menu to the top (**⋯ → Menu at top**), or use **Full window** (`Esc` to leave)
- **Nightly backup to Google Drive** (30 days kept)

No photo uploads: text and links only (link preview pictures are shown, loaded through your server).

## How it works

```
 phone / laptop (PWA, works offline)
        │  HTTPS
        ▼
 your reverse proxy (Caddy / nginx / NPM)
        │  http://server:3000
        ▼
 ┌─────────────── docker compose on OCI ───────────────┐
 │  mimnotes          Node server + SQLite (./data)     │
 │    └─ 02:00 nightly: snapshot + Markdown → ./backups │
 │  mimnotes-backup   rclone: ./backups → Google Drive  │
 └──────────────────────────────────────────────────────┘
```

- Notes live in `./data/notes.sqlite` on your server. Each device keeps an offline copy.
- If the same note is edited on two devices, both versions are kept (one is named "… (conflict copy)").
- Secrets are encrypted in the browser (AES-256-GCM, key made from your vault passphrase with PBKDF2, 600,000 rounds). The server, the database and the Drive backups only ever hold encrypted data. **If you forget the vault passphrase, the secrets cannot be recovered.**
- No third-party packages: Node's built-in SQLite, plus `marked` and `DOMPurify` copied into `public/vendor`.

The images run on ARM64 (OCI Ampere) and x86-64.

## 1. Run it on the OCI server

```bash
git clone <this repo> mimnotes && cd mimnotes
cp .env.example .env
nano .env            # set APP_PASSWORD (long!), TZ, etc.
docker compose up -d --build
docker compose logs -f mimnotes
```

`curl http://127.0.0.1:3000/api/health` should print `{"ok":true}`.

## 2. Put it behind HTTPS

The app needs HTTPS to be installable and for Secrets to work. Point a subdomain (for example `mimnotes.mimnets.dpdns.org`) to your reverse proxy and forward it to port `3000`.

Caddy:

```
mimnotes.mimnets.dpdns.org {
    reverse_proxy 127.0.0.1:3000
}
```

nginx:

```nginx
location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

If your proxy runs in its own Docker container, use the server's private IP or a shared Docker network instead of `127.0.0.1`. Don't open port 3000 in the OCI security list: only the proxy needs it.

## 3. Connect Google Drive (once)

This uses [rclone](https://rclone.org/drive/). Choose the `drive.file` scope so rclone can only see the files it creates, not the rest of your Drive.

On the server:

```bash
mkdir -p rclone
docker run --rm -it -v "$PWD/rclone:/config/rclone" rclone/rclone:1 config
```

Answer: `n` (new remote) → name `gdrive` → storage `drive` → client_id and client_secret empty → scope **`drive.file`** → service_account_file empty → advanced config `n` → auto config **`n`**.

rclone then prints a command like `rclone authorize "drive" "eyJ..."`. Run that on your Windows PC, which has a browser:

```powershell
winget install Rclone.Rclone
rclone authorize "drive" "eyJ..."      # paste the exact command rclone printed
```

Sign in to Google, then copy the token it prints back into the server prompt. Finish with `y` and `q`. Then:

```bash
docker compose restart mimnotes-backup
docker compose logs -f mimnotes-backup     # should say "Upload finished"
```

In Google Drive you'll get a folder **mimnotes backup** with:

- `db/notes-YYYY-MM-DD.sqlite`: full snapshot each night, 30 days kept (the full restore file)
- `markdown/`: every note, journal entry and `Links.md` as readable files (secrets are not included)

You can also tap **⋯ → Back up now** in the app; the upload follows within an hour.

## 4. Install on your devices

Open `https://mimnotes.<your-domain>` and sign in with `APP_PASSWORD`.

- **Android (Chrome)**: menu → *Add to Home screen* / *Install app*
- **Windows (Chrome/Edge)**: install icon in the address bar, or **⋯ → Install app on this device**

## Choosing a vault passphrase

Use the **Generate a strong passphrase** button when you set up Secrets. It makes something like `K7QM-X9TP-4HRW-N3CF-V8JD` (100 bits of randomness) on your device. Save it in a password manager (Bitwarden, 1Password, Google Password Manager…) or write it on paper kept somewhere safe. It must be different from your sign-in password. Nobody, including the server, can recover it.

If you prefer to make your own: use 5 or more random words (for example by rolling dice with the EFF word list), not a sentence or a song lyric.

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
docker compose up -d --build
```

## Settings (`.env`)

| Variable | Default | Meaning |
| --- | --- | --- |
| `APP_PASSWORD` | (required) | Sign-in password, at least 8 characters |
| `APP_PORT` | `3000` | Port the proxy forwards to |
| `TZ` | `UTC` | Time zone, e.g. `Asia/Dhaka` |
| `BACKUP_TIME` | `02:00` | Nightly backup time |
| `BACKUP_KEEP_LOCAL` | `7` | Snapshots kept on the server |
| `BACKUP_KEEP_DAYS` | `30` | Days of snapshots kept in Google Drive |
| `RCLONE_REMOTE` | `gdrive` | rclone remote name |
| `RCLONE_DEST` | `mimnotes backup` | Folder in Google Drive |
| `UPLOAD_EVERY` | `3600` | Seconds between upload checks |
| `COOKIE_SECURE` | `true` | Set `false` only for plain-http local testing |
| `SESSION_DAYS` | `90` | How long a device stays signed in |
| `TRUST_PROXY` | `true` | Use `X-Forwarded-For` for the login rate limit |

## Security notes

- Login is limited to 10 failed tries per IP every 15 minutes. Sessions are HttpOnly, SameSite=Strict cookies.
- All Markdown is sanitized and a strict Content-Security-Policy is set. Only YouTube's privacy-friendly player (`youtube-nocookie.com`) can be embedded.
- Link previews are fetched by the server for signed-in users only. It refuses private and internal addresses (including the cloud metadata address 169.254.169.254), re-checks every redirect, and limits size and time. Preview pictures are passed through the server, so the linked sites never see your devices.
- To sign out every device at once, clear the saved sessions: `docker compose exec mimnotes node -e "new (require('node:sqlite').DatabaseSync)('/data/notes.sqlite').exec('DELETE FROM sessions')"`.

## Local development

```bash
APP_PASSWORD=local-test-password COOKIE_SECURE=false node server/server.js
# open http://localhost:3000
```

Regenerate the PNG icons with `node tools/make-icons.mjs`.
