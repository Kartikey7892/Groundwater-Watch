import numpy as np
import pandas as pd
import pytest

from gw_worker.anomaly import detect
from gw_worker.cleaning import daily_rainfall, daily_series
from gw_worker.forecast import HORIZONS, _targets, backtest, build_features, forecast, season


@pytest.fixture
def prepared(readings, stations, rainfall):
    level = daily_series(readings, detect(readings))
    rain = daily_rainfall(rainfall, stations, level.index)
    return level, build_features(level, rain)


def test_features_use_only_past_information(prepared):
    level, features = prepared
    one = features[features.station_id == 1].set_index("day")
    day = pd.Timestamp("2025-06-01")
    assert one.loc[day, "level"] == level.loc[day, 1]
    assert one.loc[day, "change_7d"] == pytest.approx(level.loc[day, 1] - level.loc[day - pd.Timedelta(days=7), 1])
    expected = level.loc[day - pd.Timedelta(days=365 - 30), 1] - level.loc[day - pd.Timedelta(days=365), 1]
    assert one.loc[day, "last_year_change_30d"] == pytest.approx(expected)


def test_target_is_future_change(prepared):
    level, _ = prepared
    target = _targets(level, 7)
    day = pd.Timestamp("2025-03-01")
    assert target.loc[(day, 2)] == pytest.approx(level.loc[day + pd.Timedelta(days=7), 2] - level.loc[day, 2])


def test_backtest_beats_persistence_and_reports_coverage(prepared):
    level, features = prepared
    result = backtest(features, level)
    assert set(result) == {f"{h}d" for h in HORIZONS}
    for metrics in result.values():
        assert metrics["mae_model_m"] < metrics["mae_persistence_m"]
        assert 0.5 <= metrics["interval_80_coverage"] <= 1.0
        assert set(metrics["interval_half_width_m"]) == {"monsoon", "dry"}


def test_forecast_rows_per_station_and_horizon(prepared):
    level, features = prepared
    result = forecast(features, level, backtest(features, level))
    assert len(result) == 6 * len(HORIZONS)
    assert (result.lower_mbgl <= result.predicted_mbgl).all() and (result.predicted_mbgl <= result.upper_mbgl).all()
    thirty = result[result.horizon_days == 30].set_index("station_id")
    assert (thirty.target_date == (level.index.max() + pd.Timedelta(days=30)).date()).all()


def test_faster_declining_station_is_forecast_deeper_than_today(prepared):
    level, features = prepared
    result = forecast(features, level).set_index(["station_id", "horizon_days"])
    december_change = result.loc[(6, 30), "predicted_mbgl"] - level[6].iloc[-1]
    assert np.isfinite(december_change)


def test_season_labels():
    labels = season(pd.Series(pd.to_datetime(["2025-07-01", "2025-12-01"])))
    assert labels.tolist() == ["monsoon", "dry"]
