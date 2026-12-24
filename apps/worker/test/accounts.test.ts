import { SELF, env } from 'cloudflare:test';
import { afterEach, describe, expect, it } from 'vitest';
import type { AdminCreateOrgResponse, AuthMeResponse, CreateInviteResponse, EventStaffResponse, OrgDetail, RehearsalResponse } from '@dto/core';
import { SESSION_TTL_MS } from '../src/accounts';
import { discordOauth, safeNext } from '../src/authRoutes';
import { clock } from '../src/registry';
import {
  M,
  ORIGIN,
  addMember,
  adminLogin,
  authHeaders,
  client,
  createEvent,
  createLink,
  createOrg,
  createOrgEvent,
  inc,
  login,
  openSocket,
  req,
  settle,
  setupMatchup,
  type Login,
} from './helpers';

const realNow = clock.now;
const realFetch = discordOauth.fetch;
afterEach(() => {
  clock.now = realNow;
  discordOauth.fetch = realFetch;
});

const get = (path: string, cookie = '') => SELF.fetch(`${ORIGIN}${path}`, { redirect: 'manual', headers: cookie ? { Cookie: cookie } : {} });
/** name → value of a response's Set-Cookie headers. */
const cookies = (r: Response) => new Map(r.headers.getSetCookie().map((c) => c.split(';')[0]!.split(/=(.*)/s).slice(0, 2) as [string, string]));
const setRole = (orgId: string, as: Login, userId: string, role: string) =>
  req(`/api/orgs/${orgId}/members/${userId}`, { method: 'PUT', as, json: { role } });
const setEventRole = (eventId: string, as: Login, userId: string, role: string | null) =>
  req<EventStaffResponse>(`/api/e/${eventId}/staff/${userId}`, { method: 'PUT', as, json: { role } });

