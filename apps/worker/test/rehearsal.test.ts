import { createExecutionContext, createScheduledController, env, runInDurableObject, waitOnExecutionContext } from 'cloudflare:test';
import { afterEach, describe, expect, it } from 'vitest';
import type { RehearsalResponse } from '@dto/core';
import worker, { clock } from '../src/index';
import { M, client, createEvent, createLink, inc, openSocket, ref, req, room, setupMatchup } from './helpers';

const HOUR = 3_600_000;

afterEach(() => {
  clock.now = () => Date.now();
});

async function sourceWithActivity() {
  const ev = await createEvent();
  await setupMatchup(ev.eventId, ev.organizer.token);
  const org = client(ev.eventId, ev.organizer.token);
  const r = await org.append(
    inc(2),
    { type: 'half.setKiller', payload: { ref: ref(), killer: 'a' } },
    { type: 'game.declareWinner', payload: { matchupId: M, game: 0, winner: 'a' } },
    { type: 'slot.override', payload: { matchupId: M, side: 'b', teamId: 'ta' } },
  );
  expect(r.status).toBe(200);
  const stageId = (await org.get('/snapshot')).body.state.matchups[M].stageId;
  expect((await org.append({ type: 'stage.setRules', payload: { stageId, rules: { optionalMetrics: { escapes: true }, winnerRule: null } } })).status).toBe(200);
  return { ...ev, org };
}

async function rehearse(eventId: string, token: string, body: unknown = {}) {
  return client(eventId, token).post<RehearsalResponse>('/rehearsal', body);
}

describe('actors', () => {
  it('lists every link (including revoked) to staff, without tokens', async () => {
    const { eventId, organizer } = await createEvent();
    const op = await createLink(eventId, organizer.token, 'operator');
    const inp = await createLink(eventId, organizer.token, 'inputter');
    const cas = await createLink(eventId, organizer.token, 'caster');
    await client(eventId, organizer.token).post(`/links/${inp.link.id}/revoke`);

    const r = await client(eventId, op.token).get('/actors');
    expect(r.status).toBe(200);
    expect(r.body.actors).toEqual(
      expect.arrayContaining([
        { linkId: organizer.linkId, role: 'organizer', label: 'Organizer' },
        { linkId: op.link.id, role: 'operator', label: 'operator link' },
        { linkId: inp.link.id, role: 'inputter', label: 'inputter link' },
        { linkId: cas.link.id, role: 'caster', label: 'caster link' },
      ]),
    );
    expect(r.body.actors).toHaveLength(4);
    expect(JSON.stringify(r.body)).not.toMatch(/[a-f0-9]{64}/);

    expect((await client(eventId, cas.token).get('/actors')).status).toBe(403);
    const apiK = await createLink(eventId, organizer.token, 'api');
    expect((await client(eventId, apiK.token).get('/actors')).status).toBe(403);
  });
});

