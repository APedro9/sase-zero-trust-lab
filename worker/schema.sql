-- Already applied to D1 database sase-lab-events (<your-d1-database-id>).
-- Kept here so you can recreate it: npx wrangler d1 execute sase-lab-events --remote --file=schema.sql

CREATE TABLE IF NOT EXISTS access_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  user_email TEXT,
  jwt_present INTEGER NOT NULL DEFAULT 0,
  jwt_valid INTEGER NOT NULL DEFAULT 0,
  decision TEXT NOT NULL,
  reason TEXT,
  client_ip TEXT,
  country TEXT,
  colo TEXT,
  asn INTEGER,
  method TEXT,
  path TEXT,
  user_agent TEXT,
  ray_id TEXT
);

CREATE TABLE IF NOT EXISTS test_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  test_id TEXT NOT NULL,
  component TEXT NOT NULL,
  description TEXT,
  expected TEXT,
  actual TEXT,
  result TEXT CHECK (result IN ('pass','fail','blocked','skip')),
  tester TEXT,
  notes TEXT
);

CREATE INDEX IF NOT EXISTS idx_access_ts ON access_events(ts);
CREATE INDEX IF NOT EXISTS idx_access_decision ON access_events(decision, ts);
CREATE INDEX IF NOT EXISTS idx_tests_component ON test_runs(component, ts);
