"""
Offline privacy-aware feature drift check for RealEstateIQ ML service (REIQ-066).

Compares summary distributions (mean, std, missing rate) of numeric features
between a reference training CSV and a new batch CSV using standardized mean
difference (SMD). Outputs JSON without logging individual property records or PII.
Never triggers automatic model promotion or retraining.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Dict, List

import numpy as np
import pandas as pd

NUMERIC_FEATURES: List[str] = ["area", "bedrooms", "bathrooms", "house_age", "parking"]
DEFAULT_SMD_THRESHOLD = 0.25


def compute_numeric_drift(
    reference_df: pd.DataFrame,
    current_df: pd.DataFrame,
    features: List[str] = NUMERIC_FEATURES,
    smd_threshold: float = DEFAULT_SMD_THRESHOLD,
) -> Dict[str, object]:
    """Compute standardized mean difference (SMD) and missing-rate shifts."""
    if reference_df.empty or current_df.empty:
        raise ValueError("Both reference and current datasets must be non-empty.")

    report: Dict[str, Dict[str, object]] = {}
    drifted_features: List[str] = []

    for col in features:
        if col not in reference_df.columns or col not in current_df.columns:
            continue

        ref_vals = pd.to_numeric(reference_df[col], errors="coerce")
        cur_vals = pd.to_numeric(current_df[col], errors="coerce")

        ref_missing = float(ref_vals.isna().mean())
        cur_missing = float(cur_vals.isna().mean())

        ref_clean = ref_vals.dropna()
        cur_clean = cur_vals.dropna()

        if ref_clean.empty or cur_clean.empty:
            report[col] = {
                "ref_mean": None,
                "cur_mean": None,
                "smd": None,
                "ref_missing_rate": round(ref_missing, 4),
                "cur_missing_rate": round(cur_missing, 4),
                "drift_detected": True,
            }
            drifted_features.append(col)
            continue

        ref_mean = float(ref_clean.mean())
        cur_mean = float(cur_clean.mean())
        ref_std = float(ref_clean.std(ddof=0))
        cur_std = float(cur_clean.std(ddof=0))
        pooled_std = float(np.sqrt((ref_std**2 + cur_std**2) / 2.0))

        if pooled_std == 0.0:
            smd = 0.0 if ref_mean == cur_mean else float("inf")
        else:
            smd = abs(cur_mean - ref_mean) / pooled_std

        drift_flag = bool(smd > smd_threshold or abs(cur_missing - ref_missing) > 0.1)
        if drift_flag:
            drifted_features.append(col)

        report[col] = {
            "ref_mean": round(ref_mean, 4),
            "cur_mean": round(cur_mean, 4),
            "smd": round(smd, 4) if np.isfinite(smd) else "inf",
            "ref_missing_rate": round(ref_missing, 4),
            "cur_missing_rate": round(cur_missing, 4),
            "drift_detected": drift_flag,
        }

    return {
        "reference_rows": int(len(reference_df)),
        "current_rows": int(len(current_df)),
        "smd_threshold": smd_threshold,
        "drifted_features": drifted_features,
        "any_drift": len(drifted_features) > 0,
        "features": report,
        "note": "Aggregate statistics only; no automatic model promotion performed.",
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Check numeric feature drift between CSVs.")
    parser.add_argument("--reference", required=True, type=Path)
    parser.add_argument("--current", required=True, type=Path)
    parser.add_argument("--threshold", type=float, default=DEFAULT_SMD_THRESHOLD)
    args = parser.parse_args()

    ref_df = pd.read_csv(args.reference)
    cur_df = pd.read_csv(args.current)
    result = compute_numeric_drift(ref_df, cur_df, smd_threshold=args.threshold)
    print(json.dumps(result, indent=2))
    return 1 if result["any_drift"] else 0


if __name__ == "__main__":
    raise SystemExit(main())
