"""
RealEstateIQ ML Training Pipeline (v2.0 — Leak-Free & Honest Metrics)

Trains and evaluates multiple regression models on authentic Sri Lanka house price data.
- Splits train/test BEFORE any target-dependent transformation.
- Uses empirical Bayes smoothed `DistrictRateEncoder` INSIDE the sklearn Pipeline
  so zero target information ever leaks from test/validation folds into training.
- Reports 5-fold cross-validation metrics, held-out test metrics, per-district metrics,
  district coverage, dataset SHA-256 fingerprint, and calibrated empirical prediction intervals.
"""

import hashlib
import json
import os
import sys
from datetime import datetime, timezone
from typing import Dict, Tuple

import joblib
import numpy as np
import pandas as pd
from sklearn.base import clone
from sklearn.compose import ColumnTransformer, TransformedTargetRegressor
from sklearn.ensemble import GradientBoostingRegressor, RandomForestRegressor
from sklearn.linear_model import LinearRegression
from sklearn.metrics import mean_absolute_error, mean_squared_error, r2_score
from sklearn.model_selection import KFold, cross_val_predict, train_test_split
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import OneHotEncoder, StandardScaler
from sklearn.tree import DecisionTreeRegressor

# Ensure ml-service root is on sys.path so joblib pickles custom transformers
# with module path `app.preprocessing.transformers.DistrictRateEncoder`, matching serving.
BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if BASE_DIR not in sys.path:
    sys.path.insert(0, BASE_DIR)

from app.preprocessing.transformers import DistrictRateEncoder  # noqa: E402

DATA_PATH = os.path.join(BASE_DIR, "data", "house_data_extended.csv")
MODELS_DIR = os.path.join(BASE_DIR, "models")
METADATA_PATH = os.path.join(MODELS_DIR, "model_metadata.json")

# Feature Configuration
RAW_NUMERIC_FEATURES = ["area", "bedrooms", "bathrooms", "house_age", "parking"]
NUMERIC_FEATURES = ["area", "bedrooms", "bathrooms", "house_age", "parking", "district_rate"]
CATEGORICAL_FEATURES = ["location"]
TARGET = "price"
SMOOTHING_K = 20.0
INTERVAL_LEVEL = 0.80
LOW_DATA_THRESHOLD = 10
MIN_R2_DISTRICT_SAMPLES = 5

LOCATIONS = [
    # Western Province
    "Colombo", "Gampaha", "Kalutara",
    # Central Province
    "Kandy", "Matale", "Nuwara Eliya",
    # Southern Province
    "Galle", "Matara", "Hambantota",
    # Northern Province
    "Jaffna", "Kilinochchi", "Mannar", "Vavuniya", "Mullativu",
    # Eastern Province
    "Trincomalee", "Batticaloa", "Ampara",
    # North Western Province
    "Kurunegala", "Puttalam",
    # North Central Province
    "Anuradhapura", "Polonnaruwa",
    # Uva Province
    "Badulla", "Monaragala",
    # Sabaragamuwa Province
    "Ratnapura", "Kegalle",
]

MODEL_VERSION_PREFIX = {
    "LinearRegression": "LR",
    "DecisionTreeRegressor": "DT",
    "RandomForestRegressor": "RF",
    "GradientBoostingRegressor": "GB",
    "XGBRegressor": "XGB",
    "LGBMRegressor": "LGBM",
}


def compute_sha256(path: str) -> str:
    """Compute SHA-256 hex digest of a file."""
    digest = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            digest.update(chunk)
    return digest.hexdigest()


def load_and_validate(path: str) -> pd.DataFrame:
    """Load CSV and validate expected columns."""
    df = pd.read_csv(path)
    base_required = set(RAW_NUMERIC_FEATURES + CATEGORICAL_FEATURES + [TARGET])
    missing = base_required - set(df.columns)
    if missing:
        raise ValueError(f"Missing columns in dataset: {missing}")
    print(f"[OK] Dataset loaded: {len(df)} rows, {len(df.columns)} columns")
    return df


