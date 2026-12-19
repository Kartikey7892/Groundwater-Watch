import numpy as np
import pandas as pd

from gw_worker.risk import assess, trend_m_per_year
from gw_worker.summary import _numbers, district_summaries, template_summary


def series(days: int, per_year: float) -> pd.Series:
    idx = pd.date_range("2024-01-01", periods=days, freq="D")
    seasonal = 1.5 * np.cos(2 * np.pi * (idx.dayofyear - 160) / 365)
    return pd.Series(10 + per_year * np.arange(days) / 365.25 + seasonal, index=idx)


def test_trend_ignores_the_seasonal_cycle():
    assert abs(trend_m_per_year(series(800, 0.8)) - 0.8) < 0.05
    assert abs(trend_m_per_year(series(800, 0.0))) < 0.05
    assert trend_m_per_year(series(300, 1.0)) is None


def test_trend_is_not_fooled_by_a_dry_monsoon():
    """A wet first year and a dry second year make water deeper without any long-term decline."""
    idx = pd.date_range("2024-01-01", periods=900, freq="D")
    rng = np.random.default_rng(1)
    year_factor = np.where(idx.year == 2024, 1.6, 0.4)
    rain = pd.Series(np.where(idx.month.isin([7, 8, 9]), rng.exponential(12, len(idx)) * year_factor, 0.0), index=idx)
    memory = rain.ewm(halflife=50).mean()
    seasonal = 1.0 * np.cos(2 * np.pi * (idx.dayofyear - 160) / 365)
    level = pd.Series(12 + 0.2 * np.arange(len(idx)) / 365.25 + seasonal - 0.6 * memory, index=idx)
    naive = level[-365:].mean() - level[-730:-365].mean()
    adjusted = trend_m_per_year(level, rain)
    assert naive > 0.5
    assert abs(adjusted - 0.2) < 0.15


def _inputs(trends: dict[int, float], forecast_offset: float = 0.0):
    level = pd.DataFrame({sid: series(800, t) for sid, t in trends.items()})
    forecasts = pd.DataFrame(
        [
            {"station_id": sid, "horizon_days": 30, "predicted_mbgl": level[sid].iloc[-1] + forecast_offset}
            for sid in trends
        ]
    )
    times = pd.date_range(level.index[-8], periods=28, freq="6h", tz="UTC")
    readings = pd.concat(
        [pd.DataFrame({"station_id": sid, "observed_at": times, "level_mbgl": 10.0}) for sid in trends]
    )
    flags = pd.DataFrame(columns=["station_id", "observed_at", "kind", "score"])
    return level, forecasts, flags, readings


def test_risk_levels_follow_trend_thresholds():
    result = assess(*_inputs({1: 0.1, 2: 0.6, 3: 1.3})).set_index("station_id")
    assert result.loc[1, "risk_level"] == "safe"
    assert result.loc[2, "risk_level"] == "watch"
    assert result.loc[3, "risk_level"] == "critical"
    assert "falling 1.3" in result.loc[3, "reasons"][0]


def test_record_breaking_forecast_is_critical_even_without_trend():
    result = assess(*_inputs({1: 0.0}, forecast_offset=5.0)).set_index("station_id")
    assert result.loc[1, "risk_level"] == "critical"
    assert "deeper than any level on record" in result.loc[1, "reasons"][0]


def test_faulty_sensor_flag_from_recent_anomaly_share():
    level, forecasts, flags, readings = _inputs({1: 0.1})
    recent = readings.tail(10)
    flags = pd.DataFrame({"station_id": 1, "observed_at": recent.observed_at, "kind": "spike", "score": 9.0})
    result = assess(level, forecasts, flags, readings).set_index("station_id")
    assert bool(result.loc[1, "faulty_sensor"]) is True
    assert result.loc[1, "anomaly_share_7d"] >= 0.25


def test_short_or_stale_history_is_unknown():
    level = pd.DataFrame({1: series(300, 0.5)})
    readings = pd.DataFrame(
        {"station_id": [1], "observed_at": [pd.Timestamp("2024-04-01", tz="UTC")], "level_mbgl": [10.0]}
    )
    result = assess(
        level,
        pd.DataFrame(columns=["station_id", "horizon_days", "predicted_mbgl"]),
        pd.DataFrame(columns=["station_id", "observed_at", "kind", "score"]),
        readings,
    )
    assert result.loc[0, "risk_level"] == "unknown"


def test_template_summary_and_gemini_number_guard(monkeypatch):
    rows = pd.DataFrame(
        {
            "name": ["Well A", "Well B"],
            "risk_level": ["critical", "safe"],
            "latest_mbgl": [18.0, 12.0],
            "trend_m_per_year": [1.4, 0.2],
            "faulty_sensor": [True, False],
        }
    )
    text = template_summary("Ghaziabad", rows)
    assert text.startswith("Ghaziabad: 2 wells monitored (1 critical, 1 safe).")
    assert "15.0 m below ground" in text and "Well A at 1.40 m" in text and "1 sensor needs" in text
    assert _numbers("1.40 m and 15.0") == {"1.4", "15"}

    risk = rows.assign(station_id=[1, 2]).drop(columns="name")
    stations = pd.DataFrame({"id": [1, 2], "name": ["Well A", "Well B"], "district": ["Ghaziabad", "Ghaziabad"]})
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    result = district_summaries(risk, stations)
    assert result.loc[0, "generated_by"] == "template"

    import gw_worker.summary as summary

    monkeypatch.setenv("GEMINI_API_KEY", "k")
    monkeypatch.setattr(summary, "gemini_rewrite", lambda text, key: None)
    assert district_summaries(risk, stations).loc[0, "generated_by"] == "template"
    monkeypatch.setattr(summary, "gemini_rewrite", lambda text, key: "Rewritten.")
    assert district_summaries(risk, stations).loc[0, "summary"] == "Rewritten."
