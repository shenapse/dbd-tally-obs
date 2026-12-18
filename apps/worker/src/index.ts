import { Hono, type Context } from 'hono';
import {
  ADMIN_ACTIVITY_DEFAULT,
  ADMIN_ACTIVITY_MAX,
  AdminBulkRequestSchema,
  DELETE_GRACE_MS,
  DeleteEventRequestSchema,
  EVENT_ID_RE,
  I18nTextSchema,
  REHEARSAL_DEFAULT_TTL_HOURS,
  RehearsalRequestSchema,
  configSeedEvents,
  randomHex,
  type ApiError,
  type AdminActivityResponse,
  type AdminBulkAction,
  type AdminBulkResponse,
  type CreateEventResponse,
  type CreateLinkResponse,
  type DeleteEventResponse,
  type DeletedBy,
  type I18nText,
  type Mode,
  type RegistryEntry,
  type RehearsalResponse,
  type TournamentState,
} from '@dto/core';
import { z } from 'zod';
import { isAdmin, linkToken } from './auth';
import type { RpcResult } from './eventRoom';
import { openApiDocument } from './openapi';
import { Blocklist, allow, clientIp, type Limiter } from './rateLimit';

export { EventRoom } from './eventRoom';

/** Worker clock (ms). Tests may replace `now` to move past an expiry. */
export const clock = { now: (): number => Date.now() };

const HOUR_MS = 3_600_000;
/** Max body of POST /api/admin/import. */
export const IMPORT_MAX_BYTES = 50 * 1024 * 1024;
const REHEARSAL_MAX_BODY = 64 * 1024;
const CREATE_EVENT_MAX_BODY = 16 * 1024;
/** Seconds a client should wait after a 429 from a per-minute limiter. */
const RATE_LIMIT_RETRY_S = 60;
/** Expired sandbox and deleted events purged per scheduled run. */
const PURGE_BATCH = 50;
const DELETE_MAX_BODY = 4 * 1024;
const BULK_MAX_BODY = 32 * 1024;

const CreateEventSchema = z.object({
  name: I18nTextSchema,
  mode: z.enum(['1v4', '1v1']),
});

/**
 * Event ids known to exist (and not deleted) in the registry → their expiry (positive cache, per
 * isolate). Deleted events are never cached: another isolate may restore them. An isolate that
 * still caches an event deleted elsewhere forwards to its room, which answers 410 `deleted` itself.
 */
const knownEvents = new Map<string, number | null>();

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
    ]);
  })().catch((e) => {
    schemaReady = null;
    throw e;
  });
  return schemaReady;
}

