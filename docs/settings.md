# Settings (`.env`)

[← Back to README](../README.md)

All optional. Change, then `docker compose up -d`.

| Variable | Default | Meaning |
| --- | --- | --- |
| `TZ` | `UTC` | Time zone, e.g. `Asia/Dhaka` (when the nightly backup runs) |
| `APP_PASSWORD` | (made in the app) | Sign-in password, at least 8 characters |
| `SETUP_WINDOW_MINUTES` | `60` | How long after start the welcome screen accepts a new password |
| `APP_PORT` | `3000` | Port the proxy forwards to |
| `APP_BIND` | `127.0.0.1` | Where the port listens. Use `0.0.0.0` only for a proxy on another machine |
| `MAX_FILE_MB` | `500` | Largest file you can upload |
| `BACKUP_TIME` | `02:00` | Nightly backup time |
| `BACKUP_KEEP_LOCAL` | `7` | Snapshots kept on the server |
| `BACKUP_KEEP_DAYS` | `30` | Days kept in Google Drive |
| `RCLONE_REMOTE` | `gdrive` | rclone remote name |
| `RCLONE_DEST` | `mimnotes backup` | Folder in Google Drive |
| `UPLOAD_EVERY` | `3600` | Seconds between uploads to Drive |
| `RESTART_ON_RESTORE` | off | `1` lets **Restore…** restart the server outside Docker (only if something starts it again, like a service manager). In Docker this is automatic. |
| `RESEND_API_KEY`, `REMINDER_EMAIL_TO`, `REMINDER_EMAIL_FROM` | | Email settings, if you prefer `.env` to the app |
| `APP_URL` | | Link put in reminder emails |
| `PUSH_CONTACT` | (your app's address) | Contact sent to push services, `mailto:you@example.com` |
| `SESSION_DAYS` | `90` | How long a device stays signed in |
| `TRUST_PROXY` | `true` | Use `X-Forwarded-For` for the login limit |
| `COOKIE_SECURE` | `true` | `false` only for plain-http local testing |

## Files on the server not in git

`.env`, `data/` (database, files, password hash, email key, notification keys, logs), `backups/`, `rclone/` (Google Drive token), `docker-compose.override.yml`. Keep this folder private.
