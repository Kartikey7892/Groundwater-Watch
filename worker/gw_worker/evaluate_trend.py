"""Check the trend estimator against the known trends of the synthetic stations.

cd api && npm run -s truth > ../truth.json
cd ../worker && python -m gw_worker.evaluate_trend ../truth.json
"""

from __future__ import annotations

import json
import os
import sys

import numpy as np
import pandas as pd

from . import anomaly, cleaning, db, risk


def main(path: str) -> None:
    truth = json.load(open(path))
    with db.connect(os.getenv("DATABASE_URL", "postgresql://gw:gw@localhost:5432/groundwater")) as conn:
        data = db.load(conn)
    stations = data["stations"]
    flags = anomaly.detect(data["readings"], dict(zip(stations["id"], stations["well_depth_m"], strict=True)))
    level = cleaning.daily_series(data["readings"], flags)
    rain = cleaning.daily_rainfall(data["rainfall"], stations, level.index)
    codes = stations.set_index("id")["code"]
    rows = []
    for sid in level.columns:
        if codes[sid] not in truth:
            continue
        year = level[sid].dropna()
        naive = year[-365:].mean() - year[-730:-365].mean() if len(year) >= 730 else np.nan
        rows.append(
            {
                "true": truth[codes[sid]],
                "rainfall_adjusted": risk.trend_m_per_year(level[sid], rain[sid]),
                "season_only": risk.trend_m_per_year(level[sid], None),
                "year_on_year": naive,
            }
        )
    table = pd.DataFrame(rows)
    for method in ("rainfall_adjusted", "season_only", "year_on_year"):
        err = (table[method] - table["true"]).abs()
        print(
            f"{method:18s} mean abs error {err.mean():.3f} m/yr   correlation {table[method].corr(table['true']):.3f}"
        )


if __name__ == "__main__":
    main(sys.argv[1])
