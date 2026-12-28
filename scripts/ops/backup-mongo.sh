#!/usr/bin/env bash
set -euo pipefail

# Non-destructive MongoDB backup script (REIQ-087).
# Never logs or prints MONGODB_URI credentials.

if [[ -z "${MONGODB_URI:-}" ]]; then
  echo "ERROR: MONGODB_URI environment variable is required." >&2
  exit 1
fi

if ! command -v mongodump >/dev/null 2>&1; then
  echo "ERROR: mongodump is required but not installed." >&2
  exit 1
fi

BACKUP_DIR="${1:-./backups/realestateiq-$(date -u +%Y%m%dT%H%M%SZ)}"
mkdir -p "$BACKUP_DIR"
ARCHIVE_PATH="${BACKUP_DIR}/realestate_iq.archive.gz"

echo "Creating compressed MongoDB archive in ${BACKUP_DIR}..."
mongodump --uri="$MONGODB_URI" --archive="$ARCHIVE_PATH" --gzip

if [[ ! -s "$ARCHIVE_PATH" ]]; then
  echo "ERROR: Backup archive is missing or empty." >&2
  exit 1
fi

if command -v sha256sum >/dev/null 2>&1; then
  sha256sum "$ARCHIVE_PATH" > "${BACKUP_DIR}/SHA256SUMS"
elif command -v shasum >/dev/null 2>&1; then
  shasum -a 256 "$ARCHIVE_PATH" > "${BACKUP_DIR}/SHA256SUMS"
fi

echo "OK: Backup completed and checksum recorded at ${BACKUP_DIR}/SHA256SUMS"
