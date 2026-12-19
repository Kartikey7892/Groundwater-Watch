"""Sensor fault detection on raw readings.

Two layers:
1. Rules for faults with a clear physical signature:
   - out_of_range: zero/negative readings (sensor drop-outs) or depth beyond the well bottom
   - stuck: the same value repeated for 4+ readings in a row (a frozen logger)
   - spike: a reading far from its neighbours, measured with a robust z-score
2. An Isolation Forest (an unsupervised model that isolates unusual points) over residual
   features, used to catch odd readings the rules miss. It only flags a reading when the
   residual is also clearly large, which keeps false alarms low.
"""

from __future__ import annotations

import numpy as np
import pandas as pd
from sklearn.ensemble import IsolationForest

STUCK_MIN_RUN = 4
SPIKE_Z = 8.0
SPIKE_MIN_M = 0.5
FOREST_Z = 5.0
FOREST_QUANTILE = 0.995
MAD_TO_SD = 1.4826


def _stuck_mask(values: np.ndarray) -> np.ndarray:
    """True for every reading that repeats the previous value inside a run of STUCK_MIN_RUN or more."""
    n = len(values)
    mask = np.zeros(n, dtype=bool)
    start = 0
    for i in range(1, n + 1):
        if i == n or values[i] != values[start]:
            if i - start >= STUCK_MIN_RUN:
                mask[start + 1 : i] = True
            start = i
    return mask


def _features(group: pd.DataFrame, excluded: np.ndarray) -> pd.DataFrame:
    level = group["level_mbgl"].where(~excluded)
    median = level.rolling(9, center=True, min_periods=3).median()
    residual = group["level_mbgl"] - median
    clean_resid = residual.where(~excluded)
    mad = np.nanmedian(np.abs(clean_resid - np.nanmedian(clean_resid)))
    scale = max(MAD_TO_SD * mad, 0.01) if np.isfinite(mad) else 0.05
    diff_prev = group["level_mbgl"].diff().abs()
    diff_next = group["level_mbgl"].diff(-1).abs()
    return pd.DataFrame(
        {
            "z": residual / scale,
            "abs_resid": residual.abs(),
            "diff_prev_z": diff_prev / scale,
            "diff_next_z": diff_next / scale,
            "local_sd_z": level.rolling(8, min_periods=3).std() / scale,
        },
        index=group.index,
    )


def detect(readings: pd.DataFrame, well_depth: dict[int, float | None] | None = None) -> pd.DataFrame:
    """Return one row per flagged reading: station_id, observed_at, kind, score.

    `readings` needs columns station_id, observed_at, level_mbgl.
    """
    well_depth = well_depth or {}
    if readings.empty:
        return pd.DataFrame(columns=["station_id", "observed_at", "kind", "score"])
    df = readings.sort_values(["station_id", "observed_at"]).reset_index(drop=True)
    kind = pd.Series(pd.NA, index=df.index, dtype="object")
    score = pd.Series(np.nan, index=df.index)
    feature_frames = []

    for station_id, group in df.groupby("station_id", sort=False):
        values = group["level_mbgl"].to_numpy()
        bottom = well_depth.get(int(station_id))
        out_of_range = (values <= 0.05) | ((values > bottom) if bottom else False)
        stuck = _stuck_mask(values) & ~out_of_range
        kind.loc[group.index[out_of_range]] = "out_of_range"
        kind.loc[group.index[stuck]] = "stuck"

        feats = _features(group, out_of_range | stuck)
        spike = (feats["z"].abs() > SPIKE_Z) & (feats["abs_resid"] > SPIKE_MIN_M) & kind.loc[group.index].isna()
        kind.loc[spike[spike].index] = "spike"
        score.loc[group.index] = feats["z"].abs()
        feature_frames.append(feats.assign(_flagged=kind.loc[group.index].notna()))

    feats = pd.concat(feature_frames).sort_index()
    usable = feats.drop(columns="_flagged").replace([np.inf, -np.inf], np.nan).dropna()
    if len(usable) > 200:
        train = usable[~feats.loc[usable.index, "_flagged"]]
        forest = IsolationForest(n_estimators=150, max_samples=min(4096, len(train)), random_state=7)
        forest.fit(train)
        outlier = -forest.score_samples(usable)
        cut = np.quantile(outlier, FOREST_QUANTILE)
        hits = usable.index[(outlier >= cut) & (usable["z"].abs() > FOREST_Z) & (usable["abs_resid"] > SPIKE_MIN_M)]
        hits = [i for i in hits if pd.isna(kind.iat[i])]
        kind.loc[hits] = "pattern"

    flagged = kind.notna()
    out = df.loc[flagged, ["station_id", "observed_at"]].copy()
    out["kind"] = kind[flagged].astype(str)
    out["score"] = score[flagged].round(2)
    return out.reset_index(drop=True)


def evaluate(flags: pd.DataFrame, truth: pd.DataFrame) -> dict:
    """Precision/recall of flags against known injected faults (synthetic data only)."""
    if truth.empty:
        return {}
    key = ["station_id", "observed_at"]
    flagged = set(map(tuple, flags[key].itertuples(index=False)))
    actual = set(map(tuple, truth[key].itertuples(index=False)))
    tp = len(flagged & actual)
    by_kind = {}
    for fault_kind, part in truth.groupby("kind"):
        keys = set(map(tuple, part[key].itertuples(index=False)))
        by_kind[fault_kind] = round(len(keys & flagged) / len(keys), 3)
    return {
        "flagged": len(flagged),
        "injected_faults": len(actual),
        "precision": round(tp / len(flagged), 3) if flagged else 0.0,
        "recall": round(tp / len(actual), 3) if actual else 0.0,
        "recall_by_kind": by_kind,
    }
