"""Risk level per station: safe, watch, critical or unknown.

These thresholds are illustrative and configurable. They are not the official CGWB
categories (safe / semi-critical / critical / over-exploited), which are based on how much
of the annual recharge is extracted.

  critical: falling 1.0 m/year or faster, OR the 30-day forecast is deeper than any level on record
  watch:    falling 0.5 m/year or faster, OR the 30-day forecast is deeper than the station's 90th percentile
  unknown:  less than a year of clean data, or no recent data
"""

from __future__ import annotations

import numpy as np
import pandas as pd

TREND_CRITICAL = 1.0
TREND_WATCH = 0.5
MIN_HISTORY_DAYS = 365
TREND_WINDOW_DAYS = 3 * 365
STALE_DAYS = 14
FAULTY_SHARE = 0.25


def trend_m_per_year(series: pd.Series, rain: pd.Series | None = None) -> float | None:
    """Long-term trend in metres per year, separated from the seasonal cycle and from rainfall.

    Fits depth ~ time + yearly sine/cosine + recent rainfall (30- and 90-day half-life averages)
    by least squares over the last TREND_WINDOW_DAYS days, and returns the time coefficient.
    Without the rainfall terms a dry monsoon looks like long-term decline. Needs a full year
    of data, because with less the seasonal cycle cannot be separated from the trend.
    """
    s = series.dropna()
    if len(s) < MIN_HISTORY_DAYS:
        return None
    s = s[s.index > s.index.max() - pd.Timedelta(days=TREND_WINDOW_DAYS)]
    t = (s.index - s.index[0]).days.to_numpy() / 365.25
    doy = s.index.dayofyear.to_numpy()
    columns = [t, np.sin(2 * np.pi * doy / 365.25), np.cos(2 * np.pi * doy / 365.25)]
    if rain is not None and rain.notna().any():
        filled = rain.fillna(0.0)
        for halflife in (30, 90):
            columns.append(filled.ewm(halflife=halflife).mean().reindex(s.index).to_numpy())
    X = np.column_stack([*columns, np.ones(len(s))])
    ok = np.all(np.isfinite(X), axis=1)
    if ok.sum() < MIN_HISTORY_DAYS:
        return None
    coef = np.linalg.lstsq(X[ok], s.to_numpy()[ok], rcond=None)[0]
    return float(coef[0])


def assess(
    level: pd.DataFrame,
    forecasts: pd.DataFrame,
    flags: pd.DataFrame,
    readings: pd.DataFrame,
    rain: pd.DataFrame | None = None,
) -> pd.DataFrame:
    last_day = level.index.max()
    f30 = (
        forecasts[forecasts["horizon_days"] == 30].set_index("station_id")["predicted_mbgl"]
        if not forecasts.empty
        else pd.Series(dtype=float)
    )

    readings = readings.assign(observed_at=pd.to_datetime(readings["observed_at"], utc=True))
    flags = flags.assign(observed_at=pd.to_datetime(flags["observed_at"], utc=True))
    rows = []
    for station in level.columns:
        s = level[station].dropna()
        mine = readings[readings["station_id"] == station]
        cutoff = mine["observed_at"].max() - pd.Timedelta(days=7) if not mine.empty else None
        recent = mine[mine["observed_at"] > cutoff] if cutoff is not None else mine
        recent_flags = (
            flags[(flags["station_id"] == station) & (flags["observed_at"] > cutoff)]
            if cutoff is not None
            else flags.iloc[0:0]
        )
        share = len(recent_flags) / len(recent) if len(recent) else 0.0
        last4 = mine.sort_values("observed_at").tail(4)["observed_at"]
        stuck_now = bool(
            len(last4) == 4
            and flags[(flags["station_id"] == station) & (flags["kind"] == "stuck")]["observed_at"]
            .isin(last4.iloc[1:])
            .all()
        )
        faulty = share >= FAULTY_SHARE or stuck_now

        row = {
            "station_id": int(station),
            "risk_level": "unknown",
            "latest_mbgl": None,
            "latest_day": None,
            "trend_m_per_year": None,
            "forecast_30d_mbgl": None,
            "watch_threshold": None,
            "critical_threshold": None,
            "faulty_sensor": faulty,
            "anomaly_share_7d": round(share, 3),
            "reasons": [],
        }
        if s.empty or (last_day - s.index.max()).days > STALE_DAYS:
            row["reasons"].append("No clean readings in the last 14 days.")
            rows.append(row)
            continue
        row["latest_mbgl"] = round(float(s.iloc[-1]), 2)
        row["latest_day"] = s.index.max().date()
        station_rain = rain[station] if rain is not None and station in rain.columns else None
        trend = trend_m_per_year(level[station], station_rain)
        if trend is None:
            row["reasons"].append(f"Only {len(s)} days of clean data; need {MIN_HISTORY_DAYS}.")
            rows.append(row)
            continue
        watch_at = float(np.percentile(s, 90))
        critical_at = float(s.max())
        forecast_30 = float(f30.get(station, np.nan))
        row.update(
            trend_m_per_year=round(trend, 3),
            watch_threshold=round(watch_at, 2),
            critical_threshold=round(critical_at, 2),
            forecast_30d_mbgl=round(forecast_30, 2) if np.isfinite(forecast_30) else None,
        )

        level_name = "safe"
        if trend >= TREND_CRITICAL:
            level_name = "critical"
            row["reasons"].append(f"Water table falling {trend:.2f} m per year (critical at {TREND_CRITICAL}).")
        elif trend >= TREND_WATCH:
            level_name = "watch"
            row["reasons"].append(f"Water table falling {trend:.2f} m per year (watch at {TREND_WATCH}).")
        if np.isfinite(forecast_30) and forecast_30 > critical_at:
            level_name = "critical"
            row["reasons"].append(
                f"30-day forecast ({forecast_30:.1f} m) is deeper than any level on record ({critical_at:.1f} m)."
            )
        elif np.isfinite(forecast_30) and forecast_30 > watch_at and level_name == "safe":
            level_name = "watch"
            row["reasons"].append(
                f"30-day forecast ({forecast_30:.1f} m) is deeper than 90% of past readings ({watch_at:.1f} m)."
            )
        if not row["reasons"]:
            row["reasons"].append("No decline or unusual forecast detected.")
        if faulty:
            row["reasons"].append(f"Sensor check needed: {share:.0%} of last 7 days' readings were flagged.")
        row["risk_level"] = level_name
        rows.append(row)
    return pd.DataFrame(rows)
