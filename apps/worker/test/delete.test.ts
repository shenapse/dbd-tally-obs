import { createExecutionContext, createScheduledController, env, runInDurableObject, waitOnExecutionContext } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { DELETE_GRACE_MS, type AdminActivityResponse, type RegistryEntry, type RehearsalResponse } from '@dto/core';
import worker from '../src/index';
import { ADMIN_KEY, client, createEvent, createLink, inc, openSocket, req, room, setupMatchup } from './helpers';

const admin = {
  list: () => req<{ events: RegistryEntry[] }>('/api/admin/events', { token: ADMIN_KEY }),
  del: (id: string) => req(`/api/admin/events/${id}`, { method: 'DELETE', token: ADMIN_KEY }),
  restore: (id: string) => req(`/api/admin/events/${id}/restore`, { method: 'POST', token: ADMIN_KEY }),
  purge: (id: string) => req(`/api/admin/events/${id}/purge`, { method: 'POST', token: ADMIN_KEY }),
  activity: (id: string, limit?: number) =>
    req<AdminActivityResponse>(`/api/admin/events/${id}/activity${limit ? `?limit=${limit}` : ''}`, { token: ADMIN_KEY }),
};

const orgDelete = (eventId: string, token: string, name: unknown) =>
  req(`/api/e/${eventId}`, { method: 'DELETE', token, json: { name } });

async function rehearse(eventId: string, token: string) {
  const r = await client(eventId, token).post<RehearsalResponse>('/rehearsal', {});
  expect(r.status).toBe(201);
  return r.body;
}

const entry = async (id: string) => (await admin.list()).body.events.find((e) => e.id === id);

async function runCron(at: number) {
  const ctx = createExecutionContext();
  await worker.scheduled(createScheduledController({ scheduledTime: at, cron: '17 * * * *' }), env, ctx);
  await waitOnExecutionContext(ctx);
}

describe('organizer delete', () => {
  it('needs the organizer link and the event name', async () => {
    const ev = await createEvent();
    const op = await createLink(ev.eventId, ev.organizer.token, 'operator');
    expect((await orgDelete(ev.eventId, op.token, 'Test Cup')).status).toBe(403);
    expect((await orgDelete(ev.eventId, 'f'.repeat(64), 'Test Cup')).status).toBe(401);
    const wrong = await orgDelete(ev.eventId, ev.organizer.token, 'Test');
    expect(wrong.status).toBe(400);
    expect(wrong.body.error).toBe('name_mismatch');
    expect((await orgDelete(ev.eventId, ev.organizer.token, 42)).status).toBe(400);
    expect((await client(ev.eventId, ev.organizer.token).get('/me')).status).toBe(200);
  });

  it('accepts the EN or JA name too, trimmed', async () => {
    const ev = await createEvent();
    const org = client(ev.eventId, ev.organizer.token);
    expect((await org.append({ type: 'config.set', payload: { name: { primary: 'Cup', ja: 'カップ' } } })).status).toBe(200);
    const r = await orgDelete(ev.eventId, ev.organizer.token, '  カップ ');
    expect(r.status).toBe(200);
  });

  it('takes the event and its rehearsal copies offline at once, closing sockets', async () => {
    const ev = await createEvent();
    const copy = await rehearse(ev.eventId, ev.organizer.token);
    const other = await createEvent();

    const sock = await openSocket(ev.eventId);
    sock.send({ type: 'auth', token: ev.organizer.token });
    await sock.next('welcome');
    const copySock = await openSocket(copy.eventId);
    copySock.send({ type: 'auth', token: copy.organizer.token });
    await copySock.next('welcome');

    const r = await orgDelete(ev.eventId, ev.organizer.token, 'Test Cup');
    expect(r.status).toBe(200);
    expect(r.body.deleted.sort()).toEqual([ev.eventId, copy.eventId].sort());
    expect(r.body.purgeAt - r.body.deletedAt).toBe(DELETE_GRACE_MS);

    expect((await sock.closed).code).toBe(4011);
    expect((await copySock.closed).code).toBe(4011);
    for (const [id, token] of [
      [ev.eventId, ev.organizer.token],
      [copy.eventId, copy.organizer.token],
    ] as const) {
      const me = await client(id, token).get('/me');
      expect(me.status).toBe(410);
      expect(me.body).toEqual({ error: 'deleted' });
    }
    expect((await client(other.eventId, other.organizer.token).get('/me')).status).toBe(200);

    const root = await entry(ev.eventId);
    expect(root).toMatchObject({ deletedBy: 'organizer', deletedWith: null, deletedAt: r.body.deletedAt, purgeAt: r.body.purgeAt });
    expect(await entry(copy.eventId)).toMatchObject({ deletedBy: 'cascade', deletedWith: ev.eventId, deletedAt: r.body.deletedAt });
    expect(await entry(other.eventId)).toMatchObject({ deletedAt: null, deletedBy: null, purgeAt: null });

    // A second delete through an organizer link is refused: the event is gone for them.
    expect((await orgDelete(ev.eventId, ev.organizer.token, 'Test Cup')).status).toBe(410);
  });

  it('a room marked deleted refuses requests even where the worker still caches it as live', async () => {
    const ev = await createEvent();
    const org = client(ev.eventId, ev.organizer.token);
    expect((await org.get('/me')).status).toBe(200);
    await room(ev.eventId).markDeleted(Date.now());
    const me = await org.get('/me');
    expect(me.status).toBe(410);
    expect(me.body.error).toBe('deleted');
  });
});

