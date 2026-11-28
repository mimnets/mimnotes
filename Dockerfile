FROM node:26-alpine

ENV NODE_ENV=production \
    PORT=3000 \
    DATA_DIR=/data \
    BACKUP_DIR=/backups \
    PUBLIC_DIR=/app/public \
    RCLONE_CONFIG_DIR=/config/rclone

# rclone uploads the backups to Google Drive; you connect Drive from the app (⋯ → Google Drive).
RUN apk add --no-cache rclone ca-certificates tzdata

WORKDIR /app
COPY server ./server
COPY public ./public

# Starts as root only to fix ownership of the mounted folders, then the server switches to the 'node' user.
RUN mkdir -p /data /backups /config/rclone

EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/api/health || exit 1

CMD ["node", "--disable-warning=ExperimentalWarning", "server/server.js"]
