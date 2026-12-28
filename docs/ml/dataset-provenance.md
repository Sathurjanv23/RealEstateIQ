# Dataset Provenance, Licensing & Known Limitations (REIQ-054)

**Status:** COMMERCIAL LICENSING REVIEW REQUIRED BEFORE LAUNCH
**Owner:** Sathurjan

## Active Dataset Inventory

| Artifact | Path | Source | Rows (Raw -> Deduplicated) | License / Commercial Rights |
| --- | --- | --- | --- | --- |
| Primary training CSV | `ml-service/data/house_data_extended.csv` | Fetched via `ml-service/data/fetch_real_dataset.py` from `https://raw.githubusercontent.com/EANimesha/Sri-Lanka-House-Price-Predictor/master/cleaned_data.csv` | `14,833 -> 13,399` (`1,434` exact duplicates removed) | **UNVERIFIED** — upstream GitHub repository license and underlying listing-source collection terms must be verified prior to commercial production use |
| Real fetch snapshot | `ml-service/data/house_data_real.csv` | Same fetch pipeline | See CSV | **UNVERIFIED** |
| Legacy synthetic generator | `ml-service/data/generate_market_dataset.py` | Local script (do NOT use for production model training) | N/A | Internal synthetic script |

## Critical Data Quality Disclosure (Synthetic Columns)

Inspection of `ml-service/data/fetch_real_dataset.py` confirms that two input features in `house_data_extended.csv` are **synthetically derived**, NOT observed from property listings:

1. `parking`: deterministically derived as `clip(round(Beds / 2), 1, 4)`.
2. `house_age`: randomly sampled (`np.random.seed(42)`) using heuristic district age buckets.

**Implication:** Model feature attributions and user expectations for `parking` and `house_age` must be interpreted cautiously. Production retraining should replace synthetic features with verified observed attributes or exclude them after ablation.

## District Coverage Imbalance

The dataset is heavily skewed toward Western Province listings:
- `Colombo`: 9,713 rows
- `Gampaha`: 2,363 rows
- Sparse districts (`Mannar`: 2, `Trincomalee`: 2, `Mullativu`: 1, `Kilinochchi`: 0, `Vavuniya`: 0) trigger `low_data_warning: true` in prediction responses.

## Required Pre-Launch Actions
1. Legal/owner verification of upstream license and scraping/redistribution terms (or replacement with licensed / first-party consented Sri Lankan property data).
2. Document retention policy and PDPA (Sri Lanka Personal Data Protection Act) compliance if user-submitted listing records are later added to training data.
3. Never promote retrained model artifacts automatically without offline leakage/drift evaluation and Sathurjan's approval.
