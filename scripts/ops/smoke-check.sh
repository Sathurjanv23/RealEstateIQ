#!/usr/bin/env bash
set -euo pipefail

# Read-only post-deploy / staging smoke check script (REIQ-084 / REIQ-100).

BACKEND_URL="${1:-http://127.0.0.1:5000}"
ML_URL="${2:-http://127.0.0.1:8000}"
FRONTEND_URL="${3:-http://127.0.0.1:3000}"

check_json_endpoint() {
  local name="$1"
  local url="$2"
  local expected_substring="$3"
  local body
  body="$(curl -fsS --max-time 15 "$url")"
  if [[ "$body" != *"$expected_substring"* ]]; then
    echo "FAIL: $name ($url) missing expected field '$expected_substring'" >&2
    exit 1
  fi
  echo "PASS: $name ($url)"
}

check_json_endpoint "Backend health" "${BACKEND_URL%/}/health" '"status":"ok"'
check_json_endpoint "ML health" "${ML_URL%/}/health" '"model_loaded":true'
check_json_endpoint "ML model-info" "${ML_URL%/}/model-info" '"model_version"'

HTTP_CODE="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 15 "${FRONTEND_URL%/}/")"
if [[ "$HTTP_CODE" -ne 200 ]]; then
  echo "FAIL: Frontend (${FRONTEND_URL%/}/) returned HTTP $HTTP_CODE" >&2
  exit 1
fi
echo "PASS: Frontend (${FRONTEND_URL%/}/) returned HTTP 200"
echo "ALL SMOKE CHECKS PASSED."