describe('Discord login', () => {
  const fakeDiscord = (user: object, seen: { body?: URLSearchParams } = {}) => {
    discordOauth.fetch = async (url, init) => {
      if (url.endsWith('/oauth2/token')) {
        seen.body = new URLSearchParams(String(init!.body));
        return Response.json({ access_token: 'at' });
      }
      expect(new Headers(init!.headers).get('Authorization')).toBe('Bearer at');
      return Response.json(user);
    };
    return seen;
  };
  const start = async (next = '/orgs/x?a=1') => {
    const r = await get(`/api/auth/discord/login?next=${encodeURIComponent(next)}`);
    const url = new URL(r.headers.get('Location')!);
    const oauth = cookies(r).get('__Host-dto_oauth')!;
    return { r, url, cookie: `__Host-dto_oauth=${oauth}`, state: url.searchParams.get('state')! };
  };

  it('logs in, returns to the page, and logs out', async () => {
    const seen = fakeDiscord({ id: '555000555', username: 'meg', global_name: 'Meg T', avatar: 'abc' });
    const { url, cookie, state } = await start();
    expect(url.origin + url.pathname).toBe('https://discord.com/oauth2/authorize');
    expect(url.searchParams.get('scope')).toBe('identify');
    expect(url.searchParams.get('redirect_uri')).toBe(`${ORIGIN}/api/auth/discord/callback`);

    const cb = await get(`/api/auth/discord/callback?code=c1&state=${state}`, cookie);
    expect(cb.status).toBe(302);
    expect(cb.headers.get('Location')).toBe('/orgs/x?a=1');
    expect(seen.body!.get('code')).toBe('c1');
    // The verifier sent at the end matches the challenge from the start.
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(seen.body!.get('code_verifier')!));
    expect(btoa(String.fromCharCode(...new Uint8Array(digest))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '')).toBe(url.searchParams.get('code_challenge'));
    const raw = cb.headers.getSetCookie().find((c) => c.startsWith('__Host-dto_session='))!;
    for (const attr of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/']) expect(raw).toContain(attr);

    const session = cookies(cb).get('__Host-dto_session')!;
    const as: Login = { session, userId: '' };
    const me = await req<AuthMeResponse>('/api/auth/me', { as });
    expect(me.body).toMatchObject({ loginEnabled: true, user: { name: 'Meg T', username: 'meg', admin: false }, orgs: [] });
    expect(me.body.user!.avatarUrl).toContain('/555000555/abc.png');
    expect(JSON.stringify((await env.REGISTRY.prepare('SELECT * FROM sessions').all()).results)).not.toContain(session);

    expect((await req('/api/auth/logout', { method: 'POST', as, headers: { Origin: 'https://evil.example' } })).status).toBe(403);
    expect((await req('/api/auth/logout', { method: 'POST', as })).status).toBe(200);
    expect((await req<AuthMeResponse>('/api/auth/me', { as })).body.user).toBeNull();
  });

  it('keeps the same user on a later login and picks up a new name', async () => {
    const a = await login('Old', '777000777');
    const b = await login('New', '777000777');
    expect(b.userId).toBe(a.userId);
    expect((await req<AuthMeResponse>('/api/auth/me', { as: a })).body.user!.name).toBe('New');
  });

  it('refuses a callback that was not started here, a denied login, and Discord errors', async () => {
    fakeDiscord({ id: '555000556', username: 'x' });
    const { cookie, state } = await start();
    const loc = async (q: string, c = cookie) => {
      const r = await get(`/api/auth/discord/callback?${q}`, c);
      expect(cookies(r).has('__Host-dto_session')).toBe(false);
      return r.headers.get('Location');
    };
    expect(await loc(`code=c&state=${state}`, '')).toBe('/?login_error=state');
    expect(await loc(`code=c&state=${'0'.repeat(32)}`)).toBe('/?login_error=state');
    expect(await loc('code=c')).toBe('/?login_error=state');
    expect(await loc(`error=access_denied&state=${state}`)).toBe('/?login_error=denied');
    discordOauth.fetch = async () => new Response('no', { status: 400 });
    expect(await loc(`code=c&state=${state}`)).toBe('/?login_error=failed');
  });

  it('only returns to pages of this app', () => {
    for (const bad of [undefined, 'https://evil.example', '//evil.example', '/\\evil.example', '/.//evil.example', '/\t/evil.example', 'x', '/api/auth/discord/login']) {
      expect(safeNext(bad, ORIGIN)).toBe('/');
    }
    expect(safeNext('/e/1/input?x=1', ORIGIN)).toBe('/e/1/input?x=1');
  });

  it('expires sessions, and extends them while they are used', async () => {
    const as = await login();
    const t0 = Date.now();
    clock.now = () => t0 + SESSION_TTL_MS - 60_000;
    const res = await SELF.fetch(`${ORIGIN}/api/auth/me`, { headers: authHeaders(as) });
    expect(((await res.json()) as AuthMeResponse).user).not.toBeNull();
    expect(cookies(res).get('__Host-dto_session')).toBe(as.session);
    clock.now = () => t0 + SESSION_TTL_MS + 60_000;
    expect((await req<AuthMeResponse>('/api/auth/me', { as })).body.user).not.toBeNull();
    clock.now = () => t0 + 3 * SESSION_TTL_MS;
    expect((await req<AuthMeResponse>('/api/auth/me', { as })).body.user).toBeNull();
  });
});

