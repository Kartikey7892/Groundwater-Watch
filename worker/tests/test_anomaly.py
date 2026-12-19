import pandas as pd

from gw_worker.anomaly import _stuck_mask, detect, evaluate

from .conftest import make_station


def inject(df: pd.DataFrame) -> tuple[pd.DataFrame, pd.DataFrame]:
    df = df.copy()
    truth = []
    for i in (300, 900, 1500):
        df.loc[i, "level_mbgl"] += 2.5
        truth.append((i, "spike"))
    df.loc[2000, "level_mbgl"] = 0.0
    truth.append((2000, "dropout"))
    df.loc[2500:2510, "level_mbgl"] = df.loc[2500, "level_mbgl"]
    truth += [(i, "stuck") for i in range(2501, 2511)]
    labels = pd.DataFrame(
        [(df.loc[i, "station_id"], df.loc[i, "observed_at"], k) for i, k in truth],
        columns=["station_id", "observed_at", "kind"],
    )
    return df, labels


def test_stuck_mask_flags_repeats_after_the_first_value():
    assert _stuck_mask([1, 2, 2, 2, 2, 3, 3]).tolist() == [False, False, True, True, True, False, False]
    assert not _stuck_mask([5, 5, 5]).any()


def test_detects_spikes_dropouts_and_stuck_runs():
    df, truth = inject(make_station(1, days=800))
    flags = detect(df, {1: 60.0})
    result = evaluate(flags, truth)
    assert result["recall"] == 1.0
    assert result["precision"] >= 0.9
    kinds = dict(zip(zip(flags.station_id, flags.observed_at, strict=True), flags.kind, strict=True))
    assert kinds[(1, df.loc[2000, "observed_at"])] == "out_of_range"
    assert kinds[(1, df.loc[300, "observed_at"])] == "spike"
    assert kinds[(1, df.loc[2505, "observed_at"])] == "stuck"


def test_clean_series_has_almost_no_false_alarms():
    flags = detect(make_station(2, days=800, seed=4), {2: 60.0})
    assert len(flags) <= 5


def test_depth_beyond_well_bottom_is_out_of_range():
    df = make_station(3, days=30)
    df.loc[10, "level_mbgl"] = 75.0
    flags = detect(df, {3: 60.0})
    assert flags.loc[flags.observed_at == df.loc[10, "observed_at"], "kind"].item() == "out_of_range"


def test_seasonal_change_is_not_flagged():
    df = make_station(4, days=400)
    flags = detect(df, {})
    assert (flags["kind"] == "spike").sum() <= 2


def test_empty_input():
    empty = pd.DataFrame(columns=["station_id", "observed_at", "level_mbgl"])
    assert detect(empty).empty


def test_evaluate_reports_per_kind_recall():
    truth = pd.DataFrame({"station_id": [1, 1], "observed_at": [1, 2], "kind": ["spike", "stuck"]})
    flags = pd.DataFrame({"station_id": [1, 1], "observed_at": [1, 3], "kind": ["spike", "spike"], "score": [9, 9]})
    result = evaluate(flags, truth)
    assert result["precision"] == 0.5 and result["recall"] == 0.5
    assert result["recall_by_kind"] == {"spike": 1.0, "stuck": 0.0}
