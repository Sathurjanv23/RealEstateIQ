# Controlled Load Testing Guide (REIQ-094)

**Rule:** Never run load or stress tests against live production URLs or third-party payment gateways.

## Tool
`scripts/ops/load-test.mjs` — bounded (`<= 1,000` requests, `<= 50` concurrency), read-only `GET` runner that refuses non-local hosts unless `--allow-staging` is explicitly supplied.

## Example (Local)
```bash
node scripts/ops/load-test.mjs --url http://127.0.0.1:5000/api/health --requests 100 --concurrency 10
node scripts/ops/load-test.mjs --url http://127.0.0.1:8000/ready --requests 50 --concurrency 5
```

## Example (Isolated Staging Only)
```bash
node scripts/ops/load-test.mjs --url https://<staging-host>/api/health --requests 100 --concurrency 5 --allow-staging
```

## Recorded Evidence Required Before Launch
- Target environment, date, commit SHA
- `requests`, `concurrency`, `throughputRps`, `errorRatePct`, `p50`/`p95`/`p99` latency
- Owner review by Sathurjan