describe('rehearsal', () => {
  it('copies the structure into a new sandbox event without input or declarations', async () => {
    const src = await sourceWithActivity();
    const before = Date.now();
    const r = await rehearse(src.eventId, src.organizer.token);
    expect(r.status).toBe(201);
    const { eventId, expiresAt, links } = r.body;
    const organizer = r.body.organizer!;
    expect(eventId).toMatch(/^[a-f0-9]{32}$/);
    expect(eventId).not.toBe(src.eventId);
    expect(links).toEqual([]);
    expect(expiresAt).toBeGreaterThanOrEqual(before + 72 * HOUR);
    expect(expiresAt).toBeLessThanOrEqual(Date.now() + 72 * HOUR);

    const srcState = (await src.org.get('/snapshot')).body.state;
    const reh = client(eventId, organizer.token);
    expect((await reh.get('/me')).body).toMatchObject({ eventId, role: 'organizer', linkId: organizer.linkId });
    const state = (await reh.get('/snapshot')).body.state;
    expect(state.config.sandbox).toBe(true);
    expect(state.config.name).toEqual({ primary: '[Rehearsal] Test Cup' });
    expect(state.config.mode).toBe(srcState.config.mode);
    expect(state.teams).toEqual(srcState.teams);
    expect(state.stages).toEqual(srcState.stages);
    expect(Object.values(state.stages)).toContainEqual(expect.objectContaining({ rules: { optionalMetrics: { escapes: true }, winnerRule: null } }));
    const m = state.matchups[M];
    expect(m.slotA).toEqual(srcState.matchups[M].slotA);
    expect(m.overrides).toEqual({});
    expect(m.declaredWinner).toBeNull();
    expect(m.games[0].declaredWinner).toBeNull();
    expect(m.games[0].halves[0]).toEqual({ killer: null, values: {}, timers: {} });

    const log = (await reh.get('/log')).body;
    const types = log.entries.map((e: { type: string }) => e.type);
    expect(types).not.toContain('metric.inc');
    expect(types).not.toContain('game.declareWinner');
    expect(types).not.toContain('slot.override');
    expect(types[0]).toBe('config.set');
    expect(log.entries.every((e: { actor: string }) => e.actor === organizer.linkId)).toBe(true);

    // The source token does not work on the copy, and vice versa.
    expect((await client(eventId, src.organizer.token).get('/me')).status).toBe(401);
    expect((await client(src.eventId, organizer.token).get('/me')).status).toBe(401);

    const list = await req('/api/admin/events', { admin: true });
    expect(list.body.events).toContainEqual(
      expect.objectContaining({ id: eventId, sandbox: true, sandboxOf: src.eventId, expiresAt, name: '[Rehearsal] Test Cup' }),
    );
    expect(list.body.events).toContainEqual(
      expect.objectContaining({ id: src.eventId, sandbox: false, sandboxOf: null, expiresAt: null }),
    );
  });

  it('copies overrides, links, name and ttl on request', async () => {
    const src = await sourceWithActivity();
    const op = await createLink(src.eventId, src.organizer.token, 'operator');
    const cas = await createLink(src.eventId, src.organizer.token, 'caster', 15_000);
    const apiK = await createLink(src.eventId, src.organizer.token, 'api', 90_000);
    const gone = await createLink(src.eventId, src.organizer.token, 'inputter');
    await src.org.post(`/links/${gone.link.id}/revoke`);
    await client(src.eventId, cas.token).patch('/caster', { patch: { scene: 'bracket' } });

    const name = { primary: 'Dry run', ja: 'リハ' };
    const r = await rehearse(src.eventId, src.organizer.token, { copyLinks: true, includeOverrides: true, ttlHours: 2, name });
    expect(r.status).toBe(201);
    const { eventId, links, expiresAt } = r.body;
    expect(expiresAt).toBeLessThanOrEqual(Date.now() + 2 * HOUR);

    const state = (await client(eventId, r.body.organizer!.token).get('/snapshot')).body.state;
    expect(state.config.name).toEqual(name);
    expect(state.matchups[M].overrides).toEqual({ b: 'ta' });

    expect(links.map((l) => [l.link.role, l.link.label, l.link.delayMs]).sort()).toEqual(
      [
        ['api', apiK.link.label, 90_000],
        ['caster', cas.link.label, 15_000],
        ['operator', op.link.label, 0],
      ].sort(),
    );
    for (const l of links) {
      expect([op.token, cas.token, apiK.token]).not.toContain(l.token);
      const me = await client(eventId, l.token).get('/me');
      expect(me.status).toBe(200);
      expect(me.body.role).toBe(l.link.role);
    }
    // Caster state is not copied.
    const newCas = links.find((l) => l.link.role === 'caster')!;
    expect((await client(eventId, newCas.token).get('/caster')).body.state).toMatchObject({ scene: 'scoreboard', delayMs: 15_000 });
    expect((await client(eventId, op.token).get('/me')).status).toBe(401);
  });

  it('allows a rehearsal of a rehearsal without doubling the prefix', async () => {
    const src = await createEvent();
    const r1 = await rehearse(src.eventId, src.organizer.token);
    const r2 = await rehearse(r1.body.eventId, r1.body.organizer!.token);
    expect(r2.status).toBe(201);
    const state = (await client(r2.body.eventId, r2.body.organizer!.token).get('/snapshot')).body.state;
    expect(state.config.name.primary).toBe('[Rehearsal] Test Cup');
    expect(state.config.sandbox).toBe(true);
    const list = await req('/api/admin/events', { admin: true });
    expect(list.body.events).toContainEqual(expect.objectContaining({ id: r2.body.eventId, sandboxOf: r1.body.eventId }));
  });

  it('is organizer only and validates the body', async () => {
    const { eventId, organizer } = await createEvent();
    const op = await createLink(eventId, organizer.token, 'operator');
    const cas = await createLink(eventId, organizer.token, 'caster');
    expect((await rehearse(eventId, op.token)).status).toBe(403);
    expect((await rehearse(eventId, cas.token)).status).toBe(403);
    expect((await req(`/api/e/${eventId}/rehearsal`, { method: 'POST', json: {} })).status).toBe(401);
    expect((await rehearse(eventId, organizer.token, { ttlHours: 0 })).status).toBe(400);
    expect((await rehearse(eventId, organizer.token, { copyLinks: 'yes' })).status).toBe(400);
  });
});

