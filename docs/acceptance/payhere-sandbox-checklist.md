# PayHere Sandbox Acceptance Checklist (REIQ-095)

**IMPORTANT:** Never run development/acceptance tests with live merchant credentials or real bank cards.

## Prerequisites
- Isolated staging environment with `PAYHERE_SANDBOX=true`.
- Valid staging `PAYHERE_MERCHANT_ID` and `PAYHERE_MERCHANT_SECRET` (stored only in deployment secret manager, never committed).
- Staging `API_BASE_URL` reachable by PayHere sandbox IPN webhook over HTTPS.

## Test Scenarios (All Required Before Launch)
1. **Fail-closed unconfigured secret:** With `PAYHERE_MERCHANT_ID`/`SECRET` unset, `POST /api/payments/checkout` returns `503` (no fake checkout params).
2. **Cross-user property boost blocked:** User B attempts `featured_listing_7d` boost on User A's property -> `403 FORBIDDEN` (no title leaked).
3. **Double-entitlement rejected:** `agent_pro_monthly` request supplying `propertyId` is rejected with `400`.
4. **Valid sandbox checkout (`featured_listing_7d`):** PayHere sandbox payment succeeds (`status_code=2`) -> IPN verifies raw MD5 `md5sig`, merchant ID, exact 2-decimal amount, `LKR` currency -> payment transitions atomically to `completed`, `entitlementStatus: granted`, property `featured: true` & `featuredExpiresAt` set.
5. **Duplicate IPN replay (idempotency):** Replay identical signed IPN payload -> returns `200`, entitlement is NOT extended twice.
6. **Concurrent IPN race:** Send 2 simultaneous identical IPNs -> only one atomic transition grants entitlement.
7. **Tampered signature / amount / merchant:** Modify `md5sig`, `payhere_amount` (e.g. `2500.01`), or `merchant_id` -> rejected; payment remains non-completed.
8. **Chargeback handling (`status_code=-3`):** Logs warning for manual review; does not crash webhook handler.
9. **Frontend return page honesty:** `/payment/success` displays pending IPN verification wording rather than unconditionally claiming activation before server confirmation.
10. **Owner sign-off:** Sathurjan records actual staging run date, order IDs (no secrets), and verdict before live merchant switchover.
