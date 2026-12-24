import { SELF, env, runInDurableObject } from 'cloudflare:test';
import { afterEach, describe, expect, it } from 'vitest';
import { authFailBlocklist, rateLimiters } from '../src/index';
import type { EventRoom } from '../src/eventRoom';
import { Blocklist, FloodCounter, TokenBuckets, type Limiter } from '../src/rateLimit';
import { ORIGIN, adminLogin, authHeaders, client, createEvent, createLink, inc, openSocket, room, setupMatchup, type Auth } from './helpers';

/** Fixed-window fake of the Workers RateLimit binding: `limit` calls per key, then denied. */
function fakeLimiter(limit: number): Limiter & { calls: string[] } {
  const counts = new Map<string, number>();
  const calls: string[] = [];
  return {
    calls,
    async limit({ key }) {
      calls.push(key);
      const n = (counts.get(key) ?? 0) + 1;
      counts.set(key, n);
      return { success: n <= limit };
    },
  };
}

async function call(ip: string, path: string, auth?: Auth, init: RequestInit = {}) {
  const headers = new Headers({ ...(auth ? authHeaders(auth) : {}), ...(init.headers as Record<string, string>) });
  headers.set('CF-Connecting-IP', ip);
  const res = await SELF.fetch(`${ORIGIN}${path}`, { ...init, headers });
  const text = await res.text();
  return { status: res.status, retryAfter: res.headers.get('Retry-After'), body: text ? JSON.parse(text) : null };
}

afterEach(() => {
  delete rateLimiters.admin;
  delete rateLimiters.authFail;
  authFailBlocklist.clear();
});

describe('rate limit helpers', () => {
  it('token bucket: fast human tapping is never limited, a burst beyond capacity is', () => {
    const b = new TokenBuckets(50, 10);
    // 6 taps per second for 10 minutes.
    for (let i = 0; i < 6 * 600; i++) expect(b.take('l', Math.floor((i * 1000) / 6))).toBe(0);
    // A script: 50 immediately, then limited until tokens refill.
    const t = 10_000_000;
    for (let i = 0; i < 50; i++) expect(b.take('s', t)).toBe(0);
    expect(b.take('s', t)).toBe(1);
    expect(b.take('other', t)).toBe(0);
    expect(b.take('s', t + 100)).toBe(0); // 0.1 s → 1 token
    expect(b.take('s', t + 100)).toBeGreaterThan(0);
  });

  it('flood counter and blocklist', () => {
    const f = new FloodCounter<object>(20);
    const k = {};
    for (let i = 0; i < 20; i++) expect(f.hit(k, 1000)).toBe(true);
    expect(f.hit(k, 1500)).toBe(false);
    expect(f.hit(k, 2000)).toBe(true); // new window

    const bl = new Blocklist(2);
    bl.block('a', 10_000);
    expect(bl.blockedFor('a', 0)).toBe(10);
    expect(bl.blockedFor('a', 10_000)).toBe(0);
    bl.block('b', 5_000);
    bl.block('c', 5_000);
    bl.block('d', 5_000); // evicts the oldest
    expect(bl.blockedFor('b', 0)).toBe(0);
    expect(bl.blockedFor('d', 0)).toBe(5);
  });

  it('the ratelimit bindings exist and answer', async () => {
    expect((await env.ADMIN_RATE_LIMITER!.limit({ key: 'probe' })).success).toBe(true);
    expect((await env.AUTH_FAIL_RATE_LIMITER!.limit({ key: 'probe' })).success).toBe(true);
  });
});

