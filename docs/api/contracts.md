# RealEstateIQ API & Error Contracts (REIQ-053)

All backend API errors use the normalized JSON envelope enforced by `backend/src/middleware/errorHandler.ts`:

```json
{
  "success": false,
  "message": "Human-readable safe error message",
  "code": "STABLE_ERROR_CODE"
}
```

## Core Error Codes
| HTTP | Code | Cause |
| --- | --- | --- |
| `400` | `VALIDATION_ERROR` / `INVALID_ID` / `INVALID_JSON` | Invalid body/query/ObjectId or malformed JSON |
| `401` | `AUTH_REQUIRED` / `INVALID_TOKEN` / `TOKEN_EXPIRED` | Missing, invalid, non-HS256, non-ObjectId, or expired Bearer JWT |
| `403` | `FORBIDDEN` | Insufficient role or non-owner access |
| `404` | `NOT_FOUND` | Unknown route or resource |
| `409` | `EMAIL_EXISTS` / `DUPLICATE_RESOURCE` | Unique conflict or invalid state transition |
| `413` | `FILE_TOO_LARGE` | Upload exceeds size limit |
| `429` | `RATE_LIMIT_EXCEEDED` / `OTP_MAX_ATTEMPTS` | Rate limit or OTP lockout reached |
| `502`/`503`/`504` | `ML_INVALID_RESPONSE` / `ML_UNAVAILABLE` / `ML_TIMEOUT` / `MODEL_INFO_UNAVAILABLE` | ML upstream failure (never returns fabricated predictions) |
| `500` | `INTERNAL_ERROR` | Sanitized internal failure (no stack traces or DB details leaked) |

## Service Endpoints Summary
- **Auth (`/api/auth`):** `POST /register`, `POST /login`, `POST /send-otp`, `POST /verify-register`, `POST /google`, `POST /logout` (auth), `GET /me` (auth)
- **Properties (`/api/properties`):** `GET /`, `GET /mine` (auth, owner-scoped), `GET /:id`, `POST /` (auth), `PUT /:id` (auth, owner/admin), `DELETE /:id` (auth, owner/admin), `GET /saved` (auth), `POST/DELETE /:id/save` (auth), `POST /compare` (auth), `POST /upload`, `POST /upload-multiple`, `GET /upload-status`
- **Predictions (`/api/predictions`):** `POST /estimate` (public, rate-limited), `POST /` (auth), `GET /history` (auth), `GET /:id` (auth, owner)
- **Market (`/api/market`):** `GET /analytics`, `GET /recommendations`, `GET /model-info`
- **Inquiries (`/api/inquiries`):** `POST /` (public, rate-limited), `GET /` (ADMIN), `PATCH /:id/status` (ADMIN), `DELETE /:id` (ADMIN)
- **Offers (`/api/offers`) & Rentals (`/api/rentals`):** Auth-required creation, owner/party listing, validated status transitions (`409` on invalid transition)
- **Payments (`/api/payments`):** `GET /packages`, `POST /checkout` (auth, owner check on boosts), `POST /notify` (PayHere IPN, raw MD5 constant-time check, exact amount/currency, atomic transition), `GET /history` (auth)
- **Admin (`/api/admin`):** ADMIN-only dashboard, user management (`-passwordHash`), model status management (single active `production` model), datasets, audit logs
- **ML Service:** `GET /health`, `GET /ready` (`503` if unloaded), `GET /model-info`, `POST /predict`