describe('organizations', () => {
  it('admin creates one; the invite works once and makes an organizer who can create events', async () => {
    const r = await req<AdminCreateOrgResponse>('/api/admin/orgs', { method: 'POST', admin: true, json: { name: 'Fog League' } });
    const { token } = r.body.invite;
    expect((await req('/api/invites/preview', { method: 'POST', json: { token } })).body).toEqual({ orgName: 'Fog League', role: 'organizer' });
    expect((await req('/api/invites/accept', { method: 'POST', json: { token } })).status).toBe(401);
    const [a, b] = [await login('A'), await login('B')];
    const results = await Promise.all([a, b].map((as) => req('/api/invites/accept', { method: 'POST', as, json: { token } })));
    expect(results.map((x) => x.status).sort()).toEqual([200, 404]);
    const winner = results[0]!.status === 200 ? a : b;
    const loser = winner === a ? b : a;

    const orgId = r.body.org.id;
    const eventId = await createOrgEvent(orgId, winner);
    const d = (await req<OrgDetail>(`/api/orgs/${orgId}`, { as: winner })).body;
    expect(d.org).toEqual({ id: orgId, name: 'Fog League', role: 'organizer' });
    expect(d.events).toEqual([expect.objectContaining({ id: eventId, role: 'organizer' })]);
    expect(d.members).toHaveLength(1);
    expect((await req(`/api/orgs/${orgId}`, { as: loser })).status).toBe(404);
    expect((await req(`/api/orgs/${orgId}/events`, { method: 'POST', as: loser, json: {} })).status).toBe(404);
    expect((await client(eventId, loser).get('/me')).status).toBe(403);
    expect((await client(eventId, winner).get('/me')).body).toMatchObject({ role: 'organizer', label: winner === a ? 'A' : 'B', user: true });
  });

  it('invites: use limit, expiry, withdrawal, and members keep their role', async () => {
    const { orgId, organizer } = await createOrg();
    const invite = async (json: object) => (await req<CreateInviteResponse>(`/api/orgs/${orgId}/invites`, { method: 'POST', as: organizer, json })).body;
    const accept = async (token: string, as?: Login) => req('/api/invites/accept', { method: 'POST', as: as ?? (await login()), json: { token } });

    const two = await invite({ role: 'inputter', maxUses: 2 });
    const first = await login();
    expect((await accept(two.token, first)).body).toMatchObject({ alreadyMember: false, org: { role: 'inputter' } });
    // Opening it again doesn't use it up.
    expect((await accept(two.token, first)).body.alreadyMember).toBe(true);
    expect((await accept(two.token, organizer)).body).toMatchObject({ alreadyMember: true, org: { role: 'organizer' } });
    expect((await accept(two.token)).status).toBe(200);
    expect((await accept(two.token)).status).toBe(404);

    expect((await invite({ role: 'organizer', maxUses: 50 })).invite.maxUses).toBe(1);

    const gone = await invite({ role: 'operator', maxUses: 5 });
    expect((await req(`/api/orgs/${orgId}/invites/${gone.invite.id}`, { method: 'DELETE', as: organizer })).status).toBe(200);
    expect((await accept(gone.token)).status).toBe(404);

    const short = await invite({ role: 'operator', ttlHours: 1 });
    clock.now = () => Date.now() + 2 * 3_600_000;
    expect((await accept(short.token)).status).toBe(404);
  });

  it('only organizers manage members; the last organizer stays', async () => {
    const { orgId, organizer } = await createOrg();
    const op = await addMember(orgId, organizer, 'operator');
    const inp = await addMember(orgId, organizer, 'inputter');
    const d = (await req<OrgDetail>(`/api/orgs/${orgId}`, { as: op })).body;
    expect(d.members).toBeUndefined();
    expect(d.invites).toBeUndefined();
    expect((await setRole(orgId, op, op.userId, 'organizer')).status).toBe(403);
    expect((await req(`/api/orgs/${orgId}/invites`, { method: 'POST', as: op, json: { role: 'organizer' } })).status).toBe(403);
    expect((await req(`/api/orgs/${orgId}/members/${inp.userId}`, { method: 'DELETE', as: op })).status).toBe(403);

    expect((await setRole(orgId, organizer, organizer.userId, 'operator')).body.error).toBe('last_organizer');
    expect((await req(`/api/orgs/${orgId}/members/${organizer.userId}`, { method: 'DELETE', as: organizer })).body.error).toBe('last_organizer');
    expect((await setRole(orgId, organizer, op.userId, 'organizer')).status).toBe(200);
    expect((await setRole(orgId, op, organizer.userId, 'operator')).status).toBe(200);
    expect((await setRole(orgId, organizer, op.userId, 'operator')).status).toBe(403);
    // Leaving.
    expect((await req(`/api/orgs/${orgId}/members/${inp.userId}`, { method: 'DELETE', as: inp })).status).toBe(200);
    expect((await req(`/api/orgs/${orgId}`, { as: inp })).status).toBe(404);
  });

  it('refuses cookie requests from other origins', async () => {
    const { orgId, organizer } = await createOrg();
    const eventId = await createOrgEvent(orgId, organizer);
    for (const Origin of ['https://evil.example', 'null']) {
      const r = await req(`/api/orgs/${orgId}/events`, { method: 'POST', as: organizer, headers: { Origin }, json: { name: { primary: 'X' }, mode: '1v4' } });
      expect([r.status, r.body.error]).toEqual([403, 'bad_origin']);
      expect((await req(`/api/e/${eventId}/events`, { method: 'POST', as: organizer, headers: { Origin }, json: { events: [inc()] } })).status).toBe(403);
      const ws = await SELF.fetch(`${ORIGIN}/api/e/${eventId}/ws?session=1`, { headers: { ...authHeaders(organizer), Origin, Upgrade: 'websocket' } });
      expect(ws.status).toBe(403);
    }
  });
});

