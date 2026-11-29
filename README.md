# mimnotes

A small, self-hosted notes app for your phone and computer (installable, works offline).

- **Notes** in Markdown, with folders, sub-notes, `[[wiki links]]`, to-do lists and files inside notes
- **Journal** with **reminders** (notification even when the app is closed, optional email)
- **Links** with previews and tags
- **Files**: audio with a music player, documents, photos and videos, browsed by folder
- **Secrets**: API keys and passwords, encrypted on your device
- **Trash** (30 days), **Logs**, **Bangla typing**, **import** from Obsidian, Notion, Logseq and more
- **Nightly backup to Google Drive**, set up from inside the app

## Quick start

Needs Git and Docker (Docker Engine on Linux, Docker Desktop on Mac and Windows).

**Linux and Mac** (Terminal):

```bash
git clone <this repo> mimnotes && cd mimnotes
cp .env.example .env && nano .env      # set TZ, e.g. Asia/Dhaka
docker compose up -d --build
```

**Windows**: the same steps in PowerShell or Command Prompt are in [Setup → Commands on each system](docs/setup.md#commands-on-each-system).

Then put it behind HTTPS and open it in the browser: see [Setup](docs/setup.md).

**No domain?** Run it on a home server, Raspberry Pi or your PC and reach it from anywhere with a free HTTPS link: [Run it at home with Kiri](docs/kiri.md).

Just trying it on your computer? Set `COOKIE_SECURE=false` in `.env` and open `http://localhost:3000`.

## Update

```bash
git pull && docker compose up -d --build --remove-orphans
```

(Windows PowerShell: put `;` instead of `&&`. Command Prompt: as written.)

## Guides

| Page | What is in it |
| --- | --- |
| [Setup](docs/setup.md) | Server, HTTPS with Nginx Proxy Manager, first start, installing on devices, commands for Windows / Mac / Linux |
| [Run it at home (Kiri)](docs/kiri.md) | No domain needed: home server, Raspberry Pi or PC, a public HTTPS link, install on any device (with screenshots) |
| [Using mimnotes](docs/using.md) | Notes, folders, views, files, links, secrets, trash, Bangla typing, import |
| [Reminders](docs/reminders.md) | Notifications on each device and reminder emails |
| [Backups](docs/backups.md) | Google Drive, restoring, moving to a new server |
| [Troubleshooting](docs/troubleshooting.md) | The Logs page, stuck uploads, the player stopping, sign-in problems |
| [Settings](docs/settings.md) | Everything you can set in `.env` |
| [Security](docs/security.md) | How sign-in, Secrets and the server are protected |

Commands in the guides are written for a Linux server (bash). For Windows, see [Commands on each system](docs/setup.md#commands-on-each-system).

For whoever works on the code next: [HANDOFF.md](HANDOFF.md).
