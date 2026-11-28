#!/bin/sh
# Copies the app's backups to Google Drive with rclone, then prunes old copies.
# Runs every UPLOAD_EVERY seconds (default: 1 hour). Uploads only what changed.
set -u
CONF=/config/rclone/rclone.conf
REMOTE="${RCLONE_REMOTE:-gdrive}"
DEST="${RCLONE_DEST:-mimnotes backup}"
KEEP_DAYS="${BACKUP_KEEP_DAYS:-30}"
EVERY="${UPLOAD_EVERY:-3600}"

while true; do
  if [ ! -s "$CONF" ]; then
    echo "$(date -Iseconds) No rclone config yet at ./rclone/rclone.conf. See README: 'Connect Google Drive'. Retrying in 5 minutes."
    sleep 300
    continue
  fi
  if [ -d /backups/db ]; then
    echo "$(date -Iseconds) Uploading to $REMOTE:$DEST"
    rclone copy /backups/db "$REMOTE:$DEST/db" --include 'notes-*.sqlite' &&
    rclone sync /backups/markdown "$REMOTE:$DEST/markdown" &&
    rclone copyto /backups/last-backup.json "$REMOTE:$DEST/last-backup.json" &&
    rclone delete "$REMOTE:$DEST/db" --min-age "${KEEP_DAYS}d" --include 'notes-*.sqlite' &&
    echo "$(date -Iseconds) Upload finished" ||
    echo "$(date -Iseconds) Upload FAILED, will retry next round"
  else
    echo "$(date -Iseconds) No backup written yet, waiting"
  fi
  sleep "$EVERY"
done