describe('roles in an event', () => {
  it('organization default, per-event override, and none', async () => {
    const { orgId, organizer } = await createOrg();
    const [e1, e2] = [await createOrgEvent(orgId, organizer), await createOrgEvent(orgId, organizer)];
    const u = await addMember(orgId, organizer, 'inputter');
    const role = async (e: string) => {
      const r = await client(e, u).get('/me');
      return r.status === 200 ? r.body.role : r.body.error;
    };
    const listed = async () => (await req<OrgDetail>(`/api/orgs/${orgId}`, { as: u })).body.events.map((e) => [e.id, e.role]);
    expect(await role(e1)).toBe('inputter');
    const r = await setEventRole(e1, organizer, u.userId, 'operator');
    expect(r.body.members.find((m) => m.id === u.userId)).toMatchObject({ orgRole: 'inputter', override: 'operator' });
    expect([await role(e1), await role(e2)]).toEqual(['operator', 'inputter']);
    await setEventRole(e1, organizer, u.userId, 'none');
    expect(await role(e1)).toBe('no_access');
    expect(await listed()).toEqual([[e2, 'inputter']]);
    // No default access, but let into one event.
    await setRole(orgId, organizer, u.userId, 'none');
    await setEventRole(e1, organizer, u.userId, 'caster');
    expect([await role(e1), await role(e2)]).toEqual(['caster', 'no_access']);
    expect(await listed()).toEqual([[e1, 'caster']]);
    await setEventRole(e1, organizer, u.userId, null);
    expect(await role(e1)).toBe('no_access');

    expect((await setEventRole(e1, u, u.userId, 'operator')).status).toBe(403);
    expect((await setEventRole(e1, organizer, organizer.userId, 'none')).status).toBe(409);
    expect((await setEventRole(e1, organizer, (await login()).userId, 'operator')).status).toBe(404);
  });

  it('staff work under their own name, with the usual permissions and claims', async () => {
    const { orgId, organizer } = await createOrg();
    const eventId = await createOrgEvent(orgId, organizer);
    await setupMatchup(eventId, organizer);
    const u = await addMember(orgId, organizer, 'inputter', 'Dwight');
    const c = client(eventId, u);
    expect((await c.append(inc())).body.error).toBe('claim_required');
    expect((await c.post('/claims', { matchupId: M })).status).toBe(200);
    const entry = (await c.append(inc())).body.entries[0];
    const actors = (await client(eventId, organizer).get('/actors')).body.actors;
    expect(actors).toContainEqual({ linkId: entry.actor, role: 'inputter', label: 'Dwight' });
    // Not a link: neither listed nor turned into one.
    const org = client(eventId, organizer);
    expect((await org.get('/links')).body.links).toEqual([]);
    expect((await org.post(`/links/${entry.actor}/reissue`)).status).toBe(404);
    expect((await org.post(`/links/${entry.actor}/revoke`)).status).toBe(404);
  });

  it('role links keep working next to logins, but there are no organizer links', async () => {
    const { orgId, organizer } = await createOrg();
    const eventId = await createOrgEvent(orgId, organizer);
    const op = await createLink(eventId, organizer, 'operator');
    expect((await client(eventId, op.token).get('/me')).body.role).toBe('operator');
    const r = await client(eventId, organizer).post('/links', { role: 'organizer', label: 'x' });
    expect([r.status, r.body.error]).toEqual([403, 'organizer_login_only']);
    // A link always acts as that link, also in a logged-in browser; a bad one never falls back to the login.
    const { Cookie } = authHeaders(organizer);
    expect((await req(`/api/e/${eventId}/me`, { token: op.token, headers: { Cookie: Cookie! } })).body.role).toBe('operator');
    expect((await req(`/api/e/${eventId}/me`, { token: 'f'.repeat(64), headers: { Cookie: Cookie! } })).status).toBe(401);
  });

  it('ignores a forged user header', async () => {
    const { orgId, organizer } = await createOrg();
    const eventId = await createOrgEvent(orgId, organizer);
    const forged = encodeURIComponent(JSON.stringify({ userId: organizer.userId, name: 'x', role: 'organizer', at: Date.now() }));
    expect((await req(`/api/e/${eventId}/me`, { headers: { 'X-Dto-User': forged } })).status).toBe(401);
    const ws = await SELF.fetch(`${ORIGIN}/api/e/${eventId}/ws`, { headers: { Upgrade: 'websocket', 'X-Dto-User': forged } });
    ws.webSocket!.accept();
    const first = new Promise((r) => ws.webSocket!.addEventListener('message', (e) => r(JSON.parse(e.data as string))));
    ws.webSocket!.send(JSON.stringify({ type: 'auth' }));
    expect(await first).toEqual({ type: 'error', error: 'unauthorized' });
  });

  it('a role change or removal reaches open sockets and claims at once', async () => {
    const { orgId, organizer } = await createOrg();
    const eventId = await createOrgEvent(orgId, organizer);
    await setupMatchup(eventId, organizer);
    const u = await addMember(orgId, organizer, 'inputter');
    await client(eventId, u).post('/claims', { matchupId: M });
    const s = await openSocket(eventId, u);
    s.send({ type: 'auth' });
    expect((await s.next('welcome')).me.role).toBe('inputter');

    await setRole(orgId, organizer, u.userId, 'operator');
    expect((await s.closed).code).toBe(4012);
    expect((await client(eventId, organizer).get('/claims')).body.claims).toHaveLength(1);
    const s2 = await openSocket(eventId, u);
    s2.send({ type: 'auth' });
    expect((await s2.next('welcome')).me.role).toBe('operator');

    await req(`/api/orgs/${orgId}/members/${u.userId}`, { method: 'DELETE', as: organizer });
    expect((await s2.closed).code).toBe(4012);
    expect((await client(eventId, organizer).get('/claims')).body.claims).toEqual([]);
    expect((await client(eventId, u).get('/me')).status).toBe(403);
    expect((await SELF.fetch(`${ORIGIN}/api/e/${eventId}/ws?session=1`, { headers: { ...authHeaders(u), Upgrade: 'websocket' } })).status).toBe(403);
  });

  it('a logged-in caster makes a read-only overlay token that ends with the role', async () => {
    const { orgId, organizer } = await createOrg();
    const eventId = await createOrgEvent(orgId, organizer);
    const u = await addMember(orgId, organizer, 'caster');
    const c = client(eventId, u);
    expect((await c.patch('/caster', { patch: { scene: 'bracket' } })).status).toBe(200);
    expect((await client(eventId, organizer).post('/caster/overlay-token')).status).toBe(403);
    const t1 = (await c.post('/caster/overlay-token')).body.token;
    const s = await openSocket(eventId);
    s.send({ type: 'auth', token: t1 });
    expect((await s.next('caster')).state.scene).toBe('bracket');
    expect((await client(eventId, t1).patch('/caster', { patch: { delayMs: 0 }, confirm: true })).status).toBe(403);
    expect((await client(eventId, t1).post('/caster/overlay-token')).status).toBe(403);

    const page = await openSocket(eventId, u);
    page.send({ type: 'auth' });
    await page.next('caster');
    const t2 = (await c.post('/caster/overlay-token')).body.token;
    expect((await s.closed).code).toBe(4001);
    expect((await client(eventId, t1).get('/me')).status).toBe(401);
    expect((await client(eventId, t2).get('/me')).body.role).toBe('caster');
    await settle();
    expect(page.ws.readyState).toBe(WebSocket.OPEN);

    // Made operator: the token must not become an operator token.
    await setEventRole(eventId, organizer, u.userId, 'operator');
    expect((await client(eventId, t2).get('/me')).status).toBe(401);
    await setEventRole(eventId, organizer, u.userId, null);
    expect((await client(eventId, t2).get('/me')).status).toBe(401);
  });

  it('admins open any event as organizer, marked in the history', async () => {
    const { orgId, organizer } = await createOrg();
    const eventId = await createOrgEvent(orgId, organizer);
    expect((await client(eventId, await adminLogin()).get('/me')).body).toMatchObject({ role: 'organizer', label: 'Admin (admin)' });
    expect((await req<OrgDetail>(`/api/orgs/${orgId}`, { admin: true })).body.org.role).toBe('organizer');
  });

  it('rehearsals stay in the organization with the same event roles; organizers can delete', async () => {
    const { orgId, organizer } = await createOrg();
    const eventId = await createOrgEvent(orgId, organizer);
    const u = await addMember(orgId, organizer, 'operator');
    await setEventRole(eventId, organizer, u.userId, 'none');
    const r = await client(eventId, organizer).post<RehearsalResponse>('/rehearsal', { copyLinks: true });
    expect(r.status).toBe(201);
    expect(r.body.organizer).toBeUndefined();
    expect(r.body.links).toEqual([]);
    expect((await client(r.body.eventId, organizer).get('/me')).body.role).toBe('organizer');
    expect((await client(r.body.eventId, u).get('/me')).body.error).toBe('no_access');

    expect((await req(`/api/e/${eventId}`, { method: 'DELETE', as: u, json: { name: 'Org Cup' } })).status).toBe(403);
    expect((await req(`/api/e/${eventId}`, { method: 'DELETE', as: organizer, json: { name: 'Org Cup' } })).body.deleted).toHaveLength(2);
    expect((await client(eventId, organizer).get('/me')).status).toBe(410);
  });
});

