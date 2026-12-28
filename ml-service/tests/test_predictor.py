"""
Unit, leakage, honesty, and FastAPI contract tests for RealEstateIQ ML Service.
"""

import hashlib
import json
import os
import sys
from unittest.mock import patch

import numpy as np
import pandas as pd
import pytest
from fastapi.testclient import TestClient

# Ensure ml-service root is in sys.path
ML_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ML_ROOT not in sys.path:
    sys.path.insert(0, ML_ROOT)

from app.prediction.predictor import ModelNotFoundError, Predictor  # noqa: E402
from app.preprocessing.transformers import DistrictRateEncoder  # noqa: E402
from main import app  # noqa: E402


MODELS_DIR = os.path.join(ML_ROOT, "models")
METADATA_PATH = os.path.join(MODELS_DIR, "model_metadata.json")
DATA_PATH = os.path.join(ML_ROOT, "data", "house_data_extended.csv")


def _file_sha256(path: str) -> str:
    """Compute SHA-256 hex digest with normalized LF line endings (cross-OS stable)."""
    with open(path, "rb") as f:
        data = f.read().replace(b"\r\n", b"\n")
    return hashlib.sha256(data).hexdigest()


def test_predictor_singleton():
    """Predictor should initialize as a singleton with v2.0 model metadata."""
    predictor = Predictor.reload()
    assert predictor is not None
    assert any(predictor.model_version.startswith(p) for p in ["XGB", "LGBM", "GB", "RF", "LR"])
    assert predictor.algorithm in [
        "XGBRegressor",
        "LGBMRegressor",
        "GradientBoostingRegressor",
        "RandomForestRegressor",
        "LinearRegression",
    ]
    assert predictor.pipeline is not None
    assert predictor.district_encoder is not None


def test_predict_valid_inputs():
    """Predict should calculate positive price, price_per_sqft, and honest metadata."""
    predictor = Predictor.get_instance()
    result = predictor.predict(
        area=2200.0,
        bedrooms=3,
        bathrooms=2,
        location="Colombo",
        house_age=5,
        parking=1,
    )
    assert "predicted_price" in result
    assert result["predicted_price"] > 0
    assert result["price_per_sqft"] > 0
    assert result["model_version"] == predictor.model_version
    assert "area" in result["feature_importance"]
    assert result["low_data_warning"] is False
    assert result["district_sample_count"] > 1000


def test_predict_all_locations():
    """Predict should work for supported locations including aliases and low-data districts."""
    predictor = Predictor.get_instance()
    for loc in ["Colombo", "Kandy", "Galle", "Negombo", "Mannar", "Kilinochchi"]:
        result = predictor.predict(
            area=1500.0,
            bedrooms=2,
            bathrooms=1,
            location=loc,
            house_age=3,
            parking=1,
        )
        assert result["predicted_price"] > 0


def test_low_data_warning_flag():
    """Districts with < 10 training rows or unseen districts must flag low_data_warning."""
    predictor = Predictor.get_instance()
    for loc in ["Mannar", "Mullativu", "Trincomalee", "Kilinochchi", "Vavuniya"]:
        result = predictor.predict(
            area=1800.0,
            bedrooms=3,
            bathrooms=2,
            location=loc,
            house_age=5,
            parking=1,
        )
        assert result["low_data_warning"] is True
        assert result["district_sample_count"] < 10

    colombo = predictor.predict(
        area=1800.0,
        bedrooms=3,
        bathrooms=2,
        location="Colombo",
        house_age=5,
        parking=1,
    )
    assert colombo["low_data_warning"] is False
    assert colombo["district_sample_count"] >= 10


def test_prediction_interval_calibrated():
    """Prediction interval must bracket predicted_price and expose empirical coverage."""
    predictor = Predictor.get_instance()
    result = predictor.predict(
        area=2000.0,
        bedrooms=3,
        bathrooms=2,
        location="Colombo",
        house_age=5,
        parking=1,
    )
    pi = result["prediction_interval"]
    assert pi is not None
    assert pi["low"] <= result["predicted_price"] <= pi["high"]
    assert pi["method"] == "residual_quantile_log"
    assert 0.5 <= pi["level"] <= 0.99
    assert 0.0 < pi["empirical_coverage"] <= 1.0


