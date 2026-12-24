import { SELF, env, runInDurableObject } from 'cloudflare:test';
import { randomHex, type AdminCreateOrgResponse, type CreateEventResponse, type CreateLinkResponse, type EventInput, type Role, type WsServerMessage } from '@dto/core';
import { createSession, upsertUser } from '../src/accounts';
import type { EventRoom } from '../src/eventRoom';
import { registerEvent } from '../src/index';

/** In ADMIN_DISCORD_IDS (vitest.config.ts). */
export const ADMIN_DISCORD_ID = '900000000000000001';
export const ORIGIN = 'https://tally.test';

export interface Res<T = any> {
  status: number;
  body: T;
}

/** A link token, or a login session. */
export type Auth = string | Login;
export interface Login {
  session: string;
  userId: string;
}

let discordId = 100_000_000_000;
/** A logged-in user (as after a Discord login). */
export async function login(name = 'User', providerId = String(++discordId)): Promise<Login> {
  const userId = await upsertUser(env, { provider: 'discord', provider_id: providerId, username: name.toLowerCase(), display_name: name, avatar: null });
  return { userId, session: await createSession(env, userId) };
}
export const adminLogin = () => login('Admin', ADMIN_DISCORD_ID);

export function authHeaders(auth: Auth): Record<string, string> {
  if (typeof auth === 'string') return { Authorization: `Bearer ${auth}` };
  return { Cookie: `__Host-dto_session=${auth.session}`, Origin: ORIGIN };
}

export async function req<T = any>(
  path: string,
  init: RequestInit & { token?: string; as?: Auth; /** As an instance admin. */ admin?: boolean; json?: unknown } = {},
): Promise<Res<T>> {
  const headers = new Headers(init.headers);
  const auth = init.admin ? await adminLogin() : (init.as ?? init.token);
  if (auth) for (const [k, v] of Object.entries(authHeaders(auth))) if (!headers.has(k)) headers.set(k, v);
  let body = init.body;
  if (init.json !== undefined) {
    headers.set('Content-Type', 'application/json');
    body = JSON.stringify(init.json);
  }
  const res = await SELF.fetch(`${ORIGIN}${path}`, { ...init, headers, body });
  const text = await res.text();
  let parsed: unknown = text;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    // keep text
  }
  return { status: res.status, body: parsed as T };
}

/** An event from before accounts existed: no organization, run through an organizer link. */
export async function createEvent(mode: '1v4' | '1v1' = '1v4'): Promise<{ eventId: string; organizer: { linkId: string; token: string } }> {
  const eventId = randomHex(16);
  const { linkId, token } = await room(eventId).init({ eventId, name: { primary: 'Test Cup' }, mode });
  await registerEvent(env, { id: eventId, name: 'Test Cup', mode, sandbox: false });
  return { eventId, organizer: { linkId, token: token! } };
}

/** An organization with one organizer, who joined through the admin's invite. */
export async function createOrg(name = 'Org'): Promise<{ orgId: string; organizer: Login }> {
  const r = await req<AdminCreateOrgResponse>('/api/admin/orgs', { method: 'POST', admin: true, json: { name } });
  if (r.status !== 201) throw new Error(`createOrg: ${r.status} ${JSON.stringify(r.body)}`);
  const organizer = await login('Olivia');
  const a = await req('/api/invites/accept', { method: 'POST', as: organizer, json: { token: r.body.invite.token } });
  if (a.status !== 200) throw new Error(`accept: ${a.status} ${JSON.stringify(a.body)}`);
  return { orgId: r.body.org.id, organizer };
}

/** Invite a new user into an organization with a role. */
export async function addMember(orgId: string, organizer: Login, role: string, name = role): Promise<Login> {
  const inv = await req(`/api/orgs/${orgId}/invites`, { method: 'POST', as: organizer, json: { role } });
  const user = await login(name);
  const r = await req('/api/invites/accept', { method: 'POST', as: user, json: { token: inv.body.token } });
  if (r.status !== 200) throw new Error(`addMember: ${r.status} ${JSON.stringify(r.body)}`);
  return user;
}