describe('moving older events into an organization', () => {
  it('needs the organizer link and an organizer login; then organizer links end and others stay', async () => {
    const ev = await createEvent();
    const op = await createLink(ev.eventId, ev.organizer.token, 'operator');
    const extra = await createLink(ev.eventId, ev.organizer.token, 'organizer');
    const copy = (await client(ev.eventId, ev.organizer.token).post<RehearsalResponse>('/rehearsal')).body;
    const { orgId, organizer } = await createOrg();
    const claim = (token: string | undefined, as: Login | undefined, org = orgId) =>
      req(`/api/e/${ev.eventId}/claim-org`, { method: 'POST', token, headers: as && { Cookie: authHeaders(as).Cookie!, Origin: ORIGIN }, json: { orgId: org } });

    // Before: outsiders to the event, even organizers elsewhere, get nothing.
    expect((await client(ev.eventId, organizer).get('/me')).status).toBe(403);
    expect((await claim(undefined, organizer)).status).toBe(401);
    expect((await claim(op.token, organizer)).status).toBe(403);
    expect((await claim(ev.organizer.token, undefined)).status).toBe(401);
    expect((await claim(ev.organizer.token, await addMember(orgId, organizer, 'operator'))).status).toBe(403);
    expect((await claim(ev.organizer.token, await login())).status).toBe(404);

    const s = await openSocket(ev.eventId);
    s.send({ type: 'auth', token: ev.organizer.token });
    await s.next('welcome');
    expect((await claim(ev.organizer.token, organizer)).status).toBe(200);
    expect((await s.closed).code).toBe(4001);
    for (const t of [ev.organizer.token, extra.token]) expect((await client(ev.eventId, t).get('/me')).status).toBe(401);
    expect((await client(copy.eventId, copy.organizer!.token).get('/me')).status).toBe(401);
    expect((await client(ev.eventId, op.token).get('/me')).status).toBe(200);
    for (const id of [ev.eventId, copy.eventId]) expect((await client(id, organizer).get('/me')).body.role).toBe('organizer');
    expect((await client(ev.eventId, organizer).post(`/links/${extra.link.id}/reissue`)).status).toBe(403);

    // Repeating it is fine; another organization can't take it.
    expect((await claim(undefined, organizer)).status).toBe(200);
    const other = await createOrg();
    expect((await claim(undefined, other.organizer, other.orgId)).status).toBe(401);
    const steal = await req(`/api/admin/events/${ev.eventId}/org`, { method: 'PUT', admin: true, json: { orgId: other.orgId } });
    expect([steal.status, steal.body.error]).toEqual([409, 'already_in_org']);
  });

  it('the admin can assign one', async () => {
    const ev = await createEvent();
    const { orgId, organizer } = await createOrg();
    const assign = (as: Login, org = orgId, id = ev.eventId) => req(`/api/admin/events/${id}/org`, { method: 'PUT', as, json: { orgId: org } });
    expect((await assign(organizer)).status).toBe(403);
    const admin = await adminLogin();
    expect((await assign(admin, 'nope')).body.error).toBe('unknown_org');
    expect((await assign(admin, orgId, '0'.repeat(32))).body.error).toBe('unknown_event');
    expect((await assign(admin)).status).toBe(200);
    expect((await client(ev.eventId, organizer).get('/me')).body.role).toBe('organizer');
    expect((await client(ev.eventId, ev.organizer.token).get('/me')).status).toBe(401);
    const row = (await req('/api/admin/events', { as: admin })).body.events.find((e: { id: string }) => e.id === ev.eventId);
    expect(row.orgId).toBe(orgId);
  });
});
