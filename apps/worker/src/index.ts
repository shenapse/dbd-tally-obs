import { Hono } from 'hono';
import { EVENT_ID_RE, I18nTextSchema, randomHex, type CreateEventResponse, type RegistryEntry } from '@dto/core';
import { z } from 'zod';
import { isAdmin } from './auth';

export { EventRoom } from './eventRoom';

const CreateEventSchema = z.object({
  name: I18nTextSchema,
  mode: z.enum(['1v4', '1v1']),
});

/** Event ids known to exist in the registry (positive cache, per isolate). */
const knownEvents = new Set<string>();

// Mirrors migrations/0001_registry.sql so local dev (wrangler or the Vite plugin, each with its own
// local D1 state) works without a manual migration step. Idempotent; runs once per isolate.
let schemaReady: Promise<unknown> | null = null;
function ensureSchema(env: Env): Promise<unknown> {
  schemaReady ??= env.REGISTRY.batch([
    env.REGISTRY.prepare(
      'CREATE TABLE IF NOT EXISTS events (id TEXT PRIMARY KEY, name TEXT NOT NULL, mode TEXT NOT NULL, sandbox INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL)',
    ),
    env.REGISTRY.prepare('CREATE INDEX IF NOT EXISTS events_created_at ON events (created_at)'),
  ]).catch((e) => {
    schemaReady = null;
    throw e;
  });
  return schemaReady;
}

async function eventExists(env: Env, id: string): Promise<boolean> {
  if (knownEvents.has(id)) return true;
  await ensureSchema(env);
  const row = await env.REGISTRY.prepare('SELECT 1 AS ok FROM events WHERE id = ?').bind(id).first();
  if (row) knownEvents.add(id);
  return !!row;
}

const roomFor = (env: Env, eventId: string) => env.EVENT_ROOM.get(env.EVENT_ROOM.idFromName(eventId));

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
  await c.env.REGISTRY.prepare('INSERT INTO events (id, name, mode, sandbox, created_at) VALUES (?, ?, ?, 0, ?)')
    .bind(eventId, name.primary, mode, Date.now())
    .run();
  knownEvents.add(eventId);
  return c.json({ eventId, organizer } satisfies CreateEventResponse, 201);
});

app.get('/api/admin/events', async (c) => {
  const { results } = await c.env.REGISTRY.prepare(
    'SELECT id, name, mode, sandbox, created_at FROM events ORDER BY created_at DESC, id',
  ).all<{ id: string; name: string; mode: RegistryEntry['mode']; sandbox: number; created_at: number }>();
  const events: RegistryEntry[] = results.map((r) => ({
    id: r.id,
    name: r.name,
    mode: r.mode,
    sandbox: !!r.sandbox,
    createdAt: r.created_at,
  }));
  return c.json({ events });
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

app.all('/api/e/:eventId/*', async (c) => {
  const eventId = c.req.param('eventId');
  if (!EVENT_ID_RE.test(eventId) || !(await eventExists(c.env, eventId))) {
    return c.json({ error: 'unknown_event' }, 404);
  }
  const url = new URL(c.req.url);
  const rest = url.pathname.slice(`/api/e/${eventId}`.length) || '/';
  // Forward as-is (method, headers incl. Authorization and Upgrade, body).
  return roomFor(c.env, eventId).fetch(new Request(`https://event-room${rest}${url.search}`, c.req.raw));
});

app.all('/api/*', (c) => c.json({ error: 'not_found' }, 404));

// Non-API paths normally never reach the worker (assets + SPA fallback); handle them if they do.
app.all('*', (c) => (c.env.ASSETS ? c.env.ASSETS.fetch(c.req.raw) : c.json({ error: 'not_found' }, 404)));

export default app;
