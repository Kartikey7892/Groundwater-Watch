"""Direct multi-horizon forecasting of depth to water.

For each horizon h (7, 14, 30 days) one gradient-boosting model, shared by all stations, learns
the change in depth from day t to day t+h. Features use only information available on day t
(past levels, past rainfall, season), so there is no look-ahead.

Every run is backtested on the most recent BACKTEST_DAYS of data against two baselines:
  - persistence: depth stays the same as today
  - seasonal naive: depth changes the way it did over the same dates last year
The model is only useful where it beats both, so both numbers are always reported.

Prediction intervals use split conformal prediction: the 80th percentile of absolute backtest
errors sets the interval half-width. Errors are much larger in the monsoon than in the dry
season, so the width is computed separately for each season. Coverage is checked out-of-sample:
widths are calibrated on half of the stations and tested on the other half over the same dates.
"""

from __future__ import annotations

import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingRegressor

HORIZONS = (7, 14, 30)
INTERVAL = 0.8
MONSOON_MONTHS = (6, 7, 8, 9, 10)
MIN_SEASON_ERRORS = 50


def season(days: pd.Series) -> np.ndarray:
    return np.where(pd.DatetimeIndex(days).month.isin(MONSOON_MONTHS), "monsoon", "dry")


def _half_widths(errors: np.ndarray, seasons: np.ndarray) -> dict[str, float]:
    overall = float(np.quantile(errors, INTERVAL))
    return {
        name: float(np.quantile(errors[seasons == name], INTERVAL))
        if (seasons == name).sum() >= MIN_SEASON_ERRORS
        else overall
        for name in ("monsoon", "dry")
    }


BACKTEST_DAYS = 180
MIN_TRAIN_ROWS = 500


def build_features(level: pd.DataFrame, rain: pd.DataFrame) -> pd.DataFrame:
    """Long frame with one row per (day, station) and all predictors known on that day."""
    has_rain = rain.notna().any().any()
    parts = []
    for station in level.columns:
        y = level[station]
        f = pd.DataFrame(index=level.index)
        f["station_id"] = station
        f["level"] = y
        for lag in (1, 7, 14, 30, 60, 90):
            f[f"change_{lag}d"] = y - y.shift(lag)
        f["vs_365d_mean"] = y - y.rolling(365, min_periods=180).mean()
        f["yoy_change"] = y - y.shift(365)
        doy = level.index.dayofyear.to_numpy()
        f["season_sin"] = np.sin(2 * np.pi * doy / 365.25)
        f["season_cos"] = np.cos(2 * np.pi * doy / 365.25)
        for h in HORIZONS:
            f[f"last_year_change_{h}d"] = y.shift(365 - h) - y.shift(365)
        if has_rain and station in rain.columns:
            r = rain[station]
            f["rain_7d"] = r.rolling(7, min_periods=1).sum()
            f["rain_30d"] = r.rolling(30, min_periods=1).sum()
            f["rain_90d"] = r.rolling(90, min_periods=1).sum()
            f["rain_ewm_60d"] = r.ewm(halflife=60).mean()
            f["rain_90d_vs_last_year"] = f["rain_90d"] - f["rain_90d"].shift(365)
        parts.append(f)
    frame = pd.concat(parts)
    frame.index.name = "day"
    return frame.reset_index()


def _targets(level: pd.DataFrame, horizon: int) -> pd.Series:
    future = level.shift(-horizon) - level
    long = future.stack(future_stack=True)
    long.index.names = ["day", "station_id"]
    return long


def _feature_columns(frame: pd.DataFrame) -> list[str]:
    return [c for c in frame.columns if c not in ("day", "station_id")]


def _model() -> HistGradientBoostingRegressor:
    return HistGradientBoostingRegressor(
        loss="absolute_error",
        max_iter=250,
        learning_rate=0.05,
        max_leaf_nodes=31,
        min_samples_leaf=40,
        l2_regularization=1.0,
        random_state=7,
    )


def _dataset(features: pd.DataFrame, level: pd.DataFrame, horizon: int) -> pd.DataFrame:
    target = _targets(level, horizon).rename("target").reset_index()
    data = features.merge(target, on=["day", "station_id"], how="left")
    return data[data["level"].notna()]


