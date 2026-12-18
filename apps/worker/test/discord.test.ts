import { runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import type { DiscordSendResponse, DiscordStatus, ExportFile, PrivateInfo, RehearsalResponse } from '@dto/core';
import type { EventRoom } from '../src/eventRoom';
import { ADMIN_KEY, M, client, createEvent, createLink, openSocket, req, room, setupMatchup } from './helpers';

const HOOK = `https://discord.com/api/webhooks/123456789012345678/${'tok_EN-1'.repeat(8)}`;
const U1 = '111111111111111111';
const U2 = '222222222222222222';
const R1 = '333333333333333333';

interface Call {
  url: string;
  method: string;
  body: any;
}

/** Replace the room's outbound Discord requests with `reply`; returns the recorded calls. */
async function fakeDiscord(eventId: string, reply: (c: Call, n: number) => Response = () => Response.json({ id: 'msg1' })) {
  const calls: Call[] = [];
  await runInDurableObject(room(eventId), (inst: EventRoom) => {
    inst.discordFetch = async (url, init) => {
      const c = { url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : null };
      calls.push(c);
      if (c.method === 'GET') return Response.json({ id: '123456789012345678', name: 'Matchup calls', channel_id: '999999999999999999', token: 'secret' });
      return reply(c, calls.filter((x) => x.method === 'POST').length);
    };
    inst.discordSleep = async () => {};
  });
  return calls;
}

async function setup() {
  const ev = await createEvent();
  await setupMatchup(ev.eventId, ev.organizer.token);
  const make = async (role: 'operator' | 'inputter' | 'caster' | 'api') => {
    const l = await createLink(ev.eventId, ev.organizer.token, role, role === 'caster' || role === 'api' ? 0 : undefined);
    return { ...client(ev.eventId, l.token), token: l.token, id: l.link.id };
  };
  return {
    ...ev,
    org: client(ev.eventId, ev.organizer.token),
    op: await make('operator'),
    inp: await make('inputter'),
    cas: await make('caster'),
  };
}

const put = <T = any>(eventId: string, token: string, path: string, json: unknown) =>
  req<T>(`/api/e/${eventId}${path}`, { method: 'PUT', token, json });

const call = (extra: object = {}) => ({ matchupId: M, callKey: 'call', label: 'Matchup call', content: 'Team A vs Team B at 19:30', ...extra });

describe('discord', () => {
  it('connects a webhook (organizer/operator), checked with Discord, and never returns the URL', async () => {
    const s = await setup();
    const calls = await fakeDiscord(s.eventId);
    expect((await s.org.get<DiscordStatus>('/discord')).body).toEqual({ connected: false, sends: [] });

    expect((await put(s.eventId, s.inp.token, '/discord/webhook', { url: HOOK })).status).toBe(403);
    expect((await put(s.eventId, s.cas.token, '/discord/webhook', { url: HOOK })).status).toBe(403);
    const bad = await put(s.eventId, s.op.token, '/discord/webhook', { url: 'https://example.com/api/webhooks/1/2' });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe('invalid_webhook');

    const ok = await put<DiscordStatus>(s.eventId, s.op.token, '/discord/webhook', { url: HOOK });
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ connected: true, webhookName: 'Matchup calls', channelId: '999999999999999999', sends: [] });
    expect(calls).toEqual([{ url: HOOK, method: 'GET', body: null }]);

    // The URL appears nowhere a client can read it.
    const inpView = await s.inp.get('/discord');
    expect(inpView.body.connected).toBe(true);
    for (const r of [inpView, await s.org.get('/private'), await s.org.get('/export'), await s.org.get('/snapshot')]) {
      expect(JSON.stringify(r.body)).not.toContain('tok_EN');
    }
    expect((await s.cas.get('/discord')).status).toBe(403);

    // Discord rejects the webhook: nothing is stored.
    await runInDurableObject(room(s.eventId), (inst: EventRoom) => {
      inst.discordFetch = async () => new Response('{"message": "Unknown Webhook"}', { status: 404 });
    });
    const gone = await put(s.eventId, s.organizer.token, '/discord/webhook', { url: HOOK.replace('8/', '9/') });
    expect(gone.status).toBe(422);
    expect(gone.body.error).toBe('invalid_webhook');
    expect((await s.org.get('/discord')).body.connected).toBe(true);

    const off = await put<DiscordStatus>(s.eventId, s.organizer.token, '/discord/webhook', { url: null });
    expect(off.body.connected).toBe(false);
  });

  it('stores mentions per team (organizer/operator) in the private notes', async () => {
    const s = await setup();
    const mentions = [{ kind: 'role', id: R1 }, { kind: 'user', id: U1 }];
    expect((await put(s.eventId, s.inp.token, '/private/teams/ta', { mentions })).status).toBe(403);
    const ok = await put<PrivateInfo>(s.eventId, s.op.token, '/private/teams/ta', { mentions });
    expect(ok.status).toBe(200);
    expect(ok.body.teams).toEqual({ ta: { mentions } });
    expect((await s.inp.get('/private')).body.teams).toEqual({ ta: { mentions } });
    expect((await put(s.eventId, s.op.token, '/private/teams/zz', { mentions })).body.error).toBe('unknown_team');
    expect((await put(s.eventId, s.op.token, '/private/teams/ta', { mentions: [{ kind: 'user', id: '12' }] })).status).toBe(400);
    expect((await put(s.eventId, s.op.token, '/private/teams/ta', { mentions: [], x: 1 })).status).toBe(400);
    // Empty list removes the entry.
    expect((await put<PrivateInfo>(s.eventId, s.op.token, '/private/teams/ta', { mentions: [] })).body.teams).toEqual({});
    expect((await s.cas.get('/private')).status).toBe(403);
  });

  it('sends a call with both teams mentioned, pinging only them', async () => {
    const s = await setup();
    const calls = await fakeDiscord(s.eventId);
    await put(s.eventId, s.op.token, '/private/teams/ta', { mentions: [{ kind: 'role', id: R1 }] });
    await put(s.eventId, s.op.token, '/private/teams/tb', { mentions: [{ kind: 'user', id: U1 }, { kind: 'user', id: U2 }] });

    const notYet = await s.op.post('/discord/send', call());
    expect(notYet.status).toBe(409);
    expect(notYet.body.error).toBe('discord_not_connected');
    await put(s.eventId, s.op.token, '/discord/webhook', { url: HOOK });

    const sock = await openSocket(s.eventId);
    sock.send({ type: 'auth', token: s.inp.token });
    await sock.next('discord', (m) => m.connected && m.sends.length === 0);
    const r = await s.op.post<DiscordSendResponse>('/discord/send', call({ content: 'Call @everyone <@555555555555555555>' }));
    expect(r.status).toBe(200);
    expect(r.body.send).toMatchObject({ actor: s.op.id, matchupId: M, callKey: 'call', label: 'Matchup call', messageId: 'msg1' });
    expect(r.body.status.sends).toEqual([r.body.send]);
    const post = calls.find((c) => c.method === 'POST')!;
    expect(post.url).toBe(`${HOOK}?wait=true`);
    expect(post.body).toEqual({
      content: `<@&${R1}> <@${U1}> <@${U2}>\nCall @everyone <@555555555555555555>`,
      allowed_mentions: { parse: [], users: [U1, U2], roles: [R1] },
    });
    // Staff sockets hear about it.
    const pushed = await sock.next('discord');
    expect(pushed.sends).toEqual([r.body.send]);
    sock.ws.close();

    // Same call again needs resend; another call key does not.
    const again = await s.op.post('/discord/send', call());
    expect(again.status).toBe(409);
    expect(again.body.error).toBe('already_sent');
    expect((await s.op.post('/discord/send', call({ resend: true }))).status).toBe(200);
    expect((await s.op.post('/discord/send', call({ callKey: 'call:g0' }))).status).toBe(200);
    expect((await s.op.get<DiscordStatus>('/discord')).body.sends).toHaveLength(3);
  });

  it('lets inputters send only for the matchup they hold, and never casters', async () => {
    const s = await setup();
    await fakeDiscord(s.eventId);
    await put(s.eventId, s.organizer.token, '/discord/webhook', { url: HOOK });
    expect((await s.inp.post('/discord/send', call())).body.error).toBe('claim_required');
    expect((await s.cas.post('/discord/send', call())).status).toBe(403);
    await s.inp.post('/claims', { matchupId: M });
    expect((await s.inp.post('/discord/send', call())).status).toBe(200);
    expect((await s.op.post('/discord/send', call({ matchupId: 'zz' }))).body.error).toBe('unknown_matchup');
  });

  it('refuses messages over 2000 characters with the mentions', async () => {
    const s = await setup();
    await fakeDiscord(s.eventId);
    await put(s.eventId, s.organizer.token, '/discord/webhook', { url: HOOK });
    await put(s.eventId, s.op.token, '/private/teams/ta', { mentions: [{ kind: 'user', id: U1 }] });
    const room = 2000 - `<@${U1}>\n`.length;
    expect((await s.op.post('/discord/send', call({ content: 'x'.repeat(room + 1) }))).body.error).toBe('too_long');
    expect((await s.op.post('/discord/send', call({ content: 'x'.repeat(room) }))).status).toBe(200);
  });

  it('waits out short Discord rate limits and hands long ones back', async () => {
    const s = await setup();
    let limit = 0.5;
    await fakeDiscord(s.eventId, (_c, n) => (n % 2 === 1 ? Response.json({ retry_after: limit }, { status: 429 }) : Response.json({ id: `m${n}` })));
    await put(s.eventId, s.organizer.token, '/discord/webhook', { url: HOOK });
    const short = await s.op.post('/discord/send', call());
    expect(short.status).toBe(200);
    limit = 12.3;
    const long = await s.op.post('/discord/send', call({ callKey: 'b' }));
    expect(long.status).toBe(429);
    expect(long.body).toEqual({ error: 'discord_rate_limited', message: '12300' });
    expect((await s.op.get<DiscordStatus>('/discord')).body.sends).toHaveLength(1);
  });

  it('reports Discord errors without recording a send', async () => {
    const s = await setup();
    await fakeDiscord(s.eventId, () => new Response('{"message":"Unknown Webhook"}', { status: 404 }));
    await put(s.eventId, s.organizer.token, '/discord/webhook', { url: HOOK });
    const r = await s.op.post('/discord/send', call());
    expect(r.status).toBe(502);
    expect(r.body.error).toBe('discord_error');
    expect(r.body.message).toContain('404');
    expect((await s.op.get<DiscordStatus>('/discord')).body.sends).toEqual([]);
  });

  it('rehearsal copies keep team mentions but not the webhook, and never ping', async () => {
    const s = await setup();
    await fakeDiscord(s.eventId);
    await put(s.eventId, s.organizer.token, '/discord/webhook', { url: HOOK });
    await put(s.eventId, s.op.token, '/private/teams/ta', { mentions: [{ kind: 'user', id: U1 }] });

    const reh = await s.org.post<RehearsalResponse>('/rehearsal', {});
    expect(reh.status).toBe(201);
    const sb = client(reh.body.eventId, reh.body.organizer.token);
    expect((await sb.get('/private')).body.teams).toEqual({ ta: { mentions: [{ kind: 'user', id: U1 }] } });
    expect((await sb.get('/discord')).body).toEqual({ connected: false, sends: [] });

    const calls = await fakeDiscord(reh.body.eventId);
    await put(reh.body.eventId, reh.body.organizer.token, '/discord/webhook', { url: HOOK });
    const r = await sb.post<DiscordSendResponse>('/discord/send', call());
    expect(r.status).toBe(200);
    expect(r.body.send.rehearsal).toBe(true);
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({
      content: `[REHEARSAL] <@${U1}>\nTeam A vs Team B at 19:30`,
      allowed_mentions: { parse: [] },
    });
  });

  it('exports and imports team mentions, never the webhook or sends', async () => {
    const s = await setup();
    await fakeDiscord(s.eventId);
    await put(s.eventId, s.organizer.token, '/discord/webhook', { url: HOOK });
    await put(s.eventId, s.op.token, '/private/teams/tb', { mentions: [{ kind: 'role', id: R1 }] });
    await s.op.post('/discord/send', call());
    const file = (await s.org.get<ExportFile>('/export')).body;
    expect(file.private?.teams).toEqual({ tb: { mentions: [{ kind: 'role', id: R1 }] } });
    const text = JSON.stringify(file);
    expect(text).not.toContain('tok_EN');
    expect(text).not.toContain('msg1');

    const imp = await req('/api/admin/import', { method: 'POST', token: ADMIN_KEY, json: { file } });
    expect(imp.status).toBe(201);
    const c = client(imp.body.eventId, imp.body.organizer.token);
    expect((await c.get('/private')).body.teams).toEqual({ tb: { mentions: [{ kind: 'role', id: R1 }] } });
    expect((await c.get('/discord')).body).toEqual({ connected: false, sends: [] });
  });
});
