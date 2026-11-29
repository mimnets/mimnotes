# Backups

[← Back to README](../README.md)

Every night at 02:00 (`BACKUP_TIME`) the server writes a backup to `./backups`. Once Google Drive is connected, it is copied there every hour.

## Connect Google Drive

**⋯ Settings → Backup → Google Drive → Set up**:

1. **Open Google sign-in**, choose your account, press **Allow**.
2. Google then opens a page that **does not load** (address starting with `http://127.0.0.1:53682/…`). That is expected.
3. Copy that whole address into the app and tap **Finish** (within 10 minutes).

The app can only see the files it creates in your Drive. **⋯ Settings → Backup → Back up now** backs up and uploads right away.

## What is in Drive

Folder **mimnotes backup**:

- `db/notes-YYYY-MM-DD.sqlite`: the full snapshot of each night, 30 days kept, including your settings (⋯ Settings → Appearance). **This is the file to restore from.**
- `markdown/`: notes in their folders, journal, `Links.md`, `Reminders.md`, `Files.md` (which file id is which file). Secrets are not in it.
- `markdown-removed/YYYY-MM-DD/`: Markdown files deleted or changed that day, kept 30 days.
- `files/`: your files except videos. A file deleted in the app is removed from Drive 30 days later.

A server with an empty database never uploads, so it cannot overwrite good copies.

## Restore from a backup

**In the app: ⋯ Settings → Backup → Restore…** lists the backups in Google Drive and on the server. Pick one and confirm twice. The server:

1. downloads it (from Drive) and checks it is a sound mimnotes backup with data in it;
2. saves the current data first (`data/restore/before-restore-….sqlite`, the last 5 kept). It is listed under **Saved before a restore**, so you can undo;
3. restarts and puts the backup in place. Everyone stays signed in, and reminders already sent are not sent again;
4. every device then downloads everything again.

Changes this device had not sent yet are sent first, so they are in the saved copy. Files deleted more than 30 days before the backup no longer have their bytes on the server; they show as missing.

The server restarts by itself in Docker (`restart: unless-stopped`). Run without Docker, it asks you to restart it.

**By hand** (when the app does not start):

```bash
docker compose stop mimnotes
rm -f data/notes.sqlite data/notes.sqlite-wal data/notes.sqlite-shm
cp backups/db/notes-2026-11-28.sqlite data/notes.sqlite     # or one downloaded from Drive (db/)
docker compose start mimnotes
```

Each device downloads everything again on its next sync. Changes it had not sent yet are kept. Devices that signed in after that backup have to sign in again.

## Move to a new server

Your data is the whole `mimnotes` folder (`data/`, `rclone/`, `backups/`, `.env`, `docker-compose.override.yml`). Moving it keeps everything: nobody signs in again, Drive and notifications keep working.

1. **New server**: install Docker and NPM, open ports 80 and 443 ([Setup](setup.md)). Don't start mimnotes yet.
2. **Old server**: update, stop and pack:

   ```bash
   cd ~/mimnotes && git pull && docker compose up -d --build
   docker compose stop
   cd ~ && sudo tar czf mimnotes-move.tgz mimnotes        # check space first: du -sh ~/mimnotes/data/files
   ```

3. **Copy** `mimnotes-move.tgz` to the new server (`scp`).
4. **New server**: unpack and start:

   ```bash
   cd ~ && sudo tar xzf mimnotes-move.tgz && cd mimnotes
   docker compose up -d --build
   ```

5. Point your domain at the new IP, then add the proxy host in NPM ([Setup](setup.md)). Keep the old server stopped for a few days.

- **New domain?** Each device: open the new address, sign in, install again, turn notifications and fingerprint unlock on again.
- **Old server gone?** Set up a new one, but before starting it copy the newest Drive snapshot to `data/notes.sqlite` and Drive's `files/` into `data/files/`. Then make a new sign-in password, connect Drive again and re-enter the email settings. Videos were never in Drive.
