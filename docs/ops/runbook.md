# RealEstateIQ Operations Runbook — Backup, Restore, Rollback & Smoke Checks

**Project Owner & Production Release Authority:** Sathurjan (`Sathurjanv23`)  
**Safety Rule:** Never run restore, reset, or rollback commands against production without explicit owner approval from **Sathurjan**.

## 1. MongoDB Backup (`REIQ-087`)
```bash
# Requires MONGODB_URI in environment (never commit or echo credentials).
export BACKUP_DIR="${BACKUP_DIR:-./backups/realestateiq-$(date -u +%Y%m%dT%H%M%SZ)}"
./scripts/ops/backup-mongo.sh "$BACKUP_DIR"
```
Verify:
- Exit code `0`
- Non-empty archive file and `SHA256SUMS` generated
- Store encrypted off-host with restricted IAM access and retention policy (e.g., 30 days daily, 12 months monthly).

## 2. MongoDB Restore Verification (`REIQ-088`)
Always test restores against a **disposable, non-production** database first:
```bash
# Explicitly requires RESTORE_TARGET_ENV=disposable|staging and CONFIRM_RESTORE=true
RESTORE_TARGET_ENV=disposable CONFIRM_RESTORE=true \
  TARGET_MONGODB_URI="mongodb://127.0.0.1:27017/realestate_iq_restore_test" \
  ./scripts/ops/restore-mongo.sh "$BACKUP_DIR/realestate_iq.archive.gz"
```
Verify:
- Checksum matches `SHA256SUMS` before restoring
- Document counts match source snapshot metadata (`users`, `properties`, `predictions`, `payments`, `mlmodels`)

## 3. Staging / Post-Deploy Smoke Checks (`REIQ-084` / `REIQ-100`)
```bash
./scripts/ops/smoke-check.sh \
  "https://<backend-staging-url>" \
  "https://<ml-staging-url>" \
  "https://<frontend-staging-url>"
```
Verifies:
- Backend `GET /health` returns HTTP `200` and `"status":"ok"`
- ML `GET /health` returns HTTP `200` and `"model_loaded":true`
- ML `GET /model-info` returns HTTP `200` with active `model_version`
- Frontend `/` returns HTTP `200`

## 4. Rollback Procedure (`REIQ-090`)
1. **Application rollback (Render / Vercel):**
   - Revert the release merge commit on `main` via PR (owner approval required) **or** roll back to the previous known-good deployment in Render/Vercel dashboard.
2. **ML model rollback:**
   - Demote broken model and promote prior verified `MlModel` record via `/admin/models` (archives previous `production` model automatically once PR #45 is merged) and redeploy ML artifact.
3. **Database rollback (only if schema/data migration corrupted state):**
   - Pause traffic / enable maintenance mode.
   - Restore from the pre-release verified backup archive (requires explicit Sathurjan approval).
4. **Post-rollback verification:**
   - Re-run `./scripts/ops/smoke-check.sh` and inspect error logs & payment webhook queue.

## 5. Required Production Environment Checklist (`REIQ-086`)
- `NODE_ENV=production`
- `JWT_SECRET` (cryptographically random, >= 32 chars, no placeholders)
- `CORS_ORIGIN` (exact frontend origin(s), **never** `*`)
- `MONGODB_URI` (production cluster, least-privilege DB user, TLS enabled)
- `ML_SERVICE_URL` (internal/private HTTPS URL)
- `FRONTEND_URL` & `BACKEND_URL` (exact HTTPS origins)
- `PAYHERE_MERCHANT_ID`, `PAYHERE_MERCHANT_SECRET`, `PAYHERE_SANDBOX=false` (live only after sandbox acceptance)
- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `NOTIFICATION_EMAIL`
- `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`