def test_shap_waterfall_breakdown():
    """Verify SHAP Waterfall mathematical conservation and honest method labeling."""
    predictor = Predictor.get_instance()
    result = predictor.predict(
        area=2400.0,
        bedrooms=4,
        bathrooms=3,
        location="Colombo",
        house_age=4,
        parking=2,
    )
    assert "shap_breakdown" in result
    shap_info = result["shap_breakdown"]
    assert shap_info is not None
    assert result["explanation_method"] == "shap_tree_explainer_log_allocated"
    assert shap_info["explanation_method"] == "shap_tree_explainer_log_allocated"

    base_val = shap_info["base_value_lkr"]
    final_val = shap_info["final_predicted_price_lkr"]
    net_impact = shap_info["net_impact_lkr"]
    factors = shap_info["factors"]

    assert len(factors) == 6
    assert abs((base_val + net_impact) - final_val) < 0.05
    factor_sum = sum(f["impact_lkr"] for f in factors)
    assert abs(factor_sum - net_impact) < 0.05
    assert "log-scale SHAP" in shap_info["summary"]


def test_shap_honesty_when_explainer_unavailable():
    """When SHAP explainer is None, never return fake heuristic weights disguised as SHAP."""
    predictor = Predictor.get_instance()
    original_explainer = predictor.explainer
    try:
        predictor.explainer = None
        result = predictor.predict(
            area=2000.0,
            bedrooms=3,
            bathrooms=2,
            location="Colombo",
            house_age=5,
            parking=1,
        )
        assert result["shap_breakdown"] is None
        assert result["explanation_method"] == "unavailable"
    finally:
        predictor.explainer = original_explainer


def test_district_rate_encoder_no_target_leakage():
    """DistrictRateEncoder fitted on train rows must be completely unaffected by test targets."""
    X_train = pd.DataFrame({
        "location": ["Colombo"] * 5 + ["Kandy"] * 5,
        "area": [2000.0] * 10,
    })
    y_train = np.array([30_000_000.0] * 5 + [18_000_000.0] * 5)

    X_test = pd.DataFrame({
        "location": ["Colombo", "Kandy", "UnseenDistrict"],
        "area": [2000.0, 2000.0, 2000.0],
    })
    y_test_normal = np.array([30_000_000.0, 18_000_000.0, 10_000_000.0])
    y_test_extreme = y_test_normal * 1000.0  # wild test perturbation

    enc_a = DistrictRateEncoder(smoothing_k=5.0)
    enc_a.fit(X_train, y_train)
    out_a = enc_a.transform(X_test)

    enc_b = DistrictRateEncoder(smoothing_k=5.0)
    enc_b.fit(X_train, y_train)
    # y_test_extreme is never passed to fit; confirm encoder ignores X_test values too
    out_b = enc_b.transform(X_test.assign(area=[100.0, 99999.0, 500.0]))

    assert enc_a.district_rates_ == enc_b.district_rates_
    assert enc_a.national_avg_rate_ == enc_b.national_avg_rate_
    assert np.allclose(out_a["district_rate"], out_b["district_rate"])
    assert np.isclose(out_a.loc[2, "district_rate"], enc_a.national_avg_rate_)


def test_district_rate_encoder_log_target_matches_raw():
    """target_is_log=True on log1p(y) must match target_is_log=False on raw y."""
    X_train = pd.DataFrame({
        "location": ["Colombo"] * 6 + ["Galle"] * 4,
        "area": [1500.0, 2000.0, 2500.0, 1800.0, 2200.0, 3000.0, 1200.0, 1600.0, 2000.0, 1800.0],
    })
    y_raw = np.array([20e6, 28e6, 35e6, 24e6, 31e6, 45e6, 10e6, 14e6, 18e6, 16e6])

    enc_raw = DistrictRateEncoder(smoothing_k=20.0, target_is_log=False).fit(X_train, y_raw)
    enc_log = DistrictRateEncoder(smoothing_k=20.0, target_is_log=True).fit(X_train, np.log1p(y_raw))

    assert np.isclose(enc_raw.national_avg_rate_, enc_log.national_avg_rate_)
    for loc in enc_raw.district_rates_:
        assert np.isclose(enc_raw.district_rates_[loc], enc_log.district_rates_[loc])


def test_district_rate_encoder_empirical_bayes_smoothing():
    """A 1-row outlier district must shrink strongly toward the national average."""
    X_train = pd.DataFrame({
        "location": ["Colombo"] * 100 + ["TinyOutlier"],
        "area": [2000.0] * 101,
    })
    y_train = np.array([20_000_000.0] * 100 + [200_000_000.0])  # Rs 10k vs Rs 100k/sqft

    enc = DistrictRateEncoder(smoothing_k=20.0).fit(X_train, y_train)
    assert enc.district_rates_["TinyOutlier"] < 20_000.0
    assert enc.district_rates_["TinyOutlier"] > enc.district_rates_["Colombo"]
    assert 9_500.0 <= enc.district_rates_["Colombo"] <= 11_500.0


