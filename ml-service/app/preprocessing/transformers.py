"""
Custom leak-free scikit-learn transformers for RealEstateIQ.

Placed inside `app.preprocessing.transformers` so joblib pickle/unpickle
resolves the exact same module path in both training and FastAPI serving.
"""

from typing import Dict, Optional

import numpy as np
import pandas as pd
from sklearn.base import BaseEstimator, TransformerMixin


class DistrictRateEncoder(BaseEstimator, TransformerMixin):
    """
    Leak-free empirical Bayes smoothed district price-per-sqft encoder.

    Computes smoothed price-per-sqft strictly from training rows `(X, y)` inside
    `fit()`, shrinking low-sample districts toward the training national average
    using area-weighted prior mass:

        smoothed_rate_d = (sum_price_d + m * national_avg) / (sum_area_d + m)

    where ``m = smoothing_k * median_train_area``.

    Set ``target_is_log=True`` when placed inside a
    ``TransformedTargetRegressor(func=np.log1p, inverse_func=np.expm1)``
    so raw LKR prices are recovered via ``np.expm1(y)`` during ``fit()``.
    """

    def __init__(
        self,
        location_col: str = "location",
        area_col: str = "area",
        output_col: str = "district_rate",
        smoothing_k: float = 20.0,
        target_is_log: bool = False,
    ):
        self.location_col = location_col
        self.area_col = area_col
        self.output_col = output_col
        self.smoothing_k = smoothing_k
        self.target_is_log = target_is_log

    def fit(self, X: pd.DataFrame, y: Optional[np.ndarray] = None) -> "DistrictRateEncoder":
        if y is None:
            raise ValueError("DistrictRateEncoder.fit requires target values y.")

        if not isinstance(X, pd.DataFrame):
            raise TypeError("DistrictRateEncoder expects a pandas DataFrame as X.")

        locations = X[self.location_col].astype(str).to_numpy()
        areas = np.asarray(X[self.area_col], dtype=float)
        y_arr = np.asarray(y, dtype=float)

        if len(X) != len(y_arr):
            raise ValueError(
                f"X and y must have the same length, got {len(X)} and {len(y_arr)}."
            )

        prices = np.expm1(y_arr) if self.target_is_log else y_arr

        # Keep only valid positive area & non-negative price rows from training fold
        valid_mask = np.isfinite(areas) & (areas > 0) & np.isfinite(prices) & (prices >= 0)
        if not np.any(valid_mask):
            raise ValueError("No valid training rows with positive area and finite target.")

        valid_locs = locations[valid_mask]
        valid_areas = areas[valid_mask]
        valid_prices = prices[valid_mask]

        total_area = float(np.sum(valid_areas))
        total_price = float(np.sum(valid_prices))
        self.national_avg_rate_ = float(total_price / total_area)

        median_area = float(np.median(valid_areas))
        self.smoothing_area_ = float(max(0.0, self.smoothing_k) * median_area)

        tmp = pd.DataFrame({
            "loc": valid_locs,
            "area": valid_areas,
            "price": valid_prices,
        })
        grouped = tmp.groupby("loc", sort=True).agg(
            count=("price", "size"),
            sum_price=("price", "sum"),
            sum_area=("area", "sum"),
        )

        self.district_counts_: Dict[str, int] = {
            str(loc): int(row["count"]) for loc, row in grouped.iterrows()
        }
        self.district_rates_: Dict[str, float] = {
            str(loc): float(
                (row["sum_price"] + self.smoothing_area_ * self.national_avg_rate_)
                / (row["sum_area"] + self.smoothing_area_)
            )
            for loc, row in grouped.iterrows()
        }
        return self

    def transform(self, X: pd.DataFrame) -> pd.DataFrame:
        if not hasattr(self, "district_rates_") or not hasattr(self, "national_avg_rate_"):
            raise RuntimeError("DistrictRateEncoder must be fitted before calling transform().")

        X_out = X.copy()
        mapped = (
            X_out[self.location_col]
            .astype(str)
            .map(self.district_rates_)
            .fillna(self.national_avg_rate_)
            .astype(float)
        )
        X_out[self.output_col] = mapped
        return X_out

    def get_rates_summary(self) -> Dict[str, float]:
        """Return fitted smoothed district rates including national_avg."""
        if not hasattr(self, "district_rates_") or not hasattr(self, "national_avg_rate_"):
            return {}
        summary = dict(self.district_rates_)
        summary["national_avg"] = float(self.national_avg_rate_)
        return summary
