CREATE TABLE IF NOT EXISTS scans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ssid TEXT,
  bssid TEXT,
  signal_dbm REAL,
  signal_pct INTEGER,
  strength_raw REAL,
  channel TEXT,
  frequency INTEGER,
  lat REAL,
  lon REAL,
  accuracy REAL,
  device_id TEXT,
  source TEXT,
  ingest_source TEXT NOT NULL DEFAULT 'app',
  client_timestamp TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  download_speed_mbps REAL,
  widget_site_id INTEGER,
  effective_type TEXT,
  conn_type TEXT,
  downlink_estimate_mbps REAL,
  rtt_ms REAL,
  carrier_identity TEXT,
  carrier_numeric TEXT,
  carrier_name TEXT
);

CREATE INDEX IF NOT EXISTS scans_ssid_idx ON scans (ssid);
CREATE INDEX IF NOT EXISTS scans_created_at_idx ON scans (created_at DESC);
CREATE INDEX IF NOT EXISTS scans_ingest_source_idx ON scans (ingest_source);
CREATE INDEX IF NOT EXISTS scans_carrier_identity_idx ON scans (carrier_identity);

CREATE TABLE IF NOT EXISTS device_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id TEXT NOT NULL UNIQUE,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS device_tokens_device_id_idx ON device_tokens (device_id);
