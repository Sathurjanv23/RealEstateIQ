## Task & Issue Reference
- **Task ID:** `REIQ-XXX`
- **Audit Issue ID:** `SEC-XXX / ML-XXX / UI-XXX / INFRA-XXX`
- **Target Branch:** `dev` (release PRs to `main` require explicit approval from Sathurjan)

## Problem Statement & Root Cause
<!-- Describe the exact defect/requirement and root cause with file/line evidence. -->

## Implementation Summary
<!-- Summarize the minimal, scoped production change. -->

## Files Changed
- `path/to/file`

## Security Considerations
- [ ] No secrets, tokens, or credentials committed or logged
- [ ] Authentication, authorization, and object ownership checked where applicable
- [ ] Input validation and safe error handling verified

## Verification & Test Evidence
| Command | Exit Code | Result |
|---|---|---|
| `<command>` | `0` | PASS |

## Independent Review Status
- **Verdict:** `APPROVED` / `CHANGES_REQUIRED` / `BLOCKED` / `SELF_REVIEW_ONLY`
- **Reviewer:** <!-- Name/session or state SELF_REVIEW_ONLY if no separate reviewer ran -->

## Dependencies, Deployment & Rollback
- **Dependencies:** None / `PR #...`
- **Deployment Notes:** None / required env vars or migration steps
- **Rollback:** `git revert <merge-sha>`
