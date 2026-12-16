import { Hono, type Context } from 'hono';
import {
  EVENT_ID_RE,
  I18nTextSchema,
  REHEARSAL_DEFAULT_TTL_HOURS,
  RehearsalRequestSchema,
  configSeedEvents,
  randomHex,
  type ApiError,
  type CreateEventResponse,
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

export { EventRoom } from './eventRoom';

/** Worker clock (ms). Tests may replace `now` to move past an expiry. */
export const clock = { now: (): number => Date.now() };

const HOUR_MS = 3_600_000;
/** Max body of POST /api/admin/import. */
export const IMPORT_MAX_BYTES = 50 * 1024 * 1024;
const REHEARSAL_MAX_BODY = 64 * 1024;
/** Expired sandbox events purged per scheduled run. */
const PURGE_BATCH = 50;

const CreateEventSchema = z.object({
  name: I18nTextSchema,
  mode: z.enum(['1v4', '1v1']),
});

/** Event ids known to exist in the registry → their expiry (positive cache, per isolate). */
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
    ] as const) {
      if (have.has(col)) continue;
      try {
        await db.prepare(`ALTER TABLE events ADD COLUMN ${col} ${type}`).run();
      } catch (e) {
        // Another isolate may have added it concurrently.
        if (!/duplicate column/i.test(String(e))) throw e;
      }
    }
    await db.prepare('CREATE INDEX IF NOT EXISTS events_expires_at ON events (expires_at)').run();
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
    const row = await env.REGISTRY.prepare('SELECT expires_at FROM events WHERE id = ?')
      .bind(id)
      .first<{ expires_at: number | null }>();
    if (!row) return { status: 404, body: { error: 'unknown_event' } };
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

const app = new Hono<{ Bindings: Env }>();

app.onError((err, c) => {
  console.error('worker error', err);
  return c.json({ error: 'internal_error' }, 500);
});

// ---- Admin (instance registry) ----

app.use('/api/admin/*', async (c, next) => {
  if (!(await isAdmin(c.req.raw, c.env.ADMIN_KEY))) return c.json({ error: 'unauthorized' }, 401);
  await ensureSchema(c.env);
  await next();
});

app.post('/api/admin/events', async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'invalid_json' }, 400);
  }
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
    'SELECT id, name, mode, sandbox, created_at, sandbox_of, expires_at FROM events ORDER BY created_at DESC, id',
  ).all<{
    id: string;
    name: string;
    mode: RegistryEntry['mode'];
    sandbox: number;
    created_at: number;
    sandbox_of: string | null;
    expires_at: number | null;
  }>();
  const events: RegistryEntry[] = results.map((r) => ({
    id: r.id,
    name: r.name,
    mode: r.mode,
    sandbox: !!r.sandbox,
    createdAt: r.created_at,
    sandboxOf: r.sandbox_of ?? null,
    expiresAt: r.expires_at ?? null,
  }));
  return c.json({ events });
});

// Import an export file as a new event. The body is streamed to the new room (it may be larger
// than an RPC message), which validates and replays it.
app.post('/api/admin/import', async (c) => {
  const len = Number(c.req.header('Content-Length') ?? 0);
  if (len > IMPORT_MAX_BYTES) return c.json({ error: 'payload_too_large' }, 413);
  const body = c.req.raw.body;
  if (!body) return c.json({ error: 'invalid_json' }, 400);
  const eventId = randomHex(16);
  const r = unwrap(c, await roomFor(c.env, eventId).importEvent(eventId, body, IMPORT_MAX_BYTES));
  if (r.res) return r.res;
  const { organizer, name, mode, sandbox, ttlHours } = r.value;
  await registerEvent(c.env, {
    id: eventId,
    name: name.primary,
    mode,
    sandbox,
    expiresAt: sandbox ? clock.now() + (ttlHours ?? REHEARSAL_DEFAULT_TTL_HOURS) * HOUR_MS : null,
  });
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
  const len = Number(c.req.header('Content-Length') ?? 0);
  if (len > REHEARSAL_MAX_BODY) return c.json({ error: 'payload_too_large' }, 413);
  const text = await c.req.text();
  let raw: unknown = {};
  if (text.trim()) {
    try {
      raw = JSON.parse(text);
    } catch {
      return c.json({ error: 'invalid_json' }, 400);
    }
  }
  const p = RehearsalRequestSchema.safeParse(raw);
  if (!p.success) return c.json({ error: 'invalid_request', message: p.error.issues[0]?.message }, 400);
  const { copyLinks = false, includeOverrides = false, ttlHours = REHEARSAL_DEFAULT_TTL_HOURS } = p.data;
  // RPC typing flattens tuples; the value is a structured clone of the source head state.
  const { links } = src.value;
  const state = src.value.state as unknown as TournamentState;
  const name = p.data.name ?? rehearsalName(state.config.name);
  const events = configSeedEvents(state, { config: { sandbox: true, name }, includeOverrides });
  const copied = copyLinks
    ? links
        .filter((l) => !l.revoked && l.role !== 'organizer')
        .map((l) => ({ role: l.role, label: l.label, delayMs: l.delayMs }))
    : [];

  const eventId = randomHex(16);
  const seeded = unwrap(c, await roomFor(c.env, eventId).initSeeded({ eventId, events, links: copied }));
  if (seeded.res) return seeded.res;
  const expiresAt = clock.now() + ttlHours * HOUR_MS;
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

app.all('/api/e/:eventId/*', async (c) => {
  const eventId = c.req.param('eventId');
  const url = new URL(c.req.url);
  const rest = url.pathname.slice(`/api/e/${eventId}`.length) || '/';
  // Forward as-is (method, headers incl. Authorization and Upgrade, body).
  return roomFor(c.env, eventId).fetch(new Request(`https://event-room${rest}${url.search}`, c.req.raw));
});

app.all('/api/*', (c) => c.json({ error: 'not_found' }, 404));

// Non-API paths normally never reach the worker (assets + SPA fallback); handle them if they do.
app.all('*', (c) => (c.env.ASSETS ? c.env.ASSETS.fetch(c.req.raw) : c.json({ error: 'not_found' }, 404)));

// ---- Scheduled: purge expired sandbox events ----

export async function purgeExpired(env: Env, now: number): Promise<string[]> {
  await ensureSchema(env);
  const { results } = await env.REGISTRY.prepare(
    'SELECT id FROM events WHERE sandbox = 1 AND expires_at IS NOT NULL AND expires_at <= ? ORDER BY expires_at LIMIT ?',
  )
    .bind(now, PURGE_BATCH)
    .all<{ id: string }>();
  const purged: string[] = [];
  for (const { id } of results) {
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

const scheduled: ExportedHandlerScheduledHandler<Env> = async (controller, env) => {
  const purged = await purgeExpired(env, controller.scheduledTime);
  if (purged.length) console.log(`purged ${purged.length} expired sandbox event(s)`);
};

export default { fetch: app.fetch, scheduled } satisfies ExportedHandler<Env>;
