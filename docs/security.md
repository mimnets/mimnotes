# Security

[← Back to README](../README.md)

- **Sign-in**: 10 failed tries per IP every 15 minutes. Sessions are HttpOnly, SameSite=Strict cookies. The password is kept only as a scrypt hash (`data/auth.json`).
- **Secrets**: encrypted in the browser (AES-256-GCM, key from your passphrase with PBKDF2, 600,000 rounds). The server, database and Drive backups only hold encrypted data, including which folder a secret is in and the folder names. Forgetting the passphrase means the secrets cannot be recovered.
- **Pages**: all Markdown is sanitized and a strict Content-Security-Policy is set. Only YouTube's privacy-friendly player can be embedded. Uploaded HTML or SVG files are never shown in the app, only downloaded.
- **Link previews** are fetched by the server for signed-in users only. Private and internal addresses are refused, every redirect is checked, and preview pictures go through the server.
- **Notifications** are only sent to the known push services (Google, Mozilla, Apple, Microsoft), encrypted so the service cannot read them.
- **Keep private**: `rclone/rclone.conf` (Drive token), `data/email.json` (Resend key), `data/push.json` (notification keys), `data/logs.jsonl` (logs).
- **Sign out other devices**: change the password (**⋯ Settings → Account → Change sign-in password**). Sign out every device:

  ```bash
  docker compose exec mimnotes node -e "new (require('node:sqlite').DatabaseSync)('/data/notes.sqlite').exec('DELETE FROM sessions')"
  ```