def test_model_metadata_consistency():
    """Verify metadata counts, SHA-256 fingerprint, model file, and honest metrics."""
    assert os.path.exists(METADATA_PATH)
    with open(METADATA_PATH, "r", encoding="utf-8") as f:
        metadata = json.load(f)

    selected = metadata["selected_model"]
    assert selected["leak_free"] is True
    assert selected["train_size"] + selected["test_size"] == selected["cleaned_row_count"]
    assert selected["cleaned_row_count"] <= selected["raw_row_count"]
    assert str(selected["cleaned_row_count"]) in selected["dataset_version"]

    expected_sha = _file_sha256(DATA_PATH)
    assert selected["dataset_sha256"] == expected_sha

    model_path = os.path.join(MODELS_DIR, selected["model_file"])
    assert os.path.exists(model_path)

    # Check honest district r2 masking for small test counts
    for loc, dm in selected["district_metrics"].items():
        if dm["count"] < 5:
            assert dm["r2"] is None, f"District {loc} with n={dm['count']} must have r2=null"

    # Check Mannar outlier rate was smoothed well below raw Rs. 30,751/sqft
    assert selected["district_rates"]["Mannar"] < 20_000.0

    # Check calibrated interval metadata
    cal = selected["interval_calibration"]
    assert cal["method"] == "residual_quantile_log"
    assert 0.0 < cal["empirical_coverage_test"] <= 1.0
    assert cal["q_low_log"] < 0 < cal["q_high_log"]


def test_fastapi_endpoints_contract():
    """Contract tests for /health, /model-info, and /predict via TestClient."""
    client = TestClient(app)

    # /health
    r_health = client.get("/health")
    assert r_health.status_code == 200
    health = r_health.json()
    assert health["status"] == "ok"
    assert health["model_loaded"] is True

    # /model-info
    r_info = client.get("/model-info")
    assert r_info.status_code == 200
    info = r_info.json()
    for field in [
        "model_version",
        "algorithm",
        "metrics",
        "cv_r2_mean",
        "cv_r2_std",
        "district_metrics",
        "interval_calibration",
        "dataset_sha256",
        "cleaned_row_count",
    ]:
        assert field in info and info[field] is not None

    # valid /predict
    r_pred = client.post(
        "/predict",
        json={
            "area": 2200,
            "bedrooms": 4,
            "bathrooms": 3,
            "location": "Colombo",
            "house_age": 3,
            "parking": 2,
        },
    )
    assert r_pred.status_code == 200
    pred = r_pred.json()
    assert pred["predicted_price"] > 0
    assert pred["prediction_interval"]["low"] <= pred["predicted_price"] <= pred["prediction_interval"]["high"]
    assert pred["explanation_method"] == "shap_tree_explainer_log_allocated"
    assert pred["low_data_warning"] is False

    # invalid location -> 422
    r_bad_loc = client.post(
        "/predict",
        json={
            "area": 2200,
            "bedrooms": 4,
            "bathrooms": 3,
            "location": "Atlantis",
            "house_age": 3,
            "parking": 2,
        },
    )
    assert r_bad_loc.status_code == 422

    # negative area -> 422
    r_bad_area = client.post(
        "/predict",
        json={
            "area": -500,
            "bedrooms": 4,
            "bathrooms": 3,
            "location": "Colombo",
            "house_age": 3,
            "parking": 2,
        },
    )
    assert r_bad_area.status_code == 422


def test_api_does_not_leak_internal_errors():
    """HTTP 500 and 503 responses must never expose raw internal exception strings."""
    client = TestClient(app)

    predictor = Predictor.get_instance()
    with patch.object(predictor, "predict", side_effect=RuntimeError("SECRET_INTERNAL_TRACE")):
        r_500 = client.post(
            "/predict",
            json={
                "area": 2000,
                "bedrooms": 3,
                "bathrooms": 2,
                "location": "Colombo",
                "house_age": 5,
                "parking": 1,
            },
        )
    assert r_500.status_code == 500
    assert "SECRET_INTERNAL_TRACE" not in r_500.text

    with patch("app.api.routes.Predictor.get_instance", side_effect=ModelNotFoundError("/secret/path/model.joblib")):
        r_503 = client.get("/model-info")
    assert r_503.status_code == 503
    assert "/secret/path/model.joblib" not in r_503.text
