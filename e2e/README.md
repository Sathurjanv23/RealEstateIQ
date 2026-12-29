# RealEstateIQ Playwright E2E Harness (REIQ-009 / REIQ-096)

Isolated browser end-to-end suite verifying critical user journeys, honesty disclosures, accessibility labels, and responsive layouts (`desktop-chromium` and `mobile-chromium`).

## Safety Rules
- Target only local dev (`http://127.0.0.1:3000`) or an isolated staging environment via `E2E_BASE_URL`.
- Never execute live PayHere transactions or send real emails during E2E runs.

## Usage
```bash
cd e2e
npm install
npx playwright install chromium
E2E_BASE_URL=http://127.0.0.1:3000 npm run test:e2e
```