def clean_data(df: pd.DataFrame) -> Tuple[pd.DataFrame, Dict]:
    """Drop nulls, exact duplicates, invalid locations, and non-positive price/area rows."""
    raw_row_count = int(len(df))

    df_no_null = df.dropna()
    nulls_removed = int(raw_row_count - len(df_no_null))

    df_dedup = df_no_null.drop_duplicates()
    duplicates_removed = int(len(df_no_null) - len(df_dedup))

    valid_loc_mask = df_dedup["location"].isin(LOCATIONS)
    invalid_location_removed = int((~valid_loc_mask).sum())
    df_loc = df_dedup[valid_loc_mask]

    positive_mask = (df_loc["price"] > 0) & (df_loc["area"] > 0)
    non_positive_removed = int((~positive_mask).sum())
    df_clean = df_loc[positive_mask].copy().reset_index(drop=True)

    cleaned_row_count = int(len(df_clean))
    district_counts = {
        str(k): int(v)
        for k, v in df_clean["location"].value_counts().sort_index().items()
    }

    print(
        f"     Cleaned: raw={raw_row_count}, nulls_removed={nulls_removed}, "
        f"duplicates_removed={duplicates_removed}, invalid_loc={invalid_location_removed}, "
        f"non_positive={non_positive_removed}, cleaned={cleaned_row_count}"
    )

    stats = {
        "raw_row_count": raw_row_count,
        "nulls_removed": nulls_removed,
        "duplicates_removed": duplicates_removed,
        "invalid_location_removed": invalid_location_removed,
        "non_positive_removed": non_positive_removed,
        "cleaned_row_count": cleaned_row_count,
        "district_counts": district_counts,
    }
    return df_clean, stats


def build_preprocessor() -> ColumnTransformer:
    """StandardScales numeric features (including encoded district_rate) and OHEs location."""
    numeric_transformer = StandardScaler()
    categorical_transformer = OneHotEncoder(
        categories=[LOCATIONS],
        drop=None,
        sparse_output=False,
        handle_unknown="ignore",
    )
    return ColumnTransformer(
        transformers=[
            ("num", numeric_transformer, NUMERIC_FEATURES),
            ("cat", categorical_transformer, CATEGORICAL_FEATURES),
        ],
        remainder="drop",
    )


def build_wrapped_model(estimator, smoothing_k: float = SMOOTHING_K) -> TransformedTargetRegressor:
    """
    Build leak-free pipeline wrapped in log1p/expm1 TransformedTargetRegressor.
    DistrictRateEncoder fits strictly on training rows inside each split/fold.
    """
    pipeline = Pipeline([
        (
            "district_encoder",
            DistrictRateEncoder(
                location_col="location",
                area_col="area",
                output_col="district_rate",
                smoothing_k=smoothing_k,
                target_is_log=True,
            ),
        ),
        ("preprocessor", build_preprocessor()),
        ("model", clone(estimator)),
    ])
    return TransformedTargetRegressor(
        regressor=pipeline,
        func=np.log1p,
        inverse_func=np.expm1,
    )


def get_candidate_models() -> dict:
    """Return candidate regressors to compare including XGBoost and LightGBM."""
    models = {
        "LinearRegression": LinearRegression(),
        "DecisionTreeRegressor": DecisionTreeRegressor(max_depth=10, random_state=42),
        "RandomForestRegressor": RandomForestRegressor(
            n_estimators=150, max_depth=14, min_samples_leaf=2, random_state=42, n_jobs=-1
        ),
        "GradientBoostingRegressor": GradientBoostingRegressor(
            n_estimators=220, max_depth=6, learning_rate=0.06, subsample=0.85, random_state=42
        ),
    }

    try:
        from xgboost import XGBRegressor

        models["XGBRegressor"] = XGBRegressor(
            n_estimators=350,
            max_depth=6,
            learning_rate=0.04,
            subsample=0.85,
            colsample_bytree=0.85,
            random_state=42,
            n_jobs=-1,
        )
    except ImportError:
        pass

    try:
        from lightgbm import LGBMRegressor

        models["LGBMRegressor"] = LGBMRegressor(
            n_estimators=350,
            max_depth=7,
            num_leaves=35,
            learning_rate=0.04,
            subsample=0.85,
            colsample_bytree=0.85,
            random_state=42,
            verbose=-1,
            n_jobs=-1,
        )
    except ImportError:
        pass

    return models


