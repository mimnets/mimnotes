# Setup

[← Back to README](../README.md)

```
 phone / laptop (installed app, works offline)
        │  HTTPS
        ▼
 Cloudflare (optional) → Nginx Proxy Manager
        │  http://mimnotes:3000
        ▼
 docker compose: mimnotes (Node + SQLite in ./data)
   ├─ 02:00 nightly backup → ./backups
   ├─ hourly copy to Google Drive (rclone)
   └─ every minute: reminder notifications and emails
```

Runs on ARM64 (OCI Ampere) and x86-64.

## 1. Run it on the server

```bash
git clone <this repo> mimnotes && cd mimnotes
cp .env.example .env
nano .env            # set TZ (e.g. Asia/Dhaka). Nothing else is required.
docker compose up -d --build
curl http://127.0.0.1:3000/api/health      # prints {"ok":true}
```

## 2. HTTPS with Nginx Proxy Manager (NPM)

The app only works over HTTPS (sign-in, encryption and offline mode need it). Port 3000 only listens inside the server, so the proxy is the only way in.

**Join NPM's Docker network.** Find its name:

```bash
docker ps --format '{{.Names}}'                       # the NPM container's name
docker inspect <npm-container> -f '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}'
```

Create `docker-compose.override.yml` next to `docker-compose.yml`:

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

**Add the proxy host** (NPM → Hosts → Proxy Hosts → Add):

- Domain: yours, or your IP with dashes plus `.sslip.io` (e.g. `150-136-150-227.sslip.io`)
- Scheme `http`, Forward Hostname `mimnotes`, Forward Port `3000`, turn on *Block Common Exploits*
- **SSL** tab: request a certificate, turn on *Force SSL* and *HTTP/2*
- **Advanced** tab (for big uploads):

  ```
  client_max_body_size 600m;
  proxy_request_buffering off;
  proxy_read_timeout 600s;
  proxy_send_timeout 600s;
  ```

- Leave **Cache Assets** off (the app caches its own files).

**Close port 3000** in the OCI console. Only 80 and 443 need to be open.

**No domain or no public server?** Use [Kiri](kiri.md) instead of NPM: it gives a home computer or Raspberry Pi a public HTTPS link.

**Cloudflare in front?** That works. Big files are uploaded in parts of 48 MB, below Cloudflare's 100 MB limit.

Another proxy on the host (nginx, Caddy)? Forward to `http://127.0.0.1:3000` with the `Host`, `X-Forwarded-For` and `X-Forwarded-Proto` headers.

## 3. First start

Open your address **within an hour of starting the server**. The welcome screen makes:

1. your **sign-in password**, and
2. your **Secrets passphrase**.

Save both (password manager, or **Download both as a text file**), tick **I have saved both**, done.

- Missed the hour? `docker compose restart mimnotes` and reload.
- Prefer your own password? Put `APP_PASSWORD=…` in `.env`.
- Change it later: **⋯ Settings → Account → Change sign-in password**.
- Forgot it: `rm data/auth.json && docker compose restart mimnotes`, then make a new one. Notes are not touched. A lost **Secrets passphrase** cannot be reset.

## 4. Install on your devices

- **Android (Chrome)**: menu → *Install app*
- **Windows / Mac (Chrome, Edge)**: install icon in the address bar, or **⋯ Settings → Account → Install app on this device**
- **iPhone / iPad (Safari)**: Share → *Add to Home Screen*

Then connect [Google Drive](backups.md) and turn on [reminders](reminders.md).

## Commands on each system

The commands on these pages are written for a Linux server. Here are the same first steps for each system. You need Git and Docker: [Docker Engine](https://docs.docker.com/engine/install/) on Linux, [Docker Desktop](https://www.docker.com/products/docker-desktop/) on Mac and Windows (start it first). To try it on your own computer, also set `COOKIE_SECURE=false` in `.env`, then open `http://localhost:3000`.

**Linux and Mac** (Terminal: bash or zsh):

```bash
git clone <this repo> mimnotes && cd mimnotes
cp .env.example .env
nano .env                       # Mac: or  open -e .env  (TextEdit)
docker compose up -d --build
curl http://127.0.0.1:3000/api/health      # prints {"ok":true}
```

**Windows PowerShell** (it does not know `&&` or `nano`):

```powershell
git clone <this repo> mimnotes; cd mimnotes
Copy-Item .env.example .env
notepad .env
docker compose up -d --build
(Invoke-RestMethod http://127.0.0.1:3000/api/health).ok      # prints True
```

**Windows Command Prompt** (cmd):

```bat
git clone <this repo> mimnotes && cd mimnotes
copy .env.example .env
notepad .env
docker compose up -d --build
curl http://127.0.0.1:3000/api/health
```

**Translating other commands** from these pages:

| Linux / Mac | PowerShell | Command Prompt |
| --- | --- | --- |
| `a && b` | `a; if ($?) { b }` | `a && b` |
| `cp a b` | `Copy-Item a b` | `copy a b` |
| `rm -f a` | `Remove-Item a -ErrorAction SilentlyContinue` | `del a` |
| `nano .env` | `notepad .env` | `notepad .env` |
| `curl -s URL` | `Invoke-RestMethod URL` | `curl -s URL` |
| `NAME=value command` | `$env:NAME='value'; command` | `set "NAME=value" && command` |

## Local development

Without Docker (Node 24 or newer):

```bash
COOKIE_SECURE=false node server/server.js      # Linux / Mac; first visit shows the welcome screen
```

```powershell
$env:COOKIE_SECURE='false'; node server/server.js      # PowerShell
```

```bat
set "COOKIE_SECURE=false" && node server\server.js
```

Add `APP_PASSWORD=…` the same way to skip the welcome screen. Then open `http://localhost:3000`.

No packages to install: Node's built-in SQLite, plus `marked`, `DOMPurify` and jsAvroPhonetic in `public/vendor`. Regenerate the icons with `node tools/make-icons.mjs`.