def backtest(features: pd.DataFrame, level: pd.DataFrame) -> dict:
    """Train on older data, test on the last BACKTEST_DAYS days. Returns errors per horizon in metres."""
    last_day = level.index.max()
    test_start = last_day - pd.Timedelta(days=BACKTEST_DAYS)
    cols = _feature_columns(features)
    results = {}
    for h in HORIZONS:
        data = _dataset(features, level, h).dropna(subset=["target"])
        target_day = data["day"] + pd.Timedelta(days=h)
        train = data[target_day < test_start]
        test = data[data["day"] >= test_start]
        if len(train) < MIN_TRAIN_ROWS or test.empty:
            continue
        pred = _model().fit(train[cols], train["target"]).predict(test[cols])
        actual = test["target"].to_numpy()
        errors = np.abs(pred - actual)
        seasonal = test[f"last_year_change_{h}d"].to_numpy()
        has_seasonal = ~np.isnan(seasonal)
        mae_model = float(errors.mean())
        mae_persist = float(np.mean(np.abs(actual)))
        mae_seasonal = (
            float(np.mean(np.abs(seasonal[has_seasonal] - actual[has_seasonal]))) if has_seasonal.any() else None
        )
        seasons = season(test["day"])
        calibrate = test["station_id"].to_numpy() % 2 == 0
        widths_cal = _half_widths(errors[calibrate], seasons[calibrate])
        allowed = np.array([widths_cal[x] for x in seasons[~calibrate]])
        coverage = float(np.mean(errors[~calibrate] <= allowed)) if (~calibrate).any() else None
        widths = _half_widths(errors, seasons)
        results[f"{h}d"] = {
            "mae_model_m": round(mae_model, 3),
            "mae_persistence_m": round(mae_persist, 3),
            "mae_seasonal_naive_m": round(mae_seasonal, 3) if mae_seasonal is not None else None,
            "improvement_vs_persistence_pct": round(100 * (1 - mae_model / mae_persist), 1) if mae_persist else None,
            "improvement_vs_seasonal_pct": round(100 * (1 - mae_model / mae_seasonal), 1) if mae_seasonal else None,
            "interval_half_width_m": {k: round(v, 3) for k, v in widths.items()},
            "interval_80_coverage": round(coverage, 3) if coverage is not None else None,
            "train_rows": int(len(train)),
            "test_rows": int(len(test)),
        }
    return results


def forecast(features: pd.DataFrame, level: pd.DataFrame, backtest_metrics: dict | None = None) -> pd.DataFrame:
    """Train on all history and forecast each station from its last observed day."""
    cols = _feature_columns(features)
    latest = features[features["level"].notna()].sort_values("day").groupby("station_id").tail(1)
    latest = latest[latest["day"] >= level.index.max() - pd.Timedelta(days=14)]
    rows = []
    for h in HORIZONS:
        train = _dataset(features, level, h).dropna(subset=["target"])
        if len(train) < MIN_TRAIN_ROWS or latest.empty:
            continue
        model = _model().fit(train[cols], train["target"])
        pred = model.predict(latest[cols])
        widths = (backtest_metrics or {}).get(f"{h}d", {}).get("interval_half_width_m")
        if widths is None:
            residuals = np.abs(model.predict(train[cols]) - train["target"].to_numpy())
            widths = _half_widths(residuals, season(train["day"]))
        target_seasons = season(latest["day"] + pd.Timedelta(days=h))
        for i, (_, row) in enumerate(latest.iterrows()):
            centre = row["level"] + pred[i]
            half_width = widths[target_seasons[i]]
            rows.append(
                {
                    "station_id": int(row["station_id"]),
                    "horizon_days": h,
                    "target_date": (row["day"] + pd.Timedelta(days=h)).date(),
                    "predicted_mbgl": round(centre, 3),
                    "lower_mbgl": round(max(centre - half_width, 0.0), 3),
                    "upper_mbgl": round(centre + half_width, 3),
                }
            )
    return pd.DataFrame(rows)
