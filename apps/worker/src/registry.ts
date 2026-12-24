// The D1 registry (schema, event lookups) and small helpers shared by the route files.

import type { Context } from 'hono';
import { EVENT_ID_RE, type ApiError, type Mode } from '@dto/core';
import type { RpcResult } from './eventRoom';

/** Worker clock (ms). Tests may replace `now` to move past an expiry. */
export const clock = { now: (): number => Date.now() };

/**
 * Event ids known to exist (and not deleted) in the registry → their expiry (positive cache, per
 * isolate). Deleted events are never cached: another isolate may restore them. An isolate that
 * still caches an event deleted elsewhere forwards to its room, which answers 410 `deleted` itself.
 */
export const knownEvents = new Map<string, number | null>();

/** Accounts and organizations (migrations/0002_accounts.sql). */
const ACCOUNT_TABLES = [
  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY, provider TEXT NOT NULL, provider_id TEXT NOT NULL, username TEXT NOT NULL,
    display_name TEXT NOT NULL, avatar TEXT, created_at INTEGER NOT NULL, last_login_at INTEGER NOT NULL,
    UNIQUE (provider, provider_id)
  )`,
  'CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL)',
  'CREATE INDEX IF NOT EXISTS sessions_expires_at ON sessions (expires_at)',
  'CREATE TABLE IF NOT EXISTS orgs (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS org_members (org_id TEXT NOT NULL, user_id TEXT NOT NULL, role TEXT NOT NULL, joined_at INTEGER NOT NULL, PRIMARY KEY (org_id, user_id))',
  'CREATE INDEX IF NOT EXISTS org_members_user_id ON org_members (user_id)',
  `CREATE TABLE IF NOT EXISTS org_invites (
    id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, org_id TEXT NOT NULL, role TEXT NOT NULL,
    max_uses INTEGER NOT NULL, uses INTEGER NOT NULL DEFAULT 0, expires_at INTEGER NOT NULL,
    created_by TEXT NOT NULL, created_at INTEGER NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS org_invites_org_id ON org_invites (org_id)',
  'CREATE TABLE IF NOT EXISTS event_roles (event_id TEXT NOT NULL, user_id TEXT NOT NULL, role TEXT NOT NULL, PRIMARY KEY (event_id, user_id))',
];

// Mirrors migrations/*.sql so local dev (wrangler or the Vite plugin, each with its own local D1
// state) works without a manual migration step, and brings an older local table up to date.
// Idempotent; runs once per isolate.
let schemaReady: Promise<unknown> | null = null;
export function ensureSchema(env: Env, force = false): Promise<unknown> {
  if (force) schemaReady = null;
  schemaReady ??= (async () => {
    const db = env.REGISTRY;
    await db.batch([
      db.prepare(
        'CREATE TABLE IF NOT EXISTS events (id TEXT PRIMARY KEY, name TEXT NOT NULL, mode TEXT NOT NULL, sandbox INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL)',
      ),
      db.prepare('CREATE INDEX IF NOT EXISTS events_created_at ON events (created_at)'),
    ]);
    const { results } = await db.prepare('PRAGMA table_info(events)').all<{ name: string }>();
    const have = new Set(results.map((r) => r.name));
    for (const [col, type] of [
      ['sandbox_of', 'TEXT'],
      ['expires_at', 'INTEGER'],
      ['deleted_at', 'INTEGER'],
      ['deleted_by', 'TEXT'],
      ['deleted_with', 'TEXT'],
      ['org_id', 'TEXT'],
    ] as const) {
      if (have.has(col)) continue;
      try {
        await db.prepare(`ALTER TABLE events ADD COLUMN ${col} ${type}`).run();
      } catch (e) {
        // Another isolate may have added it concurrently.
        if (!/duplicate column/i.test(String(e))) throw e;
      }
    }
    await db.batch([
      db.prepare('CREATE INDEX IF NOT EXISTS events_expires_at ON events (expires_at)'),
      db.prepare('CREATE INDEX IF NOT EXISTS events_deleted_at ON events (deleted_at)'),
      db.prepare('CREATE INDEX IF NOT EXISTS events_sandbox_of ON events (sandbox_of)'),
      db.prepare('CREATE INDEX IF NOT EXISTS events_org_id ON events (org_id)'),
      ...ACCOUNT_TABLES.map((sql) => db.prepare(sql)),
    ]);
  })().catch((e) => {
    schemaReady = null;
    throw e;
  });
  return schemaReady;
}