describe('admin delete, restore and purge', () => {
  it('deletes, then restores the event with the copies deleted with it', async () => {
    const ev = await createEvent();
    const copy = await rehearse(ev.eventId, ev.organizer.token);
    const lone = await rehearse(ev.eventId, ev.organizer.token);
    // Deleted on its own before: not restored with the source.
    expect((await admin.del(lone.eventId)).status).toBe(200);

    const d = await admin.del(ev.eventId);
    expect(d.status).toBe(200);
    expect(d.body.deleted.sort()).toEqual([ev.eventId, copy.eventId].sort());
    expect(await entry(ev.eventId)).toMatchObject({ deletedBy: 'admin' });
    expect(await entry(lone.eventId)).toMatchObject({ deletedBy: 'admin', deletedWith: null });

    // Deleting again keeps the first time.
    const again = await admin.del(ev.eventId);
    expect(again.body.deletedAt).toBe(d.body.deletedAt);

    const r = await admin.restore(ev.eventId);
    expect(r.status).toBe(200);
    expect(r.body.restored.sort()).toEqual([ev.eventId, copy.eventId].sort());
    expect((await client(ev.eventId, ev.organizer.token).get('/me')).status).toBe(200);
    expect((await client(copy.eventId, copy.organizer.token).get('/me')).status).toBe(200);
    expect((await client(lone.eventId, lone.organizer.token).get('/me')).status).toBe(410);
    expect(await entry(ev.eventId)).toMatchObject({ deletedAt: null, deletedBy: null });

    expect((await admin.restore(ev.eventId)).status).toBe(409);
  });

  it('wipes a deleted event (and the copies deleted with it) only when asked twice', async () => {
    const ev = await createEvent();
    const copy = await rehearse(ev.eventId, ev.organizer.token);
    expect((await admin.purge(ev.eventId)).status).toBe(409);
    expect((await admin.del(ev.eventId)).status).toBe(200);

    const p = await admin.purge(ev.eventId);
    expect(p.status).toBe(200);
    expect(p.body.purged.sort()).toEqual([ev.eventId, copy.eventId].sort());
    expect(await entry(ev.eventId)).toBeUndefined();
    expect(await entry(copy.eventId)).toBeUndefined();
    expect((await client(ev.eventId, ev.organizer.token).get('/me')).status).toBe(404);
    await runInDurableObject(room(ev.eventId), async (_inst, state) => {
      const tables = state.storage.sql
        .exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('log', 'links', 'meta')")
        .toArray()
        .map((t) => t.name);
      for (const t of tables) expect(state.storage.sql.exec(`SELECT COUNT(*) AS n FROM ${t}`).one().n).toBe(0);
    });
    expect((await admin.restore(ev.eventId)).status).toBe(404);
  });

  it('404s on unknown ids and needs the admin key', async () => {
    expect((await admin.del('0'.repeat(32))).status).toBe(404);
    expect((await admin.del('nope')).status).toBe(404);
    const ev = await createEvent();
    expect((await req(`/api/admin/events/${ev.eventId}`, { method: 'DELETE', token: 'wrong' })).status).toBe(401);
  });

  it('the scheduled job wipes deleted events after the grace period, not before', async () => {
    const ev = await createEvent();
    const d = await admin.del(ev.eventId);
    await runCron(d.body.deletedAt + DELETE_GRACE_MS - 60_000);
    expect(await entry(ev.eventId)).toBeDefined();
    await runCron(d.body.deletedAt + DELETE_GRACE_MS + 60_000);
    expect(await entry(ev.eventId)).toBeUndefined();
  });
});

