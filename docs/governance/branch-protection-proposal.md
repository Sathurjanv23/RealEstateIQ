# Branch Governance & Protection Proposal (REIQ-002)

**Project Owner & Merge Authority:** Sathurjan (`Sathurjanv23`)  
**Production Release Authority:** Sathurjan (`Sathurjanv23`)  
**Repository:** `https://github.com/Sathurjanv23/RealEstateIQ.git`  
**Status:** Proposal only — remote GitHub settings must be applied or approved by Sathurjan.

## Current Baseline (Verified 2026-12-28)
- `main` branch protection: **Not configured** (`GET /repos/Sathurjanv23/RealEstateIQ/branches/main/protection` returned `404`).
- Repository rulesets: **None** (`GET /repos/Sathurjanv23/RealEstateIQ/rulesets` returned `[]`).
- Integration branch `dev`: Created from verified `origin/main` (`13a523f`).

## Recommended Branch Strategy
1. **Normal feature/fix PRs** target `dev`.
2. **Release PRs** (`dev` → `main`) require explicit approval from Sathurjan.
3. No direct pushes to `main` or `dev`; no force-pushes; no branch deletion.

## Recommended GitHub Branch Protection Rules
Apply to both `main` and `dev`:
- Require a pull request before merging (`required_approving_review_count: 1`, dismiss stale reviews on new commits).
- Require status checks to pass before merging (strict — branch must be up to date).
- Require conversation resolution before merging.
- Disallow force pushes and deletions.
- Enforce rules for administrators on `main` (recommended once CI gates are stable).

### Required Status Check Names (register after first runs on `dev`)
- `Backend Build & Test Suite`
- `ML Service Test Suite`
- `Frontend Typecheck & Build`
- `Docker Compose Validation`
- `Secret Pattern Check`
- `Dependency Vulnerability Audit`

## Governance Note
All ownership references belong to **Sathurjan** (`Sathurjanv23`). No automated merge or unattended production deployment is permitted.
