import { describe, expect, it } from 'vitest';
import { ADMIN_ORGANIZER_LABEL, type CreateLinkResponse } from '@dto/core';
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

describe('admin organizer link', () => {
  const issue = (id: string, token: string | undefined = ADMIN_KEY) =>
    req<CreateLinkResponse & { error?: string }>(`/api/admin/events/${id}/organizer-link`, { method: 'POST', token });

  it('adds a new organizer link that works alongside the existing one', async () => {
    const ev = await createEvent();
    const r = await issue(ev.eventId);
    expect(r.status).toBe(201);
    expect(r.body.token).toMatch(/^[a-f0-9]{64}$/);
    expect(r.body.link).toMatchObject({ role: 'organizer', label: ADMIN_ORGANIZER_LABEL, revoked: false });
    expect(r.body.link.id).not.toBe(ev.organizer.linkId);

    const me = await client(ev.eventId, r.body.token).get('/me');
    expect(me.body).toMatchObject({ linkId: r.body.link.id, role: 'organizer', label: ADMIN_ORGANIZER_LABEL });
    expect((await client(ev.eventId, ev.organizer.token).get('/me')).status).toBe(200);

    // The organizer sees it and can revoke it.
    const org = client(ev.eventId, ev.organizer.token);
    const links = await org.get('/links');
    expect(links.body.links).toContainEqual(expect.objectContaining({ id: r.body.link.id, role: 'organizer' }));
    expect((await org.post(`/links/${r.body.link.id}/revoke`, {})).status).toBe(200);
    expect((await client(ev.eventId, r.body.token).get('/me')).status).toBe(401);
  });

  it('needs the admin key, a known event, and refuses deleted events', async () => {
    const ev = await createEvent();
    expect((await issue(ev.eventId, '')).status).toBe(401);
    expect((await issue(ev.eventId, 'wrong')).status).toBe(401);
    expect((await issue('0'.repeat(32))).status).toBe(404);
    expect((await issue('not-an-id')).status).toBe(404);

    expect((await req(`/api/admin/events/${ev.eventId}`, { method: 'DELETE', token: ADMIN_KEY })).status).toBe(200);
    const r = await issue(ev.eventId);
    expect(r.status).toBe(410);
    expect(r.body.error).toBe('deleted');
  });
});
