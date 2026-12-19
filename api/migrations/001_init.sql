-- Stations: one row per groundwater monitoring well (DWLR = digital water level recorder).
CREATE TABLE IF NOT EXISTS stations (
    id            SERIAL PRIMARY KEY,
    code          TEXT NOT NULL UNIQUE,
    name          TEXT NOT NULL,
    state         TEXT NOT NULL,
    district      TEXT NOT NULL,
    latitude      DOUBLE PRECISION NOT NULL CHECK (latitude BETWEEN -90 AND 90),
    longitude     DOUBLE PRECISION NOT NULL CHECK (longitude BETWEEN -180 AND 180),
    well_depth_m  DOUBLE PRECISION,
    source        TEXT NOT NULL,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_stations_district ON stations (district);

-- Raw sensor readings. level_mbgl = depth to water in metres below ground level (bigger = drier).
CREATE TABLE IF NOT EXISTS readings (
    station_id   INTEGER NOT NULL REFERENCES stations(id) ON DELETE CASCADE,
    observed_at  TIMESTAMPTZ NOT NULL,
    level_mbgl   DOUBLE PRECISION NOT NULL,
    ingested_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (station_id, observed_at)
);

CREATE TABLE IF NOT EXISTS rainfall_daily (
    district  TEXT NOT NULL,
    day       DATE NOT NULL,
    mm        DOUBLE PRECISION NOT NULL CHECK (mm >= 0),
    PRIMARY KEY (district, day)
);

-- Ground truth for injected sensor faults (synthetic data only), used to measure the detector.
CREATE TABLE IF NOT EXISTS synthetic_faults (
    station_id   INTEGER NOT NULL REFERENCES stations(id) ON DELETE CASCADE,
    observed_at  TIMESTAMPTZ NOT NULL,
    kind         TEXT NOT NULL CHECK (kind IN ('spike', 'stuck', 'dropout')),
    PRIMARY KEY (station_id, observed_at)
);

CREATE TABLE IF NOT EXISTS ingest_runs (
    id             SERIAL PRIMARY KEY,
    source         TEXT NOT NULL,
    status         TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'success', 'failed')),
    started_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    finished_at    TIMESTAMPTZ,
    rows_inserted  INTEGER NOT NULL DEFAULT 0,
    rows_skipped   INTEGER NOT NULL DEFAULT 0,
    error          TEXT
);

-- Written by the Python worker.
CREATE TABLE IF NOT EXISTS model_runs (
    id                SERIAL PRIMARY KEY,
    ingest_run_id     INTEGER REFERENCES ingest_runs(id),
    status            TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'success', 'failed')),
    started_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    finished_at       TIMESTAMPTZ,
    metrics           JSONB NOT NULL DEFAULT '{}'::jsonb,
    alerts_processed  BOOLEAN NOT NULL DEFAULT false,
    error             TEXT
);

CREATE TABLE IF NOT EXISTS anomalies (
    run_id       INTEGER NOT NULL REFERENCES model_runs(id) ON DELETE CASCADE,
    station_id   INTEGER NOT NULL REFERENCES stations(id) ON DELETE CASCADE,
    observed_at  TIMESTAMPTZ NOT NULL,
    kind         TEXT NOT NULL,
    score        DOUBLE PRECISION,
    PRIMARY KEY (run_id, station_id, observed_at)
);

CREATE TABLE IF NOT EXISTS forecasts (
    run_id         INTEGER NOT NULL REFERENCES model_runs(id) ON DELETE CASCADE,
    station_id     INTEGER NOT NULL REFERENCES stations(id) ON DELETE CASCADE,
    horizon_days   INTEGER NOT NULL,
    target_date    DATE NOT NULL,
    predicted_mbgl DOUBLE PRECISION NOT NULL,
    lower_mbgl     DOUBLE PRECISION NOT NULL,
    upper_mbgl     DOUBLE PRECISION NOT NULL,
    PRIMARY KEY (run_id, station_id, horizon_days)
);

CREATE TABLE IF NOT EXISTS station_risk (
    run_id             INTEGER NOT NULL REFERENCES model_runs(id) ON DELETE CASCADE,
    station_id         INTEGER NOT NULL REFERENCES stations(id) ON DELETE CASCADE,
    risk_level         TEXT NOT NULL CHECK (risk_level IN ('safe', 'watch', 'critical', 'unknown')),
    latest_mbgl        DOUBLE PRECISION,
    latest_day         DATE,
    trend_m_per_year   DOUBLE PRECISION,
    forecast_30d_mbgl  DOUBLE PRECISION,
    watch_threshold    DOUBLE PRECISION,
    critical_threshold DOUBLE PRECISION,
    faulty_sensor      BOOLEAN NOT NULL DEFAULT false,
    anomaly_share_7d   DOUBLE PRECISION NOT NULL DEFAULT 0,
    reasons            JSONB NOT NULL DEFAULT '[]'::jsonb,
    PRIMARY KEY (run_id, station_id)
);

CREATE TABLE IF NOT EXISTS district_summaries (
    run_id        INTEGER NOT NULL REFERENCES model_runs(id) ON DELETE CASCADE,
    district      TEXT NOT NULL,
    summary       TEXT NOT NULL,
    generated_by  TEXT NOT NULL,
    PRIMARY KEY (run_id, district)
);

-- Written by the Node alert job.
CREATE TABLE IF NOT EXISTS alerts (
    id               SERIAL PRIMARY KEY,
    station_id       INTEGER NOT NULL REFERENCES stations(id) ON DELETE CASCADE,
    run_id           INTEGER NOT NULL REFERENCES model_runs(id) ON DELETE CASCADE,
    kind             TEXT NOT NULL CHECK (kind IN ('risk_escalated', 'sensor_fault')),
    severity         TEXT NOT NULL CHECK (severity IN ('watch', 'critical', 'warning')),
    message          TEXT NOT NULL,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    acknowledged_at  TIMESTAMPTZ,
    UNIQUE (station_id, run_id, kind)
);
CREATE INDEX IF NOT EXISTS idx_alerts_open ON alerts (created_at DESC) WHERE acknowledged_at IS NULL;
