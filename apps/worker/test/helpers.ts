import { SELF, env, runInDurableObject } from 'cloudflare:test';
import type { CreateEventResponse, CreateLinkResponse, EventInput, Role, WsServerMessage } from '@dto/core';
import type { EventRoom } from '../src/eventRoom';

export const ADMIN_KEY = 'test-admin-key';
export const ORIGIN = 'https://tally.test';

export interface Res<T = any> {
  status: number;
  body: T;
}

export async function req<T = any>(path: string, init: RequestInit & { token?: string; json?: unknown } = {}): Promise<Res<T>> {
  const headers = new Headers(init.headers);
  if (init.token) headers.set('Authorization', `Bearer ${init.token}`);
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

export async function createEvent(mode: '1v4' | '1v1' = '1v4'): Promise<CreateEventResponse> {
  const r = await req<CreateEventResponse>('/api/admin/events', {
    method: 'POST',
    token: ADMIN_KEY,
    json: { name: { primary: 'Test Cup' }, mode },
  });
  if (r.status !== 201) throw new Error(`createEvent: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}

/** Client bound to one event and token. */
export function client(eventId: string, token: string) {
  const base = `/api/e/${eventId}`;
  return {
    get: <T = any>(path: string) => req<T>(base + path, { token }),
    post: <T = any>(path: string, json?: unknown) => req<T>(base + path, { method: 'POST', token, json: json ?? {} }),
    patch: <T = any>(path: string, json: unknown) => req<T>(base + path, { method: 'PATCH', token, json }),
    del: <T = any>(path: string) => req<T>(base + path, { method: 'DELETE', token }),
    append: (...events: EventInput[]) => req(base + '/events', { method: 'POST', token, json: { events } }),
  };
}

export async function createLink(eventId: string, orgToken: string, role: Role, delayMs?: number) {
  const r = await client(eventId, orgToken).post<CreateLinkResponse>('/links', { role, label: `${role} link`, delayMs });
  if (r.status !== 200) throw new Error(`createLink: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}

export const M = 'm1';
export const ref = (half: 0 | 1 = 0, game = 0) => ({ matchupId: M, game, half });

/** Two teams, one stage, one Bo1 matchup `m1`. */
export async function setupMatchup(eventId: string, orgToken: string) {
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

export async function openSocket(eventId: string): Promise<TestSocket> {
  const res = await SELF.fetch(`${ORIGIN}/api/e/${eventId}/ws`, { headers: { Upgrade: 'websocket' } });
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
