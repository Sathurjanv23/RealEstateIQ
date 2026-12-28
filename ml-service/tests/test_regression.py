"""Deterministic ML regression & invariant tests (REIQ-067)."""

import json
import math
import os
import sys

# Ensure ml-service root is in sys.path (matching ci.yml `pytest tests/ -v`)
ML_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ML_ROOT not in sys.path:
    sys.path.insert(0, ML_ROOT)

from app.prediction.predictor import Predictor  # noqa: E402


def test_prediction_is_deterministic_across_repeated_calls():
    predictor = Predictor.get_instance()
    payload = {
        "area": 2200,
        "bedrooms": 3,
        "bathrooms": 2,
        "location": "Colombo",
        "house_age": 5,
        "parking": 1,
    }
    first = predictor.predict(**payload)
    second = predictor.predict(**payload)

    assert math.isfinite(first["predicted_price"])
    assert first["predicted_price"] > 0
    assert first["predicted_price"] == second["predicted_price"]
    assert first["prediction_interval"] == second["prediction_interval"]


def test_larger_floor_area_yields_higher_or_equal_colombo_estimate():
    predictor = Predictor.get_instance()
    small = predictor.predict(area=1000, bedrooms=3, bathrooms=2, location="Colombo", house_age=5, parking=1)
    large = predictor.predict(area=3500, bedrooms=3, bathrooms=2, location="Colombo", house_age=5, parking=1)
    assert large["predicted_price"] >= small["predicted_price"]


def test_prediction_interval_brackets_point_estimate():
    predictor = Predictor.get_instance()
    res = predictor.predict(area=1800, bedrooms=3, bathrooms=2, location="Gampaha", house_age=8, parking=1)
    interval = res["prediction_interval"]
    assert interval is not None
    assert interval["low"] < res["predicted_price"] < interval["high"]
    assert 0.5 <= interval["level"] <= 0.99


def test_metadata_regression_baseline_is_consistent_and_leak_free():
    meta_path = os.path.join(ML_ROOT, "models", "model_metadata.json")
    with open(meta_path, "r", encoding="utf-8") as fh:
        meta = json.load(fh)

    selected = meta["selected_model"]
    predictor = Predictor.get_instance()
    assert selected["version"] == predictor.model_version
    assert selected["leak_free"] is True
    assert selected["raw_row_count"] >= selected["cleaned_row_count"] > 0
    assert selected["duplicates_removed"] == selected["raw_row_count"] - selected["cleaned_row_count"]

    # Justified non-regression floor relative to documented GB-v2.0 baseline (not a guaranteed market accuracy)
    metrics = selected["metrics"]
    assert metrics["r2"] >= 0.35
    assert metrics["log_r2"] >= 0.55
    assert metrics["mae"] > 0
    assert metrics["rmse"] >= metrics["mae"]
