import numpy as np
import pandas as pd

from gw_worker.cleaning import daily_rainfall, daily_series


def test_daily_series_drops_flagged_readings_and_takes_median():
    times = pd.date_range("2025-01-01", periods=8, freq="6h", tz="UTC")
    readings = pd.DataFrame(
        {"station_id": 1, "observed_at": times, "level_mbgl": [10, 10.2, 99, 10.1, 11, 11, 11.2, 11.1]}
    )
    flags = pd.DataFrame({"station_id": [1], "observed_at": [times[2]], "kind": ["spike"]})
    daily = daily_series(readings, flags)
    assert daily[1].tolist() == [10.1, 11.05]


def test_short_gaps_are_filled_but_long_gaps_are_not():
    days = (
        list(pd.date_range("2025-01-01", periods=5, tz="UTC"))
        + list(pd.date_range("2025-01-09", periods=3, tz="UTC"))
        + list(pd.date_range("2025-01-25", periods=2, tz="UTC"))
    )
    readings = pd.DataFrame({"station_id": 1, "observed_at": days, "level_mbgl": np.arange(len(days), dtype=float)})
    daily = daily_series(readings, readings.iloc[0:0])
    assert daily[1].loc["2025-01-07"] == 4 + 2 * (5 - 4) / 4
    assert np.isnan(daily[1].loc["2025-01-15"])


def test_daily_rainfall_maps_district_to_stations(stations, rainfall):
    days = pd.date_range("2024-07-01", periods=10, freq="D")
    rain = daily_rainfall(rainfall, stations, days)
    assert list(rain.columns) == list(range(1, 7))
    assert (rain[1] == rain[2]).all()
    assert rain.notna().all().all()


def test_daily_rainfall_without_data_is_all_missing(stations):
    rain = daily_rainfall(
        pd.DataFrame(columns=["district", "day", "mm"]), stations, pd.date_range("2024-01-01", periods=3)
    )
    assert rain.isna().all().all()
