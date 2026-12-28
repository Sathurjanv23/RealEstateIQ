# Data Rights, Retention & Privacy Checklist (REIQ-093)

**Status:** LEGAL REVIEW & SELF-SERVICE ENDPOINT IMPLEMENTATION PENDING
**Applicable Law:** Sri Lanka Personal Data Protection Act (PDPA No. 9 of 2022) and applicable user terms.

## Current Personal Data Inventory
| Collection | Personal Data Stored | Access Control | Current Retention |
| --- | --- | --- | --- |
| `users` | Name, email, passwordHash (bcrypt), googleId, avatar, role, subscription tier | Self (`/api/auth/me`) or ADMIN (`-passwordHash`) | Until deleted by admin |
| `otps` | Normalized email, salted SHA-256 OTP hash, attempts, `expiresAt` | Internal only | Auto-deleted by MongoDB TTL index (`expires: 0`) |
| `inquiries` | Name, phone, optional email, preferredDate, message | ADMIN only (`GET/PATCH/DELETE /api/inquiries`) | Manual retention — define policy before launch |
| `payments` | User reference, orderId, packageId, amount, currency, status | Owner (`/history`) / server IPN | Financial/tax retention exception required |
| `offers` / `rentalapplications` | Party IDs, offer/application details, identity consent flag | Buyer/tenant, seller/landlord, ADMIN | Define retention schedule before launch |
| `predictions` | Input features, predictedPrice, modelVersion | Owner (`/history`, `/:id`) | Define retention schedule before launch |
| `auditlogs` | Actor userId, action, resource, IP address, metadata | ADMIN only | Security/audit retention window required |

## Known Pre-Launch Gaps (Honest Disclosure)
1. **No self-service account deletion or data export endpoint** exists yet for `USER` role. Until implemented, support/admin handles verified DSAR requests manually.
2. **Written retention schedules** for inquiries, rental applications, offers, and audit logs require owner/legal sign-off.
3. **Dataset provenance** (`docs/ml/dataset-provenance.md`) must be cleared by legal/owner before commercial use.
4. **Cookie/localStorage disclosure:** Frontend currently stores JWT in `localStorage` (`riq_token`); review migration to `HttpOnly; Secure; SameSite` cookies (`REIQ-018`).
