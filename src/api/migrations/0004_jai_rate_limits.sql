CREATE TABLE IF NOT EXISTS request_rate_limits (
  id TEXT PRIMARY KEY NOT NULL,
  window_start INTEGER NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 0
);