/** null if the event may be served, else the error response to send. */
async function eventGate(env: Env, id: string): Promise<{ status: 404 | 410; body: ApiError } | null> {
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

interface NewRegistryRow {
  id: string;
  name: string;
  mode: Mode;
  sandbox: boolean;
  sandboxOf?: string | null;
  expiresAt?: number | null;
}

async function registerEvent(env: Env, r: NewRegistryRow): Promise<void> {
  await env.REGISTRY.prepare(
    'INSERT INTO events (id, name, mode, sandbox, created_at, sandbox_of, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  )
    .bind(r.id, r.name, r.mode, r.sandbox ? 1 : 0, clock.now(), r.sandboxOf ?? null, r.expiresAt ?? null)
    .run();
  knownEvents.set(r.id, r.expiresAt ?? null);
}

const roomFor = (env: Env, eventId: string) => env.EVENT_ROOM.get(env.EVENT_ROOM.idFromName(eventId));

/** Unwrap a DO RPC result, or produce the HTTP error it carries. */
function unwrap<T>(c: Context, r: RpcResult<T>): { value: T; res?: undefined } | { value?: undefined; res: Response } {
  if (r.ok) return { value: r.value };
  return { res: c.json(r.body, r.status as 400) };
}

const REHEARSAL_PREFIX = { en: '[Rehearsal] ', ja: '[リハーサル] ' } as const;
const NAME_MAX = 120;

function prefixed(prefix: string, text: string): string {
  return (text.startsWith(prefix) ? text : prefix + text).slice(0, NAME_MAX);
}

/** "[Rehearsal] <source name>", keeping per-language variants. */
export function rehearsalName(src: I18nText): I18nText {
  const out: I18nText = { primary: prefixed(REHEARSAL_PREFIX.en, src.primary) };
  if (src.en !== undefined) out.en = prefixed(REHEARSAL_PREFIX.en, src.en);
  if (src.ja !== undefined) out.ja = prefixed(REHEARSAL_PREFIX.ja, src.ja);
  return out;
}

/**
 * Per-IP limiters (Workers Rate Limiting API). Tests may substitute fakes here; otherwise the
 * `ratelimits` bindings from wrangler.jsonc are used, and a missing binding means no limit.
 */
export const rateLimiters: { admin?: Limiter; authFail?: Limiter } = {};
/** IPs that exceeded the failed-auth limit recently (per isolate): refused before any work. */
export const authFailBlocklist = new Blocklist();

const rateLimited = (c: Context, retryAfterS = RATE_LIMIT_RETRY_S) => {
  c.header('Retry-After', String(retryAfterS));
  return c.json({ error: 'rate_limited' } satisfies ApiError, 429);
};

/** Read a JSON body of at most `maxBytes`: the parsed value, or the error response to send. */
async function jsonBody(c: Context, maxBytes: number, allowEmpty = false): Promise<{ value: unknown } | { res: Response }> {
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

const app = new Hono<{ Bindings: Env }>();

app.onError((err, c) => {
  console.error('worker error', err);
  return c.json({ error: 'internal_error' }, 500);
});

// Security headers on every API response (WebSocket upgrades excepted). Authenticated responses
// must never be cached; endpoints that set their own Cache-Control (openapi.json) keep it.
app.use('/api/*', async (c, next) => {
  await next();
  if (c.res.status === 101) return;
  const res = new Response(c.res.body, c.res);
  res.headers.set('X-Content-Type-Options', 'nosniff');
  res.headers.set('Referrer-Policy', 'no-referrer');
  if (!res.headers.has('Cache-Control')) res.headers.set('Cache-Control', 'no-store');
  c.res = res;
});

// ---- Admin (instance registry) ----

app.use('/api/admin/*', async (c, next) => {
  // Counted before the key check, so guessing the key is limited too.
  if (!(await allow(rateLimiters.admin ?? c.env.ADMIN_RATE_LIMITER, clientIp(c.req.raw)))) return rateLimited(c);
  if (!(await isAdmin(c.req.raw, c.env.ADMIN_KEY))) return c.json({ error: 'unauthorized' }, 401);
  await ensureSchema(c.env);
  await next();
});

app.post('/api/admin/events', async (c) => {
  const parsed = await jsonBody(c, CREATE_EVENT_MAX_BODY);
  if ('res' in parsed) return parsed.res;
  const body = parsed.value;
  const p = CreateEventSchema.safeParse(body);
  if (!p.success) return c.json({ error: 'invalid_request', message: p.error.issues[0]?.message }, 400);
  const { name, mode } = p.data;
  const eventId = randomHex(16);
  const organizer = await roomFor(c.env, eventId).init({ eventId, name, mode });
  await registerEvent(c.env, { id: eventId, name: name.primary, mode, sandbox: false });
  return c.json({ eventId, organizer } satisfies CreateEventResponse, 201);
});

app.get('/api/admin/events', async (c) => {
  const { results } = await c.env.REGISTRY.prepare(
    'SELECT id, name, mode, sandbox, created_at, sandbox_of, expires_at, deleted_at, deleted_by, deleted_with FROM events ORDER BY created_at DESC, id',
  ).all<{
    id: string;
    name: string;
    mode: RegistryEntry['mode'];
    sandbox: number;
    created_at: number;
    sandbox_of: string | null;
    expires_at: number | null;
    deleted_at: number | null;
    deleted_by: DeletedBy | null;
    deleted_with: string | null;
  }>();
  const events: RegistryEntry[] = results.map((r) => ({
    id: r.id,
    name: r.name,
    mode: r.mode,
    sandbox: !!r.sandbox,
    createdAt: r.created_at,
    sandboxOf: r.sandbox_of ?? null,
    expiresAt: r.expires_at ?? null,
    deletedAt: r.deleted_at ?? null,
    deletedBy: r.deleted_by ?? null,
    deletedWith: r.deleted_with ?? null,
    purgeAt: r.deleted_at !== null ? r.deleted_at + DELETE_GRACE_MS : null,
  }));
  return c.json({ events });
});

/** 404 response unless `id` is a registered event; else its deleted_at. */
async function registryRow(c: Context<{ Bindings: Env }>, id: string): Promise<{ deletedAt: number | null } | Response> {
  if (!EVENT_ID_RE.test(id)) return c.json({ error: 'unknown_event' } satisfies ApiError, 404);
  const row = await c.env.REGISTRY.prepare('SELECT deleted_at FROM events WHERE id = ?')
    .bind(id)
    .first<{ deleted_at: number | null }>();
  if (!row) return c.json({ error: 'unknown_event' } satisfies ApiError, 404);
  return { deletedAt: row.deleted_at ?? null };
}

app.delete('/api/admin/events/:eventId', async (c) => {
  const id = c.req.param('eventId');
  const row = await registryRow(c, id);
  if (row instanceof Response) return row;
  return c.json(await deleteEventTree(c.env, id, 'admin', clock.now()));
});

app.post('/api/admin/events/:eventId/restore', async (c) => {
  const id = c.req.param('eventId');
  const row = await registryRow(c, id);
  if (row instanceof Response) return row;
  if (row.deletedAt === null) return c.json({ error: 'not_deleted' } satisfies ApiError, 409);
  return c.json({ restored: await restoreEventTree(c.env, id) });
});

app.post('/api/admin/events/:eventId/purge', async (c) => {
  const id = c.req.param('eventId');
  const row = await registryRow(c, id);
  if (row instanceof Response) return row;
  // Two steps on purpose: only a deleted event can be wiped.
  if (row.deletedAt === null) return c.json({ error: 'not_deleted' } satisfies ApiError, 409);
  const purged = await purgeDeleted(c.env, id);
  if (!purged.includes(id)) return c.json({ error: 'internal_error' } satisfies ApiError, 500);
  return c.json({ purged });
});

// A new extra organizer link for the event. Tokens are stored hashed, so an existing link cannot be
// shown again; this adds one the organizer sees (and can revoke) in their Links tab.
app.post('/api/admin/events/:eventId/organizer-link', async (c) => {
  const id = c.req.param('eventId');
  const row = await registryRow(c, id);
  if (row instanceof Response) return row;
  if (row.deletedAt !== null) return c.json({ error: 'deleted' } satisfies ApiError, 410);
  const r = unwrap(c, await roomFor(c.env, id).adminOrganizerLink());
  if (r.res) return r.res;
  return c.json(r.value as CreateLinkResponse, 201);
});

// Bulk delete / restore / purge in one request (the admin limiter counts requests, not events).
app.post('/api/admin/events/bulk', async (c) => {
  const parsed = await jsonBody(c, BULK_MAX_BODY);
  if ('res' in parsed) return parsed.res;
  const p = AdminBulkRequestSchema.safeParse(parsed.value);
  if (!p.success) return c.json({ error: 'invalid_request', message: p.error.issues[0]?.message }, 400);
  return c.json(await bulkAction(c.env, p.data.action, [...new Set(p.data.ids)]));
});

app.get('/api/admin/events/:eventId/activity', async (c) => {
  const id = c.req.param('eventId');
  const row = await registryRow(c, id);
  if (row instanceof Response) return row;
  const n = Number(c.req.query('limit') ?? ADMIN_ACTIVITY_DEFAULT);
  const limit = Number.isInteger(n) ? Math.min(ADMIN_ACTIVITY_MAX, Math.max(1, n)) : ADMIN_ACTIVITY_DEFAULT;
  const r = unwrap(c, await roomFor(c.env, id).activity(limit));
  if (r.res) return r.res;
  // RPC typing flattens tuples; the value is a structured clone of AdminActivityResponse.
  return c.json(r.value as unknown as AdminActivityResponse);
});

// Import an export file as a new event. The body is streamed to the new room (it may be larger
// than an RPC message), which validates and replays it.
app.post('/api/admin/import', async (c) => {
  const len = Number(c.req.header('Content-Length') ?? 0);
  if (len > IMPORT_MAX_BYTES) return c.json({ error: 'payload_too_large' }, 413);
  const body = c.req.raw.body;
  if (!body) return c.json({ error: 'invalid_json' }, 400);
  const eventId = randomHex(16);
  const r = unwrap(c, await roomFor(c.env, eventId).importEvent(eventId, body, IMPORT_MAX_BYTES, clock.now()));
  if (r.res) return r.res;
  const { organizer, name, mode, sandbox, expiresAt } = r.value;
  await registerEvent(c.env, { id: eventId, name: name.primary, mode, sandbox, expiresAt });
  return c.json({ eventId, organizer } satisfies CreateEventResponse, 201);
});

// ---- Public API description ----

app.get('/api/openapi.json', (c) => {
  c.header('Access-Control-Allow-Origin', '*');
  c.header('Cache-Control', 'public, max-age=300');
  return c.json(openApiDocument());
});

// ---- Event API → EventRoom Durable Object ----

// External collaborators may read with a link token from any origin (GET only).
app.use('/api/e/*', async (c, next) => {
  if (c.req.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
        'Access-Control-Allow-Headers': 'Authorization, Content-Type',
        'Access-Control-Max-Age': '86400',
      },
    });
  }
  await next();
  if ((c.req.method === 'GET' || c.req.method === 'HEAD') && c.res.status !== 101) {
    const res = new Response(c.res.body, c.res);
    res.headers.set('Access-Control-Allow-Origin', '*');
    c.res = res;
  }
});

