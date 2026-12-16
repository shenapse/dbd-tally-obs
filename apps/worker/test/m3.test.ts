import { SELF, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { defaultLayout, type CreateEventResponse, type ExportFile, type RehearsalResponse } from '@dto/core';
import type { EventRoom } from '../src/eventRoom';
import { ADMIN_KEY, ORIGIN, client, createEvent, createLink, openSocket, req, room } from './helpers';

describe('caster layout', () => {
  it('defaults, accepts a full layout without confirm, validates', async () => {
    const { eventId, organizer } = await createEvent();
    const cas = await createLink(eventId, organizer.token, 'caster', 30_000);
    const c = client(eventId, cas.token);
    expect((await c.get('/caster')).body.state.layout).toEqual(defaultLayout());

    const layout = { anchor: 'bottom-right', offsetX: 400, offsetY: 0, scale: 150 };
    const r = await c.patch('/caster', { patch: { layout } });
    expect(r.status).toBe(200);
    expect(r.body.state).toMatchObject({ layout, delayMs: 30_000 });
    expect((await c.get('/caster')).body.state.layout).toEqual(layout);

    for (const bad of [
      { ...layout, scale: 151 },
      { ...layout, offsetX: -1 },
      { ...layout, offsetY: 1.5 },
      { ...layout, anchor: 'middle' },
      { anchor: 'top-left' },
      { ...layout, extra: 1 },
    ]) {
      const b = await c.patch('/caster', { patch: { layout: bad } });
      expect(b.status).toBe(400);
      expect(b.body.error).toBe('invalid_request');
    }
  });

  it('fills the default layout into caster states stored before it existed', async () => {
    const { eventId, organizer } = await createEvent();
    const cas = await createLink(eventId, organizer.token, 'caster', 5_000);
    await runInDurableObject(room(eventId), (inst: EventRoom, state) => {
      const old = { matchupId: null, focusId: null, scene: 'bracket', lang: 'ja', visible: true, delayMs: 5_000, mode: 'follow', holdCursor: 0 };
      state.storage.sql.exec('UPDATE caster_state SET json = ? WHERE link_id = ?', JSON.stringify(old), cas.link.id);
      (inst as unknown as { casterCache: Map<string, unknown> }).casterCache.clear();
    });
    const st = (await client(eventId, cas.token).get('/caster')).body.state;
    expect(st).toMatchObject({ scene: 'bracket', lang: 'ja', delayMs: 5_000, layout: defaultLayout() });
  });
});

describe('me.expiresAt', () => {
  it('is null for normal events and the expiry for rehearsals and sandbox imports (HTTP and WS)', async () => {
    const { eventId, organizer } = await createEvent();
    expect((await client(eventId, organizer.token).get('/me')).body.expiresAt).toBeNull();

    const reh = await client(eventId, organizer.token).post<RehearsalResponse>('/rehearsal', { ttlHours: 2 });
    expect(reh.status).toBe(201);
    const me = await client(reh.body.eventId, reh.body.organizer.token).get('/me');
    expect(me.body.expiresAt).toBe(reh.body.expiresAt);

    const s = await openSocket(reh.body.eventId);
    s.send({ type: 'auth', token: reh.body.organizer.token });
    expect((await s.next('welcome')).me.expiresAt).toBe(reh.body.expiresAt);
    s.ws.close(1000);

    const res = await SELF.fetch(`${ORIGIN}/api/e/${eventId}/export`, { headers: { Authorization: `Bearer ${organizer.token}` } });
    const file = (await res.json()) as ExportFile;
    for (const sandbox of [true, false]) {
      const imp = await req<CreateEventResponse>('/api/admin/import', { method: 'POST', token: ADMIN_KEY, json: { file, sandbox, ttlHours: 4 } });
      expect(imp.status).toBe(201);
      const list = await req('/api/admin/events', { token: ADMIN_KEY });
      const row = list.body.events.find((e: { id: string }) => e.id === imp.body.eventId);
      const m = await client(imp.body.eventId, imp.body.organizer.token).get('/me');
      expect(m.body.expiresAt).toBe(row.expiresAt);
      if (sandbox) expect(m.body.expiresAt).toBeGreaterThan(Date.now() + 3.9 * 3_600_000);
      else expect(m.body.expiresAt).toBeNull();
    }
  });
});

describe('LinkInfo.imported', () => {
  it('marks links recreated by an import, also after reissue', async () => {
    const { eventId, organizer } = await createEvent();
    const op = await createLink(eventId, organizer.token, 'operator');
    expect(op.link.imported).toBeUndefined();
    const res = await SELF.fetch(`${ORIGIN}/api/e/${eventId}/export`, { headers: { Authorization: `Bearer ${organizer.token}` } });
    const file = (await res.json()) as ExportFile;
    const imp = await req<CreateEventResponse>('/api/admin/import', { method: 'POST', token: ADMIN_KEY, json: { file } });
    const org = client(imp.body.eventId, imp.body.organizer.token);

    const links = (await org.get('/links')).body.links as { id: string; imported?: boolean; revoked: boolean }[];
    expect(links.find((l) => l.id === op.link.id)).toMatchObject({ imported: true, revoked: true });
    expect(links.find((l) => l.id === organizer.linkId)).toMatchObject({ imported: true, revoked: true });
    expect(links.find((l) => l.id === imp.body.organizer.linkId)!.imported).toBeUndefined();

    const ri = await org.post(`/links/${op.link.id}/reissue`);
    expect(ri.body.link).toMatchObject({ id: op.link.id, imported: true, revoked: false });
    const fresh = await createLink(imp.body.eventId, imp.body.organizer.token, 'inputter');
    expect(fresh.link.imported).toBeUndefined();
  });
});

describe('hardening', () => {
  it('sets security headers on API responses', async () => {
    const { eventId, organizer } = await createEvent();
    for (const [path, auth] of [
      [`/api/e/${eventId}/me`, organizer.token],
      [`/api/e/${eventId}/me`, 'bad'],
      ['/api/admin/events', ADMIN_KEY],
      ['/api/nope', undefined],
    ] as const) {
      const res = await SELF.fetch(`${ORIGIN}${path}`, { headers: auth ? { Authorization: `Bearer ${auth}` } : {} });
      expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
      expect(res.headers.get('Referrer-Policy')).toBe('no-referrer');
      expect(res.headers.get('Cache-Control')).toBe('no-store');
      expect(res.headers.get('Content-Type')).toMatch(/^application\/json/);
      await res.text();
    }
    const doc = await SELF.fetch(`${ORIGIN}/api/openapi.json`);
    expect(doc.headers.get('Cache-Control')).toBe('public, max-age=300');
    expect(doc.headers.get('X-Content-Type-Options')).toBe('nosniff');
    await doc.text();
  });

  it('caps JSON request bodies with 413 payload_too_large', async () => {
    const { eventId, organizer } = await createEvent();
    const big = 'x'.repeat(20_000);
    const admin = await req('/api/admin/events', { method: 'POST', token: ADMIN_KEY, json: { name: { primary: big }, mode: '1v4' } });
    expect(admin.status).toBe(413);
    expect(admin.body).toEqual({ error: 'payload_too_large' });
    const org = client(eventId, organizer.token);
    for (const [path, body] of [
      ['/claims', { matchupId: big }],
      ['/links', { role: 'operator', label: big }],
      ['/rehearsal', { name: { primary: 'x'.repeat(70_000) } }],
    ] as const) {
      const r = await org.post(path, body);
      expect(r.status).toBe(413);
      expect(r.body.error).toBe('payload_too_large');
    }
    const cas = await createLink(eventId, organizer.token, 'caster');
    expect((await client(eventId, cas.token).patch('/caster', { patch: { matchupId: big } })).status).toBe(413);
    // Events batches allow up to 1 MB.
    expect((await org.post('/events', { events: [], pad: 'x'.repeat(1_100_000) })).status).toBe(413);
    // Malformed JSON stays a 400.
    const raw = await req(`/api/e/${eventId}/claims`, { method: 'POST', token: organizer.token, body: '{nope' });
    expect(raw.status).toBe(400);
    expect(raw.body).toEqual({ error: 'invalid_json' });
  });
});

describe('room schema migration', () => {
  it('adds links.imported to rooms created before it existed', async () => {
    const { evictDurableObject } = await import('cloudflare:test');
    const { eventId, organizer } = await createEvent();
    await runInDurableObject(room(eventId), (_inst, state) => {
      state.storage.sql.exec('ALTER TABLE links DROP COLUMN imported');
    });
    await evictDurableObject(room(eventId));
    const links = await client(eventId, organizer.token).get('/links');
    expect(links.status).toBe(200);
    expect(links.body.links[0]).toMatchObject({ id: organizer.linkId, revoked: false });
    expect(links.body.links[0].imported).toBeUndefined();
    expect((await createLink(eventId, organizer.token, 'operator')).link.role).toBe('operator');
  });

  it('answers malformed path segments with JSON 404', async () => {
    const { eventId, organizer } = await createEvent();
    const r = await client(eventId, organizer.token).del('/claims/%E0%A4%A');
    expect(r.status).toBe(404);
    expect(r.body).toEqual({ error: 'not_found' });
  });
});
