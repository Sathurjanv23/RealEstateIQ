# Monitoring, Logging & Alerting Guide (REIQ-089)

**Owner:** Sathurjan

## Privacy-Aware Logging Rules
- Never log passwords, password hashes, JWTs, OTPs (in production), PayHere secrets/md5sig, SMTP passwords, or raw customer PII bodies.
- Error handlers return normalized `{ success: false, message, code }` payloads and suppress stack traces when `NODE_ENV=production`.
- Aggregate ML drift statistics (`ml-service/training/check_drift.py`) never emit individual property records.

## Health & Readiness Endpoints
| Service | Endpoint | Expected Healthy Response | Probe Role |
| --- | --- | --- | --- |
| Backend API | `GET /health` or `GET /api/health` | `200 { success: true, data: { status: "ok" } }` | Liveness |
| ML Service | `GET /health` | `200 { model_loaded: true }` | Liveness / status |
| ML Service | `GET /ready` | `200` if model loaded, `503` if missing | Readiness |

## Recommended Production Alert Thresholds
| Signal | Warning | Critical | Action |
| --- | --- | --- | --- |
| Backend `/health` failures | 2 consecutive checks | 3 consecutive checks | Page owner; check Render/container logs & MongoDB Atlas connectivity |
| ML `/ready` returning `503` | 1 min | 3 min | Verify model artifact mount/SHA-256 & container memory |
| HTTP `5xx` error rate | > 1% over 5 min | > 5% over 5 min | Check recent deploy & rollback per `docs/ops/runbook.md` |
| ML prediction latency (p95) | > 3s | > 8s | Check CPU throttling / cold start / upstream timeout (`ML_SERVICE_TIMEOUT_MS`) |
| Payment IPN failures / `entitlementStatus: failed` | Any occurrence | >= 3 in 15 min | Inspect payment record by `orderId` (do NOT log secrets); verify PayHere merchant/hash config |
| Rate-limit `429` spikes (`/api/auth`, `/api/inquiries`) | > 20/min | > 100/min | Check abusive IP patterns; enable distributed Redis store for multi-replica deployments |
| Feature drift (`check_drift.py` exit `1`) | Any SMD > 0.25 | Repeated batches | Offline review only; never auto-promote models |

## Safe Alert Verification
1. Run `scripts/ops/smoke-check.sh` against staging with a deliberately stopped ML container in an isolated test environment to verify `/ready` returns `503` and alerts fire without creating fake predictions.
2. Trigger a controlled 404/400 synthetic probe; verify structured log ingestion without PII leakage.