// Failed bearer auth (401) is counted per IP; past the limit, that IP's *failing* requests get 429
// for a while. Requests with a valid token are never refused: at LAN events many staff and OBS
// machines share one public IP, and one stale tab with a revoked link must not lock everyone out.
// (Tokens are 256-bit, so this only slows down noise, not a realistic brute force.)
app.use('/api/e/*', async (c, next) => {
  const ip = clientIp(c.req.raw);
  await next();
  if (c.res.status !== 401) return;
  const blocked = authFailBlocklist.blockedFor(ip, Date.now());
  if (blocked > 0) {
    c.res = rateLimited(c, blocked);
    return;
  }
  if (!(await allow(rateLimiters.authFail ?? c.env.AUTH_FAIL_RATE_LIMITER, ip))) {
    authFailBlocklist.block(ip, Date.now() + RATE_LIMIT_RETRY_S * 1000);
    c.res = rateLimited(c);
  }
});

app.use('/api/e/:eventId/*', async (c, next) => {
  const gate = await eventGate(c.env, c.req.param('eventId'));
  if (gate) return c.json(gate.body, gate.status);
  await next();
});

// Rehearsal: the source room authorises and hands over its head state; the worker seeds a new
// sandbox room with the event's structure and registers it.
app.post('/api/e/:eventId/rehearsal', async (c) => {
  const sourceId = c.req.param('eventId');
  const src = unwrap(c, await roomFor(c.env, sourceId).copySource(linkToken(c.req.raw)));
  if (src.res) return src.res;
  const parsed = await jsonBody(c, REHEARSAL_MAX_BODY, true);
  if ('res' in parsed) return parsed.res;
  const p = RehearsalRequestSchema.safeParse(parsed.value);
  if (!p.success) return c.json({ error: 'invalid_request', message: p.error.issues[0]?.message }, 400);
  const { copyLinks = false, includeOverrides = false, ttlHours = REHEARSAL_DEFAULT_TTL_HOURS } = p.data;
  // RPC typing flattens tuples; the value is a structured clone of the source head state.
  const { links, privateEvent, privateTeams } = src.value;
  const state = src.value.state as unknown as TournamentState;
  const name = p.data.name ?? rehearsalName(state.config.name);
  const events = configSeedEvents(state, { config: { sandbox: true, name }, includeOverrides });
  const copied = copyLinks
    ? links
        .filter((l) => !l.revoked && l.role !== 'organizer')
        .map((l) => ({ role: l.role, label: l.label, delayMs: l.delayMs }))
    : [];

  const eventId = randomHex(16);
  const expiresAt = clock.now() + ttlHours * HOUR_MS;
  const seeded = unwrap(
    c,
    await roomFor(c.env, eventId).initSeeded({ eventId, events, links: copied, expiresAt, privateEvent, privateTeams }),
  );
  if (seeded.res) return seeded.res;
  await registerEvent(c.env, {
    id: eventId,
    name: name.primary,
    mode: state.config.mode,
    sandbox: true,
    sandboxOf: sourceId,
    expiresAt,
  });
  const res: RehearsalResponse = { eventId, expiresAt, organizer: seeded.value.organizer, links: seeded.value.links };
  return c.json(res, 201);
});

