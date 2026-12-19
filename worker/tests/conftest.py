import numpy as np
import pandas as pd
import pytest


def make_station(
    station_id: int, days: int = 800, trend: float = 0.5, seed: int = 0, start: str = "2024-01-01"
) -> pd.DataFrame:
    """6-hourly readings with a yearly cycle, a linear trend and small noise."""
    rng = np.random.default_rng(seed)
    times = pd.date_range(start, periods=days * 4, freq="6h", tz="UTC")
    t_years = np.arange(len(times)) / (4 * 365.25)
    level = (
        12 + trend * t_years + 1.5 * np.cos(2 * np.pi * (times.dayofyear - 160) / 365) + rng.normal(0, 0.04, len(times))
    )
    return pd.DataFrame({"station_id": station_id, "observed_at": times, "level_mbgl": level.round(3)})


@pytest.fixture
def readings() -> pd.DataFrame:
    return pd.concat([make_station(i, trend=0.2 * i, seed=i) for i in range(1, 7)], ignore_index=True)


@pytest.fixture
def stations() -> pd.DataFrame:
    return pd.DataFrame(
        {
            "id": range(1, 7),
            "code": [f"T{i}" for i in range(1, 7)],
            "name": [f"Well {i}" for i in range(1, 7)],
            "district": ["Alpha"] * 3 + ["Beta"] * 3,
            "source": "synthetic",
            "well_depth_m": 60.0,
        }
    )


@pytest.fixture
def rainfall() -> pd.DataFrame:
    days = pd.date_range("2024-01-01", periods=800, freq="D")
    rng = np.random.default_rng(3)
    monsoon = days.month.isin([7, 8, 9])
    mm = np.where(monsoon & (rng.random(len(days)) < 0.5), rng.exponential(12, len(days)), 0.0)
    return pd.concat([pd.DataFrame({"district": d, "day": days.date, "mm": mm}) for d in ("Alpha", "Beta")])