export async function createOrgEvent(orgId: string, as: Login, mode: '1v4' | '1v1' = '1v4'): Promise<string> {
  const r = await req(`/api/orgs/${orgId}/events`, { method: 'POST', as, json: { name: { primary: 'Org Cup' }, mode } });
  if (r.status !== 201) throw new Error(`createOrgEvent: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.eventId;
}

/** Import as the organizer of a new organization. `organizer.token` (on success) is that login. */
export async function importFile(json: unknown) {
  const { orgId, organizer } = await createOrg();
  const r = await req<CreateEventResponse & { error?: string }>(`/api/orgs/${orgId}/import`, { method: 'POST', as: organizer, json });
  const body = (r.status === 201 ? { ...r.body, organizer: { token: organizer } } : r.body) as typeof r.body & { organizer: { token: Login } };
  return { status: r.status, body };
}

/** Client bound to one event and token (or login). */
export function client(eventId: string, as: Auth) {
  const base = `/api/e/${eventId}`;
  return {
    get: <T = any>(path: string) => req<T>(base + path, { as }),
    post: <T = any>(path: string, json?: unknown) => req<T>(base + path, { method: 'POST', as, json: json ?? {} }),
    patch: <T = any>(path: string, json: unknown) => req<T>(base + path, { method: 'PATCH', as, json }),
    del: <T = any>(path: string) => req<T>(base + path, { method: 'DELETE', as }),
    append: (...events: EventInput[]) => req(base + '/events', { method: 'POST', as, json: { events } }),
  };
}

export async function createLink(eventId: string, orgToken: Auth, role: Role, delayMs?: number) {
  const r = await client(eventId, orgToken).post<CreateLinkResponse>('/links', { role, label: `${role} link`, delayMs });
  if (r.status !== 200) throw new Error(`createLink: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}

export const M = 'm1';
export const ref = (half: 0 | 1 = 0, game = 0) => ({ matchupId: M, game, half });

/** Two teams, one stage, one Bo1 matchup `m1`. */
export async function setupMatchup(eventId: string, orgToken: Auth) {
  const r = await client(eventId, orgToken).append(
    { type: 'team.upsert', payload: { id: 'ta', name: { primary: 'Team A' }, short: 'A', color: '#ff0000' } },
    { type: 'team.upsert', payload: { id: 'tb', name: { primary: 'Team B' }, short: 'B', color: '#0000ff' } },
    { type: 'stage.upsert', payload: { id: 's1', kind: 'single_elim', label: { primary: 'Finals' }, order: 0, bestOf: 1 } },
    {
      type: 'matchup.upsert',
      payload: {
        id: M,
        stageId: 's1',
        bestOf: 1,
        slotA: { kind: 'team', teamId: 'ta' },
        slotB: { kind: 'team', teamId: 'tb' },
      },
    },
  );
  if (r.status !== 200) throw new Error(`setupMatchup: ${r.status} ${JSON.stringify(r.body)}`);
}

export const inc = (delta = 1, metric = 'gens'): EventInput => ({ type: 'metric.inc', payload: { ref: ref(), metric, delta } });

export const room = (eventId: string) => env.EVENT_ROOM.get(env.EVENT_ROOM.idFromName(eventId));

/** Move the event room's clock forward. */
export function advanceClock(eventId: string, ms: number) {
  return runInDurableObject(room(eventId), (inst: EventRoom) => {
    inst.clockOffsetMs += ms;
  });
}

// ---- WebSocket ----

export interface TestSocket {
  ws: WebSocket;
  messages: WsServerMessage[];
  send(msg: unknown): void;
  /** Resolves with the first message (from index `from`) matching `pred`. */
  next<T extends WsServerMessage['type']>(
    type: T,
    pred?: (m: Extract<WsServerMessage, { type: T }>) => boolean,
    timeoutMs?: number,
  ): Promise<Extract<WsServerMessage, { type: T }>>;
  closed: Promise<{ code: number; reason: string }>;
}

/** `as`: open it the way a logged-in page does. */
export async function openSocket(eventId: string, as?: Login): Promise<TestSocket> {
  const res = await SELF.fetch(`${ORIGIN}/api/e/${eventId}/ws${as ? '?session=1' : ''}`, {
    headers: { Upgrade: 'websocket', ...(as ? authHeaders(as) : {}) },
  });
  if (res.status !== 101 || !res.webSocket) throw new Error(`ws upgrade failed: ${res.status}`);
  const ws = res.webSocket;
  ws.accept();
  const messages: WsServerMessage[] = [];
  let consumed = 0;
  const waiters = new Set<() => void>();
  ws.addEventListener('message', (e) => {
    messages.push(JSON.parse(e.data as string));
    for (const w of [...waiters]) w();
  });
  const closed = new Promise<{ code: number; reason: string }>((resolve) =>
    ws.addEventListener('close', (e) => resolve({ code: e.code, reason: e.reason })),
  );
  return {
    ws,
    messages,
    closed,
    send: (msg) => ws.send(JSON.stringify(msg)),
    next(type, pred, timeoutMs = 2000) {
      return new Promise((resolve, reject) => {
        const check = () => {
          for (let i = consumed; i < messages.length; i++) {
            const m = messages[i]!;
            if (m.type === type && (!pred || pred(m as never))) {
              consumed = i + 1;
              waiters.delete(check);
              clearTimeout(timer);
              resolve(m as never);
              return;
            }
          }
        };
        const timer = setTimeout(() => {
          waiters.delete(check);
          reject(new Error(`timeout waiting for ${type}; got ${JSON.stringify(messages.slice(consumed))}`));
        }, timeoutMs);
        waiters.add(check);
        check();
      });
    },
  };
}

/** Wait briefly and return messages received after `count` (to assert nothing arrived). */
export async function settle(ms = 100) {
  await new Promise((r) => setTimeout(r, ms));
}
