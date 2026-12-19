"""One full model run: detect faults, clean, backtest, forecast, assess risk, summarise."""

from __future__ import annotations

import time

import pandas as pd

from . import anomaly, cleaning, forecast, risk, summary


def run(data: dict[str, pd.DataFrame]) -> dict:
    timings: dict[str, float] = {}
    clock = time.perf_counter()

    def lap(name: str) -> None:
        nonlocal clock
        now = time.perf_counter()
        timings[name] = round(now - clock, 2)
        clock = now

    stations, readings = data["stations"], data["readings"]
    if readings.empty:
        raise ValueError("No readings in the database yet. Run the ingest first.")
    well_depth = dict(zip(stations["id"].astype(int), stations["well_depth_m"], strict=True))
    flags = anomaly.detect(readings, well_depth)
    lap("anomaly_detection_s")

    synthetic_ids = set(stations.loc[stations["source"] == "synthetic", "id"])
    truth = data["faults"]
    detection = anomaly.evaluate(flags[flags["station_id"].isin(synthetic_ids)], truth) if not truth.empty else {}
    rules_only = flags[(flags["kind"] != "pattern") & flags["station_id"].isin(synthetic_ids)]
    if detection:
        detection["recall_rules_only"] = anomaly.evaluate(rules_only, truth)["recall"]

    level = cleaning.daily_series(readings, flags)
    rain = cleaning.daily_rainfall(data["rainfall"], stations, level.index)
    lap("cleaning_s")

    features = forecast.build_features(level, rain)
    backtest = forecast.backtest(features, level)
    lap("backtest_s")
    forecasts = forecast.forecast(features, level, backtest)
    lap("forecast_s")

    assessed = risk.assess(level, forecasts, flags, readings, rain)
    summaries = summary.district_summaries(assessed, stations)
    lap("risk_and_summary_s")

    metrics = {
        "stations": int(len(stations)),
        "readings": int(len(readings)),
        "clean_days": int(level.notna().sum().sum()),
        "data_start": str(level.index.min().date()),
        "data_end": str(level.index.max().date()),
        "synthetic_data": bool(synthetic_ids),
        "flags_by_kind": {k: int(v) for k, v in flags["kind"].value_counts().items()},
        "fault_detection": detection,
        "forecast_backtest": backtest,
        "risk_counts": {k: int(v) for k, v in assessed["risk_level"].value_counts().items()},
        "faulty_sensors": int(assessed["faulty_sensor"].sum()),
        "used_rainfall": bool(rain.notna().any().any()),
        "timings": timings,
    }
    return {"flags": flags, "forecasts": forecasts, "risk": assessed, "summaries": summaries, "metrics": metrics}