def compute_metrics(y_true, preds) -> Dict[str, float]:
    """Compute MAE, RMSE, R2, and Log-R2 honestly."""
    preds_clipped = np.maximum(preds, 1.0)
    return {
        "mae": round(float(mean_absolute_error(y_true, preds)), 2),
        "rmse": round(float(np.sqrt(mean_squared_error(y_true, preds))), 2),
        "r2": round(float(r2_score(y_true, preds)), 4),
        "log_r2": round(float(r2_score(np.log1p(y_true), np.log1p(preds_clipped))), 4),
    }


def evaluate_model(wrapped_model, X_train, X_test, y_train, y_test, model_name: str):
    """Fit model on training split and evaluate on untouched held-out test set."""
    wrapped_model.fit(X_train, y_train)
    preds = wrapped_model.predict(X_test)
    metrics = compute_metrics(y_test, preds)
    metrics["model_name"] = model_name
    return metrics, preds


def compute_cv_and_interval_calibration(
    estimator,
    X_train: pd.DataFrame,
    y_train: pd.Series,
    y_test: pd.Series,
    test_preds: np.ndarray,
    level: float = INTERVAL_LEVEL,
) -> Tuple[Dict[str, float], Dict]:
    """
    Run 5-fold leak-free cross-validation on X_train and calibrate empirical
    prediction intervals from strictly out-of-fold log-space residuals.
    """
    kf = KFold(n_splits=5, shuffle=True, random_state=42)
    cv_r2_scores = []
    cv_log_r2_scores = []
    cv_mae_scores = []
    oof_preds = np.zeros(len(y_train), dtype=float)

    y_train_arr = np.asarray(y_train, dtype=float)
    for train_idx, val_idx in kf.split(X_train):
        fold_model = build_wrapped_model(estimator, smoothing_k=SMOOTHING_K)
        fold_model.fit(X_train.iloc[train_idx], y_train.iloc[train_idx])
        val_pred = fold_model.predict(X_train.iloc[val_idx])
        oof_preds[val_idx] = val_pred

        val_true = y_train_arr[val_idx]
        cv_r2_scores.append(float(r2_score(val_true, val_pred)))
        cv_log_r2_scores.append(
            float(r2_score(np.log1p(val_true), np.log1p(np.maximum(val_pred, 1.0))))
        )
        cv_mae_scores.append(float(mean_absolute_error(val_true, val_pred)))

    cv_summary = {
        "cv_r2_mean": round(float(np.mean(cv_r2_scores)), 4),
        "cv_r2_std": round(float(np.std(cv_r2_scores)), 4),
        "cv_log_r2_mean": round(float(np.mean(cv_log_r2_scores)), 4),
        "cv_mae_mean": round(float(np.mean(cv_mae_scores)), 2),
    }

    # Log-scale residuals from out-of-fold training predictions (zero test leakage)
    residuals_log = np.log1p(y_train_arr) - np.log1p(np.maximum(oof_preds, 1.0))
    alpha = 1.0 - level
    q_low_log = float(np.quantile(residuals_log, alpha / 2.0))
    q_high_log = float(np.quantile(residuals_log, 1.0 - alpha / 2.0))

    # Measure honest empirical coverage on the untouched held-out test set
    test_log_preds = np.log1p(np.maximum(test_preds, 1.0))
    test_low = np.expm1(test_log_preds + q_low_log)
    test_high = np.expm1(test_log_preds + q_high_log)
    y_test_arr = np.asarray(y_test, dtype=float)
    empirical_coverage_test = float(np.mean((y_test_arr >= test_low) & (y_test_arr <= test_high)))

    # Also compute 90% diagnostic coverage for transparency
    q_low_90 = float(np.quantile(residuals_log, 0.05))
    q_high_90 = float(np.quantile(residuals_log, 0.95))
    cov_90 = float(
        np.mean(
            (y_test_arr >= np.expm1(test_log_preds + q_low_90))
            & (y_test_arr <= np.expm1(test_log_preds + q_high_90))
        )
    )

    interval_calibration = {
        "level": level,
        "q_low_log": round(q_low_log, 6),
        "q_high_log": round(q_high_log, 6),
        "empirical_coverage_test": round(empirical_coverage_test, 4),
        "method": "residual_quantile_log",
        "source": "5fold_oof_training_residuals",
        "diagnostic_90": {
            "q_low_log": round(q_low_90, 6),
            "q_high_log": round(q_high_90, 6),
            "empirical_coverage_test": round(cov_90, 4),
        },
    }
    return cv_summary, interval_calibration


