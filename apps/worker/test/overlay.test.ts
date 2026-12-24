import { runDurableObjectAlarm } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { M, advanceClock, client, createEvent, createLink, openSocket, room, settle, setupMatchup } from './helpers';

const declare = { type: 'game.declareWinner', payload: { matchupId: M, game: 0, winner: 'a' } } as const;

async function setup(delayMs: number) {
  const { eventId, organizer } = await createEvent();
  await setupMatchup(eventId, organizer.token);
  const { token, link } = await createLink(eventId, organizer.token, 'caster', delayMs);
  const caster = client(eventId, token);
  await caster.patch('/caster', { patch: { matchupId: M, lang: 'ja' } });
  return { eventId, org: client(eventId, organizer.token), organizer, caster, token, link };
}

describe('overlay data', () => {
  it('follows the caster and never shows anything newer than the delay', async () => {
    const { eventId, org, caster } = await setup(60_000);
    expect((await caster.get('/overlay')).body.matchup).toBeNull();
    await advanceClock(eventId, 61_000);
    await org.append(declare);
    const d = (await caster.get('/overlay')).body;
    expect(d).toMatchObject({ lang: 'ja', delayMs: 60_000, caster: { visible: true }, matchup: { id: M, a: { name: 'Team A', score: 0 } } });
    expect(d.matchups[0].a.score).toBe(0);
    await advanceClock(eventId, 61_000);
    expect((await caster.get('/overlay')).body.matchup.a.score).toBe(1);
  });

  it('api keys pick a matchup and keep their minimum delay', async () => {
    const { eventId, organizer, org } = await setup(0);
    const key = client(eventId, (await createLink(eventId, organizer.token, 'api', 60_000)).token);
    await advanceClock(eventId, 61_000);
    await org.append(declare);
    const d = (await key.get('/overlay?delay=0')).body;
    expect(d).toMatchObject({ caster: null, matchup: null, matchups: [{ id: M }] });
    expect((await key.get(`/overlay?matchup=${M}&delay=0`)).body.matchup.a.score).toBe(0);
    expect((await key.get('/overlay?lang=fr')).status).toBe(400);
  });

  it('socket view: complete data at once, on caster changes and when an entry crosses the delay', async () => {
    const { eventId, org, caster, token } = await setup(60_000);
    await advanceClock(eventId, 61_000);
    const s = await openSocket(eventId);
    s.send({ type: 'auth', token, view: 'overlay' });
    expect((await s.next('overlay')).matchup!.a.score).toBe(0);

    await caster.patch('/caster', { patch: { visible: false } });
    expect((await s.next('overlay')).caster!.visible).toBe(false);

    await org.append(declare);
    await settle();
    const before = s.messages.length;
    await advanceClock(eventId, 61_000);
    await runDurableObjectAlarm(room(eventId));
    expect((await s.next('overlay')).matchup!.a.score).toBe(1);
    expect(s.messages.length).toBe(before + 1);
    expect(s.messages.some((m) => m.type === 'log' || m.type === 'caster')).toBe(false);
  });

  it('rejects a bad socket selection', async () => {
    const { eventId, token } = await setup(0);
    const s = await openSocket(eventId);
    s.send({ type: 'auth', token, view: 'overlay', lang: 'fr' });
    expect((await s.next('error')).error).toBe('invalid_message');
  });

  it('a caster link makes a read-only token next to its own; reissue and revoke end it', async () => {
    const { eventId, org, caster, token, link } = await setup(0);
    const t1 = (await caster.post('/caster/overlay-token')).body.token;
    const ro = client(eventId, t1);
    expect((await ro.get('/overlay')).body.matchup.id).toBe(M);
    expect((await ro.patch('/caster', { patch: { visible: false } })).status).toBe(403);
    expect((await ro.post('/caster/overlay-token')).status).toBe(403);
    expect((await caster.get('/me')).status).toBe(200);

    const page = await openSocket(eventId);
    page.send({ type: 'auth', token });
    await page.next('caster');
    const s = await openSocket(eventId);
    s.send({ type: 'auth', token: t1, view: 'overlay' });
    await s.next('overlay');
    const t2 = (await caster.post('/caster/overlay-token')).body.token;
    expect((await s.closed).code).toBe(4001);
    await settle();
    expect(page.ws.readyState).toBe(WebSocket.OPEN);
    expect((await ro.get('/me')).status).toBe(401);

    await org.post(`/links/${link.id}/reissue`);
    expect((await client(eventId, t2).get('/me')).status).toBe(401);
    const fresh = (await org.post(`/links/${link.id}/reissue`)).body.token;
    const t3 = (await client(eventId, fresh).post('/caster/overlay-token')).body.token;
    await org.post(`/links/${link.id}/revoke`);
    expect((await client(eventId, t3).get('/me')).status).toBe(401);
  });
});
