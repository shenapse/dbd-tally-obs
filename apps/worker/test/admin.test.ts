import { describe, expect, it } from 'vitest';
import { ADMIN_KEY, client, createEvent, req } from './helpers';

describe('admin', () => {
  it('requires ADMIN_KEY', async () => {
    const body = { name: { primary: 'X' }, mode: '1v4' };
    expect((await req('/api/admin/events', { method: 'POST', json: body })).status).toBe(401);
    expect((await req('/api/admin/events', { method: 'POST', json: body, token: 'wrong' })).status).toBe(401);
    expect((await req('/api/admin/events', { token: 'wrong' })).status).toBe(401);
  });

  it('validates the body', async () => {
    const r = await req('/api/admin/events', { method: 'POST', token: ADMIN_KEY, json: { name: { primary: '' }, mode: '2v2' } });
    expect(r.status).toBe(400);
  });

  it('creates an event with a working organizer token and lists it', async () => {
    const { eventId, organizer } = await createEvent('1v1');
    expect(eventId).toMatch(/^[a-f0-9]{32}$/);
    expect(organizer.token).toMatch(/^[a-f0-9]{64}$/);

    const c = client(eventId, organizer.token);
    const me = await c.get('/me');
    expect(me.status).toBe(200);
    expect(me.body).toEqual({ eventId, linkId: organizer.linkId, role: 'organizer', label: 'Organizer', expiresAt: null });

    const log = await c.get('/log?after=0');
    expect(log.body.reset).toBe(false);
    expect(log.body.cursor).toBe(1);
    expect(log.body.entries).toHaveLength(1);
    expect(log.body.entries[0]).toMatchObject({
      seq: 1,
      actor: organizer.linkId,
      type: 'config.set',
      payload: { name: { primary: 'Test Cup' }, mode: '1v1' },
    });
    expect(typeof log.body.serverNow).toBe('number');

    const snap = await c.get('/snapshot');
    expect(snap.body.state.config.mode).toBe('1v1');
    expect(snap.body.cursor).toBe(1);

    const list = await req('/api/admin/events', { token: ADMIN_KEY });
    expect(list.status).toBe(200);
    expect(list.body.events).toContainEqual(expect.objectContaining({ id: eventId, name: 'Test Cup', mode: '1v1', sandbox: false }));
  });

  it('404s unknown or malformed events and 401s bad tokens', async () => {
    const { eventId } = await createEvent();
    expect((await req(`/api/e/${'0'.repeat(32)}/me`, { token: 'a'.repeat(64) })).status).toBe(404);
    expect((await req('/api/e/not-an-id/me', { token: 'a'.repeat(64) })).status).toBe(404);
    expect((await req(`/api/e/${eventId}/me`)).status).toBe(401);
    expect((await req(`/api/e/${eventId}/me`, { token: 'a'.repeat(64) })).status).toBe(401);
  });

  it('allows cross-origin GETs on the event API', async () => {
    const { eventId, organizer } = await createEvent();
    const pre = await req(`/api/e/${eventId}/log`, {
      method: 'OPTIONS',
      headers: { Origin: 'https://elsewhere.example', 'Access-Control-Request-Method': 'GET' },
    });
    expect(pre.status).toBe(204);
    const { SELF } = await import('cloudflare:test');
    const res = await SELF.fetch(`https://tally.test/api/e/${eventId}/me`, {
      headers: { Authorization: `Bearer ${organizer.token}`, Origin: 'https://elsewhere.example' },
    });
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*');
    await res.text();
  });
});
