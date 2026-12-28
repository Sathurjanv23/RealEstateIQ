# MongoDB Indexes Guide (REIQ-033)

This document catalogs the compound indexes maintained by Mongoose schemas in `backend/src/models/`, focusing on indexes added in this change.

## Added Indexes

### `inquiries` collection (`backend/src/models/Inquiry.ts`)
| Index Keys | Served Query | Purpose |
| --- | --- | --- |
| `{ createdAt: -1 }` | `Inquiry.find({}).sort({ createdAt: -1 })` | Default admin inquiry listing pagination |
| `{ status: 1, createdAt: -1 }` | `Inquiry.find({ status }).sort({ createdAt: -1 })` | Status-filtered admin inquiry listing |
| `{ propertyId: 1, createdAt: -1 }` | `Inquiry.find({ propertyId }).sort({ createdAt: -1 })` | Property-scoped admin inquiry listing |

### `properties` collection (`backend/src/models/Property.ts`)
| Index Keys | Served Query | Purpose |
| --- | --- | --- |
| `{ createdBy: 1, createdAt: -1 }` | `Property.find({ createdBy }).sort({ createdAt: -1 })` | Owner-scoped listing queries (e.g., boost selector / seller dashboard) |

## Safe Rollout & Rollback
- In development/staging, Mongoose creates indexes automatically when `autoIndex` is enabled.
- In production with large existing collections, disable `autoIndex` and build indexes explicitly via `db.collection.createIndex(...)` (MongoDB 4.2+ uses non-blocking hybrid index builds).
- Verify query plans using `.explain('executionStats')` and confirm `IXSCAN` instead of `COLLSCAN`.
- **Rollback:** Drop any index added here with `db.inquiries.dropIndex(...)` or `db.properties.dropIndex({ createdBy: 1, createdAt: -1 })`.