describe('admin activity', () => {
  it('returns the latest entries newest first, with actors, revoke targets and head state', async () => {
    const ev = await createEvent();
    await setupMatchup(ev.eventId, ev.organizer.token);
    const op = await createLink(ev.eventId, ev.organizer.token, 'operator');
    const org = client(ev.eventId, ev.organizer.token);
    const first = await org.append(inc(1));
    expect(first.status).toBe(200);
    for (let i = 0; i < 4; i++) expect((await org.append(inc(1))).status).toBe(200);
    expect((await client(ev.eventId, op.token).append(inc(-2))).status).toBe(200);
    expect((await org.append({ type: 'revoke', payload: { seq: first.body.entries[0].seq } })).status).toBe(200);

    const r = await admin.activity(ev.eventId, 3);
    expect(r.status).toBe(200);
    expect(r.body.entries).toHaveLength(3);
    expect(r.body.entries[0]!.type).toBe('revoke');
    expect(r.body.entries[0]!.seq).toBeGreaterThan(r.body.entries[1]!.seq);
    expect(r.body.related.map((e) => e.seq)).toEqual([first.body.entries[0].seq]);
    expect(r.body.total).toBe(r.body.entries[0]!.seq);
    expect(r.body.actors).toEqual(expect.arrayContaining([{ linkId: op.link.id, role: 'operator', label: 'operator link' }]));
    expect(r.body.state.matchups.m1).toBeDefined();
    expect(JSON.stringify(r.body)).not.toMatch(/[a-f0-9]{64}/);

    expect((await admin.activity(ev.eventId)).body.entries).toHaveLength(10);
    // Still readable while deleted.
    await admin.del(ev.eventId);
    expect((await admin.activity(ev.eventId, 1)).status).toBe(200);
  });
});

describe('admin bulk actions', () => {
  const bulk = (action: string, ids: string[]) =>
    req<{ done: string[]; skipped: { id: string; error: string }[]; failed: { id: string; error: string }[] }>(
      '/api/admin/events/bulk',
      { method: 'POST', token: ADMIN_KEY, json: { action, ids } },
    );

  it('deletes, restores and wipes many events, a source before its copies', async () => {
    const a = await createEvent();
    const copy = await rehearse(a.eventId, a.organizer.token);
    const b = await createEvent();

    // Copy listed first: it is still deleted *with* its source, so a restore brings it back.
    const d = await bulk('delete', [copy.eventId, b.eventId, a.eventId, 'nope']);
    expect(d.status).toBe(200);
    expect(d.body.done.sort()).toEqual([a.eventId, b.eventId, copy.eventId].sort());
    expect(d.body.skipped).toEqual([{ id: 'nope', error: 'unknown_event' }]);
    expect(d.body.failed).toEqual([]);
    expect(await entry(copy.eventId)).toMatchObject({ deletedBy: 'cascade', deletedWith: a.eventId });
    expect((await client(b.eventId, b.organizer.token).get('/me')).status).toBe(410);

    expect((await bulk('delete', [b.eventId])).body.skipped).toEqual([{ id: b.eventId, error: 'already_deleted' }]);

    const r = await bulk('restore', [a.eventId]);
    expect(r.body.done.sort()).toEqual([a.eventId, copy.eventId].sort());
    expect((await client(copy.eventId, copy.organizer.token).get('/me')).status).toBe(200);

    // Purge only touches deleted events; live ones are skipped.
    const p = await bulk('purge', [a.eventId, b.eventId]);
    expect(p.body.done).toEqual([b.eventId]);
    expect(p.body.skipped).toEqual([{ id: a.eventId, error: 'not_deleted' }]);
    expect(await entry(b.eventId)).toBeUndefined();
    expect(await entry(a.eventId)).toMatchObject({ deletedAt: null });
  });

  it('validates the request', async () => {
    expect((await bulk('explode', ['x'])).status).toBe(400);
    expect((await bulk('delete', [])).status).toBe(400);
    expect((await bulk('delete', Array.from({ length: 51 }, (_, i) => String(i)))).status).toBe(400);
    expect((await req('/api/admin/events/bulk', { method: 'POST', token: 'wrong', json: { action: 'delete', ids: ['x'] } })).status).toBe(401);
  });
});
