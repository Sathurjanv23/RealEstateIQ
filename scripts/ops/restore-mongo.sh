#!/usr/bin/env bash
set -euo pipefail

# Guarded MongoDB restore verification script (REIQ-088).
# Refuses to run against production unless explicitly overridden by owner.

if [[ "${RESTORE_TARGET_ENV:-}" != "disposable" && "${RESTORE_TARGET_ENV:-}" != "staging" ]]; then
  echo "ERROR: Set RESTORE_TARGET_ENV=disposable or staging. Production restores require manual owner run." >&2
  exit 1
fi

if [[ "${CONFIRM_RESTORE:-}" != "true" ]]; then
  echo "ERROR: Set CONFIRM_RESTORE=true to execute restore." >&2
  exit 1
fi

if [[ -z "${TARGET_MONGODB_URI:-}" ]]; then
  echo "ERROR: TARGET_MONGODB_URI is required." >&2
  exit 1
fi

ARCHIVE_PATH="${1:-}"
if [[ -z "$ARCHIVE_PATH" || ! -f "$ARCHIVE_PATH" ]]; then
  echo "ERROR: Valid backup archive path argument is required." >&2
  exit 1
fi

if ! command -v mongorestore >/dev/null 2>&1; then
  echo "ERROR: mongorestore is required but not installed." >&2
  exit 1
fi

BACKUP_DIR="$(dirname "$ARCHIVE_PATH")"
if [[ -f "${BACKUP_DIR}/SHA256SUMS" ]]; then
  echo "Verifying archive checksum..."
  if command -v sha256sum >/dev/null 2>&1; then
    (cd "$BACKUP_DIR" && sha256sum -c SHA256SUMS)
  elif command -v shasum >/dev/null 2>&1; then
    (cd "$BACKUP_DIR" && shasum -a 256 -c SHA256SUMS)
  fi
fi

echo "Restoring archive into ${RESTORE_TARGET_ENV} target..."
mongorestore --uri="$TARGET_MONGODB_URI" --archive="$ARCHIVE_PATH" --gzip --drop
echo "OK: Restore completed into ${RESTORE_TARGET_ENV} target."
