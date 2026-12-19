"""Turn raw readings into one clean value per station per day."""

from __future__ import annotations

import pandas as pd

MAX_FILL_DAYS = 7


def daily_series(readings: pd.DataFrame, flags: pd.DataFrame) -> pd.DataFrame:
    """Drop flagged readings, take the daily median, and fill gaps of up to MAX_FILL_DAYS days.

    Returns a wide frame: index = day (datetime64), columns = station_id, values = depth (m).
    Longer gaps stay empty so the model never trains on made-up stretches.
    """
    if readings.empty:
        return pd.DataFrame()
    key = ["station_id", "observed_at"]
    df = readings.merge(flags[key].assign(_bad=True), on=key, how="left")
    df = df[df["_bad"].isna()]
    df["day"] = pd.to_datetime(df["observed_at"], utc=True).dt.tz_convert(None).dt.normalize()
    wide = df.pivot_table(index="day", columns="station_id", values="level_mbgl", aggfunc="median")
    full = pd.date_range(wide.index.min(), wide.index.max(), freq="D")
    wide = wide.reindex(full)
    wide.index.name = "day"
    return fill_short_gaps(wide, MAX_FILL_DAYS)


def fill_short_gaps(wide: pd.DataFrame, max_days: int) -> pd.DataFrame:
    """Linearly fill gaps of at most `max_days` missing days. Longer gaps are left fully empty.

    (pandas' interpolate(limit=n) would fill the first n days of a long gap, which invents data.)
    """
    filled = wide.interpolate(limit_area="inside")
    missing = wide.isna()
    run_id = (~missing).cumsum()
    run_length = missing.apply(lambda col: col.groupby(run_id[col.name]).transform("sum"))
    return filled.mask(missing & (run_length > max_days))


def daily_rainfall(rain: pd.DataFrame, stations: pd.DataFrame, days: pd.DatetimeIndex) -> pd.DataFrame:
    """Rainfall per station per day (from its district). Missing days count as 0 mm; NaN if no data at all."""
    out = pd.DataFrame(index=days, columns=stations["id"], dtype=float)
    if rain.empty:
        return out
    rain = rain.assign(day=pd.to_datetime(rain["day"]))
    by_district = rain.pivot_table(index="day", columns="district", values="mm").reindex(days)
    for _, station in stations.iterrows():
        if station["district"] in by_district.columns:
            out[station["id"]] = by_district[station["district"]].fillna(0.0)
    return out
