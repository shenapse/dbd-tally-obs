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
  expires_at INTEGER,
  -- Soft delete (admin or organizer): the event answers 410 `deleted`, the admin can restore it
  -- for DELETE_GRACE_DAYS, then the scheduled handler wipes it. deleted_by: admin | organizer |
  -- cascade (deleted together with its source event, deleted_with).
  deleted_at INTEGER,
  deleted_by TEXT,
  deleted_with TEXT,
  -- Owning organization (0002_accounts.sql); NULL for events still run through organizer links.
  org_id TEXT
);
CREATE INDEX IF NOT EXISTS events_created_at ON events (created_at);
CREATE INDEX IF NOT EXISTS events_expires_at ON events (expires_at);
CREATE INDEX IF NOT EXISTS events_deleted_at ON events (deleted_at);
CREATE INDEX IF NOT EXISTS events_sandbox_of ON events (sandbox_of);
CREATE INDEX IF NOT EXISTS events_org_id ON events (org_id);