/** null if the event may be served, else the error response to send. */
export async function eventGate(env: Env, id: string): Promise<{ status: 404 | 410; body: ApiError } | null> {
  if (!EVENT_ID_RE.test(id)) return { status: 404, body: { error: 'unknown_event' } };
  let expiresAt = knownEvents.get(id);
  if (expiresAt === undefined) {
    await ensureSchema(env);
    const row = await env.REGISTRY.prepare('SELECT expires_at, deleted_at FROM events WHERE id = ?')
      .bind(id)
      .first<{ expires_at: number | null; deleted_at: number | null }>();
    if (!row) return { status: 404, body: { error: 'unknown_event' } };
    if (row.deleted_at !== null) return { status: 410, body: { error: 'deleted' } };
    expiresAt = row.expires_at ?? null;
    knownEvents.set(id, expiresAt);
  }
  if (expiresAt !== null && expiresAt <= clock.now()) return { status: 410, body: { error: 'expired' } };
  return null;
}

export interface NewRegistryRow {
  id: string;
  name: string;
  mode: Mode;
  sandbox: boolean;
  sandboxOf?: string | null;
  expiresAt?: number | null;
  /** Owning organization (null: a copy of an event that has none). */
  orgId?: string | null;
}

export async function registerEvent(env: Env, r: NewRegistryRow): Promise<void> {
  await env.REGISTRY.prepare(
    'INSERT INTO events (id, name, mode, sandbox, created_at, sandbox_of, expires_at, org_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  )
    .bind(r.id, r.name, r.mode, r.sandbox ? 1 : 0, clock.now(), r.sandboxOf ?? null, r.expiresAt ?? null, r.orgId ?? null)
    .run();
  knownEvents.set(r.id, r.expiresAt ?? null);
}

/** The event and its rehearsal copies (and their copies), with their delete state. */
export async function eventTree(env: Env, rootId: string): Promise<{ id: string; deleted_at: number | null; deleted_with: string | null }[]> {
  const { results } = await env.REGISTRY.prepare(
    `WITH RECURSIVE tree(id) AS (
       SELECT ? UNION SELECT e.id FROM events e JOIN tree t ON e.sandbox_of = t.id
     )
     SELECT events.id, events.deleted_at, events.deleted_with FROM events JOIN tree ON events.id = tree.id`,
  )
    .bind(rootId)
    .all<{ id: string; deleted_at: number | null; deleted_with: string | null }>();
  return results;
}

export const roomFor = (env: Env, eventId: string) => env.EVENT_ROOM.get(env.EVENT_ROOM.idFromName(eventId));

/** Unwrap a DO RPC result, or produce the HTTP error it carries. */
export function unwrap<T>(c: Context, r: RpcResult<T>): { value: T; res?: undefined } | { value?: undefined; res: Response } {
  if (r.ok) return { value: r.value };
  return { res: c.json(r.body, r.status as 400) };
}

/** Read a JSON body of at most `maxBytes`: the parsed value, or the error response to send. */
export async function jsonBody(c: Context, maxBytes: number, allowEmpty = false): Promise<{ value: unknown } | { res: Response }> {
  if (Number(c.req.header('Content-Length') ?? 0) > maxBytes) return { res: c.json({ error: 'payload_too_large' }, 413) };
  const buf = await c.req.arrayBuffer();
  if (buf.byteLength > maxBytes) return { res: c.json({ error: 'payload_too_large' }, 413) };
  const text = new TextDecoder().decode(buf);
  if (allowEmpty && !text.trim()) return { value: {} };
  try {
    return { value: JSON.parse(text) };
  } catch {
    return { res: c.json({ error: 'invalid_json' }, 400) };
  }
}