def compute_district_metrics(
    X_test: pd.DataFrame, y_test: pd.Series, test_preds: np.ndarray
) -> Dict[str, Dict]:
    """Compute held-out test metrics per district; r2 is None when count < 5."""
    eval_df = pd.DataFrame({
        "location": X_test["location"].astype(str).to_numpy(),
        "y_true": np.asarray(y_test, dtype=float),
        "y_pred": np.asarray(test_preds, dtype=float),
    })
    district_metrics: Dict[str, Dict] = {}
    for loc, grp in eval_df.groupby("location", sort=True):
        count = int(len(grp))
        mae = round(float(mean_absolute_error(grp["y_true"], grp["y_pred"])), 2)
        rmse = round(float(np.sqrt(mean_squared_error(grp["y_true"], grp["y_pred"]))), 2)
        r2_val = (
            round(float(r2_score(grp["y_true"], grp["y_pred"])), 4)
            if count >= MIN_R2_DISTRICT_SAMPLES
            else None
        )
        district_metrics[str(loc)] = {
            "count": count,
            "mae": mae,
            "rmse": rmse,
            "r2": r2_val,
        }
    return district_metrics


def compute_district_coverage(train_counts: Dict[str, int]) -> Dict[str, list]:
    """Categorize all 25 Sri Lankan districts by training sample count."""
    well_represented = []
    low_data = []
    missing = []
    for loc in LOCATIONS:
        cnt = int(train_counts.get(loc, 0))
        if cnt >= LOW_DATA_THRESHOLD:
            well_represented.append(loc)
        elif cnt > 0:
            low_data.append(loc)
        else:
            missing.append(loc)
    return {
        "well_represented": well_represented,
        "low_data": low_data,
        "missing": missing,
    }


def get_feature_importance(wrapped_model) -> dict:
    """Extract feature importance from the fitted estimator."""
    pipeline = (
        wrapped_model.regressor_
        if hasattr(wrapped_model, "regressor_")
        else wrapped_model
    )
    model = pipeline.named_steps["model"]
    preprocessor = pipeline.named_steps["preprocessor"]

    num_names = NUMERIC_FEATURES.copy()
    ohe = preprocessor.named_transformers_["cat"]
    cat_names = list(ohe.get_feature_names_out(CATEGORICAL_FEATURES))
    all_names = num_names + cat_names

    importance_dict = {}
    if hasattr(model, "feature_importances_"):
        importances = model.feature_importances_
        importance_dict = {
            name: round(float(imp), 6) for name, imp in zip(all_names, importances)
        }
    elif hasattr(model, "coef_"):
        coefs = np.abs(model.coef_)
        total = coefs.sum()
        importance_dict = {
            name: round(float(c / total), 6) if total > 0 else 0.0
            for name, c in zip(all_names, coefs)
        }
    return importance_dict


