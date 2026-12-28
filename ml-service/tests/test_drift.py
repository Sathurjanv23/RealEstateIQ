"""Unit tests for offline feature drift detection (REIQ-066)."""

import os
import sys

import pandas as pd
import pytest

# Ensure ml-service root is in sys.path (matching ci.yml `pytest tests/ -v`)
ML_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ML_ROOT not in sys.path:
    sys.path.insert(0, ML_ROOT)

from training.check_drift import compute_numeric_drift  # noqa: E402


def _make_df(area_offset: float = 0.0) -> pd.DataFrame:
    return pd.DataFrame(
        {
            "area": [1500 + area_offset, 2000 + area_offset, 2500 + area_offset, 3000 + area_offset],
            "bedrooms": [2, 3, 4, 4],
            "bathrooms": [1, 2, 3, 3],
            "house_age": [5, 10, 15, 20],
            "parking": [1, 1, 2, 2],
        }
    )


def test_no_drift_for_identical_distributions():
    ref = _make_df()
    result = compute_numeric_drift(ref, ref.copy())
    assert result["any_drift"] is False
    assert result["drifted_features"] == []
    assert result["features"]["area"]["smd"] == 0.0


def test_detects_shift_in_area_distribution():
    ref = _make_df(0.0)
    shifted = _make_df(1500.0)
    result = compute_numeric_drift(ref, shifted, smd_threshold=0.25)
    assert result["any_drift"] is True
    assert "area" in result["drifted_features"]
    assert result["features"]["bedrooms"]["drift_detected"] is False


def test_detects_missing_rate_spike():
    ref = _make_df()
    cur = _make_df()
    cur.loc[0, "parking"] = None
    result = compute_numeric_drift(ref, cur)
    assert result["any_drift"] is True
    assert "parking" in result["drifted_features"]


def test_rejects_empty_dataframe():
    with pytest.raises(ValueError):
        compute_numeric_drift(_make_df(), pd.DataFrame())