describe('admin rate limit', () => {
  it('limits /api/admin/* per IP before checking the login', async () => {
    const admin = await adminLogin();
    rateLimiters.admin = fakeLimiter(2);
    expect((await call('10.0.0.1', '/api/admin/events', admin)).status).toBe(200);
    expect((await call('10.0.0.1', '/api/admin/events', 'wrong')).status).toBe(401);
    for (const token of [admin, 'wrong']) {
      const r = await call('10.0.0.1', '/api/admin/events', token);
      expect(r.status).toBe(429);
      expect(r.body).toEqual({ error: 'rate_limited' });
      expect(r.retryAfter).toBe('60');
    }
    expect((await call('10.0.0.2', '/api/admin/events', admin)).status).toBe(200);
    expect((rateLimiters.admin as ReturnType<typeof fakeLimiter>).calls).toEqual([
      '10.0.0.1',
      '10.0.0.1',
      '10.0.0.1',
      '10.0.0.1',
      '10.0.0.2',
    ]);
  });
});

describe('failed-auth rate limit', () => {
  it('counts only 401s per IP, then answers that IP\'s failures with 429; valid tokens still work', async () => {
    const { eventId, organizer } = await createEvent();
    const fake = fakeLimiter(2);
    rateLimiters.authFail = fake;
    const me = `/api/e/${eventId}/me`;
    // Successful requests are not counted.
    for (let i = 0; i < 5; i++) expect((await call('10.1.0.1', me, organizer.token)).status).toBe(200);
    expect(fake.calls).toEqual([]);

    expect((await call('10.1.0.1', me, 'a'.repeat(64))).status).toBe(401);
    expect((await call('10.1.0.1', me)).status).toBe(401);
    const third = await call('10.1.0.1', me, 'b'.repeat(64));
    expect(third.status).toBe(429);
    expect(third.body).toEqual({ error: 'rate_limited' });
    expect(third.retryAfter).toBe('60');
    // Further failures from that IP get 429 without asking the limiter again...
    const blocked = await call('10.1.0.1', me, 'c'.repeat(64));
    expect(blocked.status).toBe(429);
    expect(Number(blocked.retryAfter)).toBeGreaterThan(0);
    expect(fake.calls).toHaveLength(3);
    // ...but a valid token from the same (shared, e.g. venue NAT) IP is never refused.
    expect((await call('10.1.0.1', me, organizer.token)).status).toBe(200);
    // Other IPs are unaffected.
    expect((await call('10.1.0.2', me, organizer.token)).status).toBe(200);
  });
});

describe('append rate limit', () => {
  it('limits appends per link with 429 rate_limited and Retry-After', async () => {
    const { eventId, organizer } = await createEvent();
    await setupMatchup(eventId, organizer.token);
    const op = await createLink(eventId, organizer.token, 'operator');
    await runInDurableObject(room(eventId), (inst: EventRoom) => {
      inst.appendBuckets.burst = 3;
      inst.appendBuckets.perSec = 0.01;
    });
    const o = client(eventId, op.token);
    for (let i = 0; i < 3; i++) expect((await o.append(inc())).status).toBe(200);
      const res = await SELF.fetch(`${ORIGIN}/api/e/${eventId}/events`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${op.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ events: [inc()] }),
    });
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: 'rate_limited' });
    expect(Number(res.headers.get('Retry-After'))).toBeGreaterThanOrEqual(1);
    // Per link: the organizer is not affected, and nothing was appended by the limited call.
    const r = await client(eventId, organizer.token).append(inc());
    expect(r.status).toBe(200);
    expect(r.body.entries[0].seq).toBe(5 + 3 + 1);
  });

  it('default limits allow fast bursts of taps', async () => {
    const { eventId, organizer } = await createEvent();
    await setupMatchup(eventId, organizer.token);
    const org = client(eventId, organizer.token);
    for (let i = 0; i < 20; i++) {
      expect((await org.append(inc(i % 2 ? -1 : 1))).status).toBe(200);
    }
  });
});

describe('websocket flood', () => {
  it('closes sockets that send more than 20 messages per second', async () => {
    const { eventId, organizer } = await createEvent();
    const s = await openSocket(eventId);
    s.send({ type: 'auth', token: organizer.token });
    await s.next('welcome');
    for (let i = 0; i < 30; i++) s.send({ type: 'hello' });
    expect((await s.next('error', (m) => m.error === 'rate_limited')).error).toBe('rate_limited');
    expect((await s.closed).code).toBe(4008);
  });
});