def train():
    """Full leak-free training pipeline with empirical Bayes encoding and honest metrics."""
    os.makedirs(MODELS_DIR, exist_ok=True)

    dataset_sha256 = compute_sha256(DATA_PATH)
    df = load_and_validate(DATA_PATH)
    df, clean_stats = clean_data(df)

    num_present_districts = len(clean_stats["district_counts"])
    dataset_version = (
        f"v4.1-authentic-sl-{num_present_districts}-districts-"
        f"{clean_stats['cleaned_row_count']}rows"
    )

    # IMPORTANT: Split raw features BEFORE any target-dependent computation!
    X = df[RAW_NUMERIC_FEATURES + CATEGORICAL_FEATURES]
    y = df[TARGET]

    X_train, X_test, y_train, y_test = train_test_split(
        X, y, test_size=0.2, random_state=42
    )
    print(f"\n[INFO] Dataset SHA-256: {dataset_sha256}")
    print(f"[INFO] Dataset version: {dataset_version}")
    print(f"[INFO] Train: {len(X_train)} rows | Test: {len(X_test)} rows (split BEFORE encoding)")

    train_district_counts = {
        str(k): int(v)
        for k, v in X_train["location"].value_counts().sort_index().items()
    }
    district_coverage = compute_district_coverage(train_district_counts)
    print(
        f"[INFO] District coverage (train): "
        f"{len(district_coverage['well_represented'])} well-represented (>=10), "
        f"{len(district_coverage['low_data'])} low-data (1-9), "
        f"{len(district_coverage['missing'])} missing (0)"
    )

    candidates = get_candidate_models()
    results = []
    test_preds_by_model = {}

    print("\n[INFO] Training and evaluating leak-free log-scale models...\n")
    for model_name, raw_model in candidates.items():
        wrapped = build_wrapped_model(raw_model, smoothing_k=SMOOTHING_K)
        metrics, preds = evaluate_model(
            wrapped, X_train, X_test, y_train, y_test, model_name
        )
        results.append(metrics)
        test_preds_by_model[model_name] = preds
        print(
            f"  {model_name:<30} MAE=Rs. {metrics['mae']:>11,.0f}  "
            f"RMSE=Rs. {metrics['rmse']:>11,.0f}  "
            f"Raw-R2={metrics['r2']:.4f}  "
            f"Log-R2={metrics['log_r2']:.4f}"
        )

    # Select champion model based on highest held-out Log-R2
    best = max(results, key=lambda r: r.get("log_r2", r["r2"]))
    best_model_name = best["model_name"]
    best_test_preds = test_preds_by_model[best_model_name]
    print(
        f"\n[WINNER] Best model: {best_model_name} "
        f"(Log-R2={best['log_r2']}, Raw-R2={best['r2']})"
    )

    # 5-fold leak-free CV & empirical interval calibration on training set only
    print("\n[INFO] Running 5-fold leak-free CV & residual quantile calibration...")
    cv_summary, interval_calibration = compute_cv_and_interval_calibration(
        estimator=candidates[best_model_name],
        X_train=X_train,
        y_train=y_train,
        y_test=y_test,
        test_preds=best_test_preds,
        level=INTERVAL_LEVEL,
    )
    print(
        f"  5-Fold CV: R2={cv_summary['cv_r2_mean']:.4f} (+/- {cv_summary['cv_r2_std']:.4f})  "
        f"Log-R2={cv_summary['cv_log_r2_mean']:.4f}  "
        f"MAE=Rs. {cv_summary['cv_mae_mean']:,.0f}"
    )
    print(
        f"  Interval ({int(INTERVAL_LEVEL * 100)}%): "
        f"q_low_log={interval_calibration['q_low_log']:.4f}, "
        f"q_high_log={interval_calibration['q_high_log']:.4f}, "
        f"empirical_coverage_test={interval_calibration['empirical_coverage_test']:.4f}"
    )

    # District-wise metrics on held-out test set
    district_metrics = compute_district_metrics(X_test, y_test, best_test_preds)
    print("\n[INFO] Held-out Test Metrics by District (top 10 by count):")
    for loc, dm in sorted(district_metrics.items(), key=lambda x: -x[1]["count"])[:10]:
        r2_str = f"{dm['r2']:.4f}" if dm["r2"] is not None else "null (n<5)"
        print(
            f"  {loc:<15} n={dm['count']:<5} MAE=Rs. {dm['mae']:>11,.0f}  "
            f"RMSE=Rs. {dm['rmse']:>11,.0f}  R2={r2_str}"
        )

    # Refit winning leak-free pipeline on all cleaned data for production serving
    final_wrapped_model = build_wrapped_model(
        candidates[best_model_name], smoothing_k=SMOOTHING_K
    )
    final_wrapped_model.fit(X, y)

    encoder: DistrictRateEncoder = final_wrapped_model.regressor_.named_steps["district_encoder"]
    district_rates = encoder.get_rates_summary()
    district_sample_counts = dict(encoder.district_counts_)
    baseline_lkr_value = round(float(np.expm1(np.mean(np.log1p(y)))), 2)

    print(
        f"\n[INFO] Smoothed district rates check (smoothing_k={SMOOTHING_K}, "
        f"smoothing_area={encoder.smoothing_area_:,.0f} sqft):"
    )
    for loc in ["Colombo", "Gampaha", "Kandy", "Jaffna", "Mannar", "Trincomalee", "Mullativu"]:
        cnt = district_sample_counts.get(loc, 0)
        rate = district_rates.get(loc, district_rates["national_avg"])
        print(f"  {loc:<15} n={cnt:<5} smoothed_rate=Rs. {rate:>9,.1f}/sqft")
    print(f"  {'national_avg':<15}        rate=Rs. {district_rates['national_avg']:>9,.1f}/sqft")

    # Feature importance
    importance = get_feature_importance(final_wrapped_model)
    print("\n[INFO] Top Feature Importances:")
    top_feats = sorted(importance.items(), key=lambda x: -x[1])[:10]
    for feat, val in top_feats:
        bar = "#" * int(val * 40)
        print(f"  {feat:<30} {bar} {val:.4f}")

    # Save winning artifact and remove stale legacy pipeline_*.joblib files
    prefix = MODEL_VERSION_PREFIX.get(best_model_name, "ML")
    version = f"{prefix}-v2.0"
    model_filename = f"pipeline_{version.lower().replace('-', '_')}.joblib"
    model_path = os.path.join(MODELS_DIR, model_filename)

    joblib.dump(final_wrapped_model, model_path)
    print(f"\n[SAVED] Pipeline -> {model_path}")

    for existing_file in os.listdir(MODELS_DIR):
        if (
            existing_file.startswith("pipeline_")
            and existing_file.endswith(".joblib")
            and existing_file != model_filename
        ):
            stale_path = os.path.join(MODELS_DIR, existing_file)
            os.remove(stale_path)
            print(f"[REMOVED] Stale artifact -> {stale_path}")

    # Save honest metadata
    metadata = {
        "selected_model": {
            "model_name": best_model_name,
            "version": version,
            "algorithm": best_model_name,
            "metrics": {
                "mae": best["mae"],
                "rmse": best["rmse"],
                "r2": best["r2"],
                "log_r2": best["log_r2"],
            },
            "cv_r2_mean": cv_summary["cv_r2_mean"],
            "cv_r2_std": cv_summary["cv_r2_std"],
            "cv_log_r2_mean": cv_summary["cv_log_r2_mean"],
            "cv_mae_mean": cv_summary["cv_mae_mean"],
            "district_metrics": district_metrics,
            "district_coverage": district_coverage,
            "district_sample_counts": district_sample_counts,
            "interval_calibration": interval_calibration,
            "feature_importance": importance,
            "district_rates": district_rates,
            "baseline_lkr_value": baseline_lkr_value,
            "dataset_version": dataset_version,
            "dataset_sha256": dataset_sha256,
            "raw_row_count": clean_stats["raw_row_count"],
            "nulls_removed": clean_stats["nulls_removed"],
            "duplicates_removed": clean_stats["duplicates_removed"],
            "cleaned_row_count": clean_stats["cleaned_row_count"],
            "smoothing_k": SMOOTHING_K,
            "leak_free": True,
            "training_date": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
            "status": "production",
            "model_file": model_filename,
            "input_features": RAW_NUMERIC_FEATURES + CATEGORICAL_FEATURES,
            "numeric_features": NUMERIC_FEATURES,
            "categorical_features": CATEGORICAL_FEATURES,
            "locations": LOCATIONS,
            "target": TARGET,
            "train_size": int(len(X_train)),
            "test_size": int(len(X_test)),
        },
        "all_model_results": results,
    }

    with open(METADATA_PATH, "w", encoding="utf-8") as f:
        json.dump(metadata, f, indent=2)
    print(f"[SAVED] Metadata -> {METADATA_PATH}")

    # Verification predictions across districts
    print("\n[VERIFICATION] Sample Predictions across Sri Lanka (raw inputs, no pre-encoding):")
    test_locs = [
        "Colombo", "Kandy", "Galle", "Jaffna", "Batticaloa",
        "Gampaha", "Nuwara Eliya", "Badulla", "Anuradhapura", "Ampara",
        "Mannar", "Trincomalee", "Monaragala", "Matara", "Kurunegala", "Kalutara",
    ]
    for loc in test_locs:
        sample = pd.DataFrame([{
            "area": 2000.0,
            "bedrooms": 3,
            "bathrooms": 2,
            "house_age": 5,
            "parking": 1,
            "location": loc,
        }])
        pred_p = float(final_wrapped_model.predict(sample)[0])
        print(f"  {loc:<15}: Rs. {pred_p:>14,.0f}  (Rs. {pred_p / 2000:>6.0f}/sqft)")

    print("\n[OK] Training complete.\n")
    return metadata


if __name__ == "__main__":
    train()