// Organizer delete: the room checks the token and the typed name; the worker marks the registry
// and the rooms (the event and its rehearsal copies).
app.delete('/api/e/:eventId', async (c) => {
  const eventId = c.req.param('eventId');
  const gate = await eventGate(c.env, eventId);
  if (gate) return c.json(gate.body, gate.status);
  const parsed = await jsonBody(c, DELETE_MAX_BODY);
  if ('res' in parsed) return parsed.res;
  const p = DeleteEventRequestSchema.safeParse(parsed.value);
  if (!p.success) return c.json({ error: 'invalid_request', message: p.error.issues[0]?.message }, 400);
  const auth = unwrap(c, await roomFor(c.env, eventId).authorizeDelete(linkToken(c.req.raw), p.data.name));
  if (auth.res) return auth.res;
  return c.json(await deleteEventTree(c.env, eventId, 'organizer', clock.now()));
});

app.all('/api/e/:eventId/*', async (c) => {
  const eventId = c.req.param('eventId');
  const url = new URL(c.req.url);
  const rest = url.pathname.slice(`/api/e/${eventId}`.length) || '/';
  // Forward as-is (method, headers incl. Authorization and Upgrade, body).
  return roomFor(c.env, eventId).fetch(new Request(`https://event-room${rest}${url.search}`, c.req.raw));
});

