# Groundwater Watch

Real-time groundwater monitoring with forecasting, sensor-fault detection and alerts.
Built around the Smart India Hackathon 2025 problem statement **SIH25068, "Real time Groundwater
resource evaluation using DWLR data"** (Ministry of Jal Shakti).

DWLRs (digital water level recorders) are sensors in wells that record the depth to water every few
hours. Groundwater Watch ingests those readings, removes faulty ones, forecasts the water level
7, 14 and 30 days ahead, rates each well as **safe / watch / critical**, and raises alerts when a
well gets worse or its sensor fails.

![Station page](docs/station.png)

> **About the data.** Real DWLR data from India WRIS (the national water data portal) has to be
> downloaded by hand, so the project ships with a **synthetic data generator** for 40 wells in 8 western Uttar Pradesh districts. It
> imitates real behaviour (long-term decline, pre-monsoon pumping, monsoon recharge, sensor noise
> and faults) but it is not real measurement data, and the app shows a banner saying so. Real
> station downloads can be imported from CSV (see [Using real data](#using-real-data)). All accuracy
> figures below were measured on the synthetic data.

## What it does

| Part | What happens |
| --- | --- |
| **Ingest (Node.js)** | Every hour, fetches readings that arrived since the last run and writes them idempotently (re-running never creates duplicates). Each run is logged in `ingest_runs`. |
| **Fault detection (Python)** | Rules catch drop-outs (0 m readings), stuck loggers (the same value 4+ times) and spikes (robust z-score against a rolling median). An **Isolation Forest** then catches unusual readings the rules miss. Flagged readings are excluded from the clean series. |
| **Cleaning (Python)** | Daily median per well. Gaps of up to 7 days are filled; longer gaps stay empty, so the model never trains on invented data. |
| **Forecasting (Python)** | One gradient-boosting model per horizon (7/14/30 days), shared by all wells, predicts the *change* in depth from past levels, season and past rainfall. Each run is **backtested** against two baselines, and 80% prediction ranges come from **season-aware split conformal prediction**. |
| **Trend (Python)** | Long-term decline in m/year from a regression that also models the yearly cycle and recent rainfall, so a dry monsoon is not mistaken for long-term decline. |
| **Risk (Python)** | Safe / watch / critical from the trend and the 30-day forecast, with a plain-English reason for every rating. |
| **Summaries (Python)** | A short plain-English note per district. If `GEMINI_API_KEY` is set, Gemini rewrites it, and the rewrite is discarded if it contains any number that was not in the original. |
| **Alerts (Node.js)** | Compares each model run with the previous one. An alert fires once when a well's risk goes up or its sensor becomes faulty, and can be posted to a Slack/Discord webhook. |
| **Dashboard (React)** | Map, per-well charts with flagged readings and the forecast range, district summaries, alerts, and a model report. |

## Measured results (synthetic data, 40 wells, 171,561 readings, Jan 2024 to Dec 2026)

**Forecast accuracy**: backtest on the last 180 days, mean absolute error in metres (lower is better).

| Horizon | Model | Persistence (no change) | Same change as last year | Better than persistence | Better than last year | 80% range coverage |
| --- | --- | --- | --- | --- | --- | --- |
| 7 days | **0.138** | 0.192 | 0.183 | 27.9% | 24.5% | 80.4% |
| 14 days | **0.207** | 0.364 | 0.276 | 43.2% | 25.1% | 81.1% |
| 30 days | **0.372** | 0.755 | 0.458 | 50.8% | 18.8% | 78.2% |

The coverage column checks the prediction ranges out of sample. Widths are calibrated on half of the
wells and tested on the other half over the same dates. A first version calibrated on monsoon months
and tested on dry months, and gave 98 to 100% coverage, because monsoon errors are 4 to 5 times larger.
That is why the widths are now set separately for the monsoon and the dry season.

**Sensor fault detection**: measured against the 3,849 faults planted in the synthetic data.

| | Rules only | Rules + Isolation Forest |
| --- | --- | --- |
| Recall (faults caught) | 98.7% | 99.0% |
| Recall on spikes | 91.8% | 93.7% |
| Precision (flags that were real faults) | 100% | 100% |

Stuck loggers and drop-outs are easy to catch (99.8% and 100%). Small spikes are the hard case, and
that is where the Isolation Forest helps.

**Trend estimation**: compared with the true trend built into each synthetic well
(`python -m gw_worker.evaluate_trend`).

| Method | Mean absolute error | Correlation with truth |
| --- | --- | --- |
| This year's average minus last year's | 0.282 m/yr | 0.46 |
| Regression with yearly cycle | 0.223 m/yr | 0.78 |
| **Regression with yearly cycle + rainfall (used)** | **0.088 m/yr** | **0.97** |

A full model run (fault detection, cleaning, backtest, forecast, risk) takes about 10 seconds for
the 40 wells on a 2-core machine.

## Architecture

```mermaid
flowchart LR
    SRC[DWLR source<br/>synthetic or CSV] --> ING[Node.js ingest<br/>hourly, idempotent]
    ING --> DB[(PostgreSQL)]
    DB --> WK[Python worker<br/>faults, cleaning, forecast, risk]
    WK --> DB
    DB --> AL[Node.js alert job<br/>compare runs, webhook]
    AL --> DB
    DB --> API[Express REST API]
    API --> UI[React dashboard<br/>map, charts, alerts]
```

The Node.js service and the Python worker never call each other. They coordinate through PostgreSQL
tables: the worker picks up any successful `ingest_runs` row it has not modelled yet, and the alert
job picks up any finished `model_runs` row it has not processed yet. Either side can restart at
any time without losing work.

## Tech stack

- **API and ingest:** Node.js 22, TypeScript, Express 5, node-postgres, Zod (input validation), node-cron
- **Data and ML worker:** Python 3.12, pandas, NumPy, scikit-learn (HistGradientBoosting, IsolationForest), psycopg 3
- **Database:** PostgreSQL 16
- **Dashboard:** React 19, TypeScript, Vite, Leaflet, Chart.js, React Router
- **Quality:** Vitest + Supertest against a real Postgres, Pytest, Ruff, GitHub Actions CI, Docker Compose

## Run it

### With Docker

```bash
cp .env.example .env
docker compose up --build
# open http://localhost:8080 (the first model run appears about a minute after start-up)
```

### Locally

Needs Node 22, Python 3.12 and PostgreSQL 16.

```bash
createdb groundwater

# API: create tables, load synthetic data up to now, start the server and hourly scheduler
cd api && npm install
export DATABASE_URL=postgresql://localhost:5432/groundwater
npm run seed
npm run dev                                   # http://localhost:8080

# Worker (second terminal)
cd worker && pip install -r requirements-dev.txt
export DATABASE_URL=postgresql://localhost:5432/groundwater
python -m gw_worker run-once                  # or: python -m gw_worker loop

# Dashboard (third terminal)
cd web && npm install && npm run dev          # http://localhost:5173
```

Alerts are created by the API's scheduler every minute, or on demand with `npm run alerts`.

## Using real data

1. Download station-level groundwater data for a district as CSV from the India WRIS groundwater
   section (https://indiawris.gov.in/wris/#/groundWater). Menu names on the site may change.
2. Import it:
   ```bash
   cd api && npm run import -- path/to/file.csv --state "Uttar Pradesh" --district Ghaziabad
   ```
3. Run the worker. Stations from the CSV get forecasts, trends and risk levels like the synthetic ones.

The importer matches column names against common variants (for example `Station Code`, `Data Date`
or `Water Level (mbgl)`). It reads Indian date formats as IST, flips depths stored as negative numbers,
and reports every rejected row with a reason. Different exports use different headers, so if a
column is not recognised the error lists the file's headers. Add the name to `ALIASES` in
`api/src/sources/csv.ts`. Set `INGEST_SOURCE=none` to stop generating synthetic data.

Real data will not reproduce the accuracy numbers above. Manual readings are taken only a few times a
year, not every 6 hours, and real rainfall would need importing too. Without rainfall the model and
the trend estimate fall back to season-only features.

## API

| Method | Endpoint | Purpose |
| --- | --- | --- |
| GET | `/api/overview` | Counts, last ingest and model run (with metrics), risk counts, open alerts |
| GET | `/api/stations?district=&risk=&q=` | Wells with latest risk, most at risk first |
| GET | `/api/stations/:id` | One well: risk with reasons, forecasts, district summary |
| GET | `/api/stations/:id/readings?days=` | Daily clean series plus flagged readings |
| GET | `/api/districts` | Per-district risk counts, averages and summary |
| GET | `/api/rainfall?district=&days=` | Daily rainfall |
| GET | `/api/alerts?status=open\|all` | Alerts, newest first |
| POST | `/api/alerts/:id/ack` | Acknowledge an alert |
| GET | `/api/runs` | Recent ingest and model runs |
| POST | `/api/admin/ingest`, `/api/admin/alerts` | Trigger jobs manually (needs `Authorization: Bearer $ADMIN_TOKEN`) |

## Tests

```bash
cd api && npm test       # 28 tests: generator, CSV parsing, alert logic, ingest and REST API on real Postgres
cd worker && pytest      # 26 tests: fault detection, gap filling, no look-ahead, backtest, risk, DB end-to-end
cd web && npm test       # 5 tests: pages and formatting
```

The API tests and the worker's database test need PostgreSQL (`TEST_DATABASE_URL`). CI starts one
automatically.

## Free hosting

- Database on Supabase, and the API with the dashboard on Render, built from `Dockerfile.api`.
- Free web services sleep when idle, so an in-process scheduler would not run reliably. Instead,
  `.github/workflows/pipeline.yml` runs ingest, worker and alerts every hour from GitHub Actions once
  you add a `DATABASE_URL` repository secret.

## Risk levels and limitations

- **Risk thresholds are illustrative**, not official. *Critical* means falling 1.0 m/year or faster,
  or a 30-day forecast deeper than any level on record. *Watch* means falling 0.5 m/year or faster,
  or a forecast deeper than the well's 90th percentile. These are not the CGWB categories, which are
  based on how much of the yearly recharge is pumped out. Change them in `worker/gw_worker/risk.py`.
- Forecasts use only past rainfall. They cannot know whether next month's monsoon will be strong,
  so monsoon forecasts are much less certain (the prediction range is 4 to 5 times wider).
- The fault detector is measured on planted faults. Real faults such as slow sensor drift are not
  in the synthetic data and are harder to detect.
- Map tiles come from OpenStreetMap. The map screenshot below was taken offline, so it shows the
  wells without the base map.

| Map | Districts | Model report |
| --- | --- | --- |
| ![Map](docs/map.png) | ![Districts](docs/districts.png) | ![Model report](docs/model-report.png) |

## Project structure

```
api/         Node.js + TypeScript: REST API, ingest, CSV import, alert job, scheduler, SQL migrations
worker/      Python: fault detection, cleaning, forecasting, trend, risk, district summaries
web/         React + TypeScript dashboard
docs/        Screenshots
```

## License

MIT
