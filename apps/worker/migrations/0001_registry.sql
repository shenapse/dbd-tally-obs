-- Instance registry of events. Event data itself lives in each event's Durable Object.
CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  mode TEXT NOT NULL,
  sandbox INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  -- Rehearsal (sandbox) copies: source event and expiry. Expired sandbox events are purged by the
  -- scheduled handler (wrangler.jsonc `triggers.crons`).
  sandbox_of TEXT,
  expires_at INTEGER
);
CREATE INDEX IF NOT EXISTS events_created_at ON events (created_at);
CREATE INDEX IF NOT EXISTS events_expires_at ON events (expires_at);