app.all('/api/*', (c) => c.json({ error: 'not_found' }, 404));

// Non-API paths normally never reach the worker (assets + SPA fallback); handle them if they do.
// (Assets normally bypass the worker entirely, so this header only applies on this fallback path;
// see README for the platform-served case.)
app.all('*', async (c) => {
  if (!c.env.ASSETS) return c.json({ error: 'not_found' }, 404);
  const asset = await c.env.ASSETS.fetch(c.req.raw);
  const res = new Response(asset.body, asset);
  res.headers.set('Referrer-Policy', 'no-referrer');
  return res;
});

// ---- Delete / restore ----

/** The event and its rehearsal copies (and their copies), with their delete state. */
async function eventTree(env: Env, rootId: string): Promise<{ id: string; deleted_at: number | null; deleted_with: string | null }[]> {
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

/**
 * Soft-delete an event and its rehearsal copies: registry first (so this isolate refuses them at
 * once), then each room (closes sockets, refuses requests). Calling it again on a deleted event
 * re-marks its rooms and keeps the first delete time, so a failed room mark can be retried.
 */
export async function deleteEventTree(env: Env, rootId: string, by: Exclude<DeletedBy, 'cascade'>, now: number): Promise<DeleteEventResponse> {
  await ensureSchema(env);
  const tree = await eventTree(env, rootId);
  const root = tree.find((r) => r.id === rootId);
  const at = root?.deleted_at ?? now;
  const fresh = tree.filter((r) => r.deleted_at === null).map((r) => r.id);
  const stmts = fresh.map((id) =>
    id === rootId
      ? env.REGISTRY.prepare('UPDATE events SET deleted_at = ?, deleted_by = ?, deleted_with = NULL WHERE id = ? AND deleted_at IS NULL').bind(at, by, id)
      : env.REGISTRY.prepare("UPDATE events SET deleted_at = ?, deleted_by = 'cascade', deleted_with = ? WHERE id = ? AND deleted_at IS NULL").bind(at, rootId, id),
  );
  if (stmts.length) await env.REGISTRY.batch(stmts);
  // Rooms deleted with this event now or earlier (a retry re-marks them).
  const ids = tree.filter((r) => r.id === rootId || r.deleted_at === null || r.deleted_with === rootId).map((r) => r.id);
  for (const id of ids) knownEvents.delete(id);
  await Promise.all(ids.map((id) => roomFor(env, id).markDeleted(at)));
  return { deleted: ids, deletedAt: at, purgeAt: at + DELETE_GRACE_MS };
}

/** Undo a delete: the event and the copies deleted together with it. Returns the restored ids. */
export async function restoreEventTree(env: Env, rootId: string): Promise<string[]> {
  const { results } = await env.REGISTRY.prepare('SELECT id FROM events WHERE (id = ? OR deleted_with = ?) AND deleted_at IS NOT NULL')
    .bind(rootId, rootId)
    .all<{ id: string }>();
  const ids = results.map((r) => r.id);
  // Rooms first: if one fails, its row stays deleted and the admin can retry.
  const restored: string[] = [];
  for (const id of ids) {
    if (!(await roomFor(env, id).restore())) continue;
    await env.REGISTRY.prepare('UPDATE events SET deleted_at = NULL, deleted_by = NULL, deleted_with = NULL WHERE id = ?').bind(id).run();
    restored.push(id);
  }
  return restored;
}

/** Wipe a deleted event and the copies deleted together with it. Returns the wiped ids. */
async function purgeDeleted(env: Env, id: string): Promise<string[]> {
  const { results } = await env.REGISTRY.prepare('SELECT id FROM events WHERE (id = ? OR deleted_with = ?) AND deleted_at IS NOT NULL')
    .bind(id, id)
    .all<{ id: string }>();
  return purgeEvents(env, results.map((r) => r.id));
}

/**
 * Apply one admin action to many events, oldest first (a source before its copies, so the copies
 * are deleted *with* it and come back when it is restored). Each event is re-read before its turn,
 * because an earlier one may already have taken it along.
 */
export async function bulkAction(env: Env, action: AdminBulkAction, ids: readonly string[]): Promise<AdminBulkResponse> {
  const out: AdminBulkResponse = { done: [], skipped: [], failed: [] };
  const valid = ids.filter((id) => EVENT_ID_RE.test(id));
  for (const id of ids) if (!EVENT_ID_RE.test(id)) out.skipped.push({ id, error: 'unknown_event' });
  const order = new Map<string, number>();
  if (valid.length) {
    const { results } = await env.REGISTRY.prepare(
      `SELECT id, created_at FROM events WHERE id IN (${valid.map(() => '?').join(',')})`,
    )
      .bind(...valid)
      .all<{ id: string; created_at: number }>();
    for (const r of results) order.set(r.id, r.created_at);
  }
  for (const id of valid) if (!order.has(id)) out.skipped.push({ id, error: 'unknown_event' });
  const sorted = [...order.keys()].sort((a, b) => order.get(a)! - order.get(b)! || a.localeCompare(b));
  const done = new Set<string>();
  for (const id of sorted) {
    // Already handled together with an earlier one (a copy of a source in the selection).
    if (done.has(id)) continue;
    try {
      const row = await env.REGISTRY.prepare('SELECT deleted_at FROM events WHERE id = ?').bind(id).first<{ deleted_at: number | null }>();
      if (!row) {
        out.skipped.push({ id, error: 'unknown_event' });
        continue;
      }
      const deleted = row.deleted_at !== null;
      let changed: string[];
      if (action === 'delete') {
        if (deleted) {
          out.skipped.push({ id, error: 'already_deleted' });
          continue;
        }
        changed = (await deleteEventTree(env, id, 'admin', clock.now())).deleted;
      } else if (!deleted) {
        out.skipped.push({ id, error: 'not_deleted' });
        continue;
      } else if (action === 'restore') {
        changed = await restoreEventTree(env, id);
        if (!changed.includes(id)) throw new Error('restore failed');
      } else {
        changed = await purgeDeleted(env, id);
        if (!changed.includes(id)) throw new Error('purge failed');
      }
      for (const x of changed) done.add(x);
    } catch (e) {
      console.error('bulk', action, id, e);
      out.failed.push({ id, error: 'internal_error' });
    }
  }
  out.done = [...done];
  return out;
}

// ---- Purge (scheduled, or the admin's "wipe now") ----

async function purgeEvents(env: Env, ids: readonly string[]): Promise<string[]> {
  const purged: string[] = [];
  for (const id of ids) {
    try {
      // Wipe the room first: if that fails the row stays and the next run retries.
      await roomFor(env, id).purge();
      await env.REGISTRY.prepare('DELETE FROM events WHERE id = ?').bind(id).run();
      knownEvents.delete(id);
      purged.push(id);
    } catch (e) {
      console.error('purge failed', id, e);
    }
  }
  return purged;
}

/** Expired sandbox events, and deleted events past the grace period. */
export async function purgeExpired(env: Env, now: number): Promise<string[]> {
  await ensureSchema(env);
  const { results } = await env.REGISTRY.prepare(
    `SELECT id FROM events
     WHERE (sandbox = 1 AND expires_at IS NOT NULL AND expires_at <= ?) OR (deleted_at IS NOT NULL AND deleted_at <= ?)
     ORDER BY COALESCE(deleted_at, expires_at) LIMIT ?`,
  )
    .bind(now, now - DELETE_GRACE_MS, PURGE_BATCH)
    .all<{ id: string }>();
  return purgeEvents(env, results.map((r) => r.id));
}

const scheduled: ExportedHandlerScheduledHandler<Env> = async (controller, env) => {
  const purged = await purgeExpired(env, controller.scheduledTime);
  if (purged.length) console.log(`purged ${purged.length} expired or deleted event(s)`);
};

export default { fetch: app.fetch, scheduled } satisfies ExportedHandler<Env>;
