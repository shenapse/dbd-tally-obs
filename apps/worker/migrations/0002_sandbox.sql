-- Rehearsal (sandbox) copies: source event and expiry. Expired sandbox events are purged by the
-- scheduled handler (wrangler.jsonc `triggers.crons`).
ALTER TABLE events ADD COLUMN sandbox_of TEXT;
ALTER TABLE events ADD COLUMN expires_at INTEGER;
CREATE INDEX IF NOT EXISTS events_expires_at ON events (expires_at);
