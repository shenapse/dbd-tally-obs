import { describe, expect, it } from 'vitest';
import { client, createEvent, createLink } from './helpers';

describe('links', () => {
  it('organizer creates staff and caster links with role defaults', async () => {
    const { eventId, organizer } = await createEvent();
    const org = client(eventId, organizer.token);
    const op = await createLink(eventId, organizer.token, 'operator');
    const inp = await createLink(eventId, organizer.token, 'inputter');
    const cas = await createLink(eventId, organizer.token, 'caster');
    const apiK = await createLink(eventId, organizer.token, 'api', 120_000);
    expect(op.link).toMatchObject({ role: 'operator', delayMs: 0, revoked: false });
    expect(cas.link.delayMs).toBe(60_000);
    expect(apiK.link.delayMs).toBe(120_000);

    for (const [l, role] of [
      [op, 'operator'],
      [inp, 'inputter'],
      [cas, 'caster'],
      [apiK, 'api'],
    ] as const) {
      const me = await client(eventId, l.token).get('/me');
      expect(me.status).toBe(200);
      expect(me.body.role).toBe(role);
    }

    const caster = await client(eventId, cas.token).get('/caster');
    expect(caster.body.state).toMatchObject({ delayMs: 60_000, mode: 'follow', scene: 'scoreboard' });

    const list = await org.get('/links');
    expect(list.body.links.map((l: { role: string }) => l.role).sort()).toEqual(['api', 'caster', 'inputter', 'operator', 'organizer']);
    expect(JSON.stringify(list.body)).not.toContain(cas.token);
  });

  it('only the organizer manages links', async () => {
    const { eventId, organizer } = await createEvent();
    const op = await createLink(eventId, organizer.token, 'operator');
    const o = client(eventId, op.token);
    expect((await o.get('/links')).status).toBe(403);
    expect((await o.post('/links', { role: 'inputter', label: 'x' })).status).toBe(403);
    expect((await client(eventId, organizer.token).post('/links', { role: 'nobody', label: 'x' })).status).toBe(400);
  });

  it('revoked and reissued tokens stop working', async () => {
    const { eventId, organizer } = await createEvent();
    const org = client(eventId, organizer.token);
    const inp = await createLink(eventId, organizer.token, 'inputter');
    const cas = await createLink(eventId, organizer.token, 'caster');

    const rv = await org.post(`/links/${inp.link.id}/revoke`);
    expect(rv.status).toBe(200);
    expect(rv.body.link.revoked).toBe(true);
    expect((await client(eventId, inp.token).get('/me')).status).toBe(401);

    const ri = await org.post(`/links/${cas.link.id}/reissue`);
    expect(ri.status).toBe(200);
    expect(ri.body.link.id).toBe(cas.link.id);
    expect(ri.body.token).not.toBe(cas.token);
    expect((await client(eventId, cas.token).get('/me')).status).toBe(401);
    const me = await client(eventId, ri.body.token).get('/me');
    expect(me.status).toBe(200);
    expect(me.body.linkId).toBe(cas.link.id);

    expect((await org.post(`/links/${organizer.linkId}/revoke`)).status).toBe(409);
    expect((await org.post('/links/nope/revoke')).status).toBe(404);
  });
});