describe('expiry', () => {
  it('answers 410 once a sandbox event has expired', async () => {
    const src = await createEvent();
    const r = await rehearse(src.eventId, src.organizer.token, { ttlHours: 1 });
    const reh = client(r.body.eventId, r.body.organizer!.token);
    expect((await reh.get('/me')).status).toBe(200);

    clock.now = () => Date.now() + 2 * HOUR;
    const gone = await reh.get('/me');
    expect(gone.status).toBe(410);
    expect(gone.body).toEqual({ error: 'expired' });
    expect((await reh.get('/snapshot')).status).toBe(410);
    // Non-sandbox events never expire.
    expect((await client(src.eventId, src.organizer.token).get('/me')).status).toBe(200);
  });

  it('scheduled purge wipes expired sandbox rooms and their registry rows', async () => {
    const src = await createEvent();
    const keep = await rehearse(src.eventId, src.organizer.token, { ttlHours: 5 });
    const r = await rehearse(src.eventId, src.organizer.token, { ttlHours: 1, copyLinks: false });
    const { eventId } = r.body;
    const organizer = r.body.organizer!;

    const sock = await openSocket(eventId);
    sock.send({ type: 'auth', token: organizer.token });
    await sock.next('welcome');

    const ctrl = createScheduledController({ scheduledTime: Date.now() + 2 * HOUR, cron: '17 * * * *' });
    const ctx = createExecutionContext();
    await worker.scheduled(ctrl, env, ctx);
    await waitOnExecutionContext(ctx);

    expect((await sock.closed).code).toBe(4010);
    const row = await env.REGISTRY.prepare('SELECT id FROM events WHERE id = ?').bind(eventId).first();
    expect(row).toBeNull();
    expect([404, 410]).toContain((await client(eventId, organizer.token).get('/me')).status);

    await runInDurableObject(room(eventId), async (_inst, state) => {
      const tables = state.storage.sql
        .exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('log', 'links', 'meta')")
        .toArray()
        .map((t) => t.name);
      for (const t of tables) expect(state.storage.sql.exec(`SELECT COUNT(*) AS n FROM ${t}`).one().n).toBe(0);
      expect(await state.storage.getAlarm()).toBeNull();
    });

    // The source and the unexpired copy are untouched.
    expect((await client(src.eventId, src.organizer.token).get('/me')).status).toBe(200);
    expect((await client(keep.body.eventId, keep.body.organizer!.token).get('/me')).status).toBe(200);
    const kept = await env.REGISTRY.prepare('SELECT id FROM events WHERE id = ?').bind(keep.body.eventId).first();
    expect(kept).not.toBeNull();
  });
});
