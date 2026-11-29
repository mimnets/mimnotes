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

```bash
git clone <this repo> mimnotes && cd mimnotes
cp .env.example .env && nano .env      # set TZ, e.g. Asia/Dhaka
docker compose up -d --build
```

Then put it behind HTTPS and open it in the browser: see [Setup](docs/setup.md).

## Update

```bash
git pull && docker compose up -d --build --remove-orphans
```

## Guides

| Page | What is in it |
| --- | --- |
| [Setup](docs/setup.md) | Server, HTTPS with Nginx Proxy Manager, first start, installing on devices |
| [Using mimnotes](docs/using.md) | Notes, folders, views, files, links, secrets, trash, Bangla typing, import |
| [Reminders](docs/reminders.md) | Notifications on each device and reminder emails |
| [Backups](docs/backups.md) | Google Drive, restoring, moving to a new server |
| [Troubleshooting](docs/troubleshooting.md) | The Logs page, stuck uploads, the player stopping, sign-in problems |
| [Settings](docs/settings.md) | Everything you can set in `.env` |
| [Security](docs/security.md) | How sign-in, Secrets and the server are protected |

For whoever works on the code next: [HANDOFF.md](HANDOFF.md).
