import { describe, expect, it } from 'vitest';
import { M, advanceClock, client, createEvent, createLink, inc, setupMatchup } from './helpers';

const DELAY = 10_000;

async function setup() {
  const ev = await createEvent();
  await setupMatchup(ev.eventId, ev.organizer.token);
  const cas = await createLink(ev.eventId, ev.organizer.token, 'caster', DELAY);
  const org = client(ev.eventId, ev.organizer.token);
  // Let the setup entries release.
  await advanceClock(ev.eventId, DELAY + 1_000);
  const head = (await org.get('/log')).body.cursor as number;
  return { ...ev, org, caster: client(ev.eventId, cas.token), casterLink: cas, head };
}

const gensOf = (snap: { state: any }) => snap.state.matchups[M].games[0].halves[0].values.gens ?? 0;

describe('caster delay', () => {
  it('releases an entry only after the delay', async () => {
    const { eventId, org, caster, head } = await setup();
    const seq = (await org.append(inc())).body.entries[0].seq;
    expect(seq).toBe(head + 1);

    let log = (await caster.get('/log?after=0')).body;
    expect(log.cursor).toBe(head);
    expect(log.horizon).toBe(head);
    expect(log.ahead).toBe(false);
    expect(log.entries.map((e: { seq: number }) => e.seq)).not.toContain(seq);
    expect(JSON.stringify(log)).not.toContain(`"seq":${seq}`);
    let snap = (await caster.get('/snapshot')).body;
    expect(snap.cursor).toBe(head);
    expect(gensOf(snap)).toBe(0);

    // Asking past the cursor resets to what the caster may see.
    log = (await caster.get(`/log?after=${seq}`)).body;
    expect(log.reset).toBe(true);
    expect(log.cursor).toBe(head);

    await advanceClock(eventId, DELAY - 1_000);
    expect((await caster.get(`/log?after=${head}`)).body.entries).toEqual([]);
    expect(gensOf((await caster.get('/snapshot')).body)).toBe(0);

    await advanceClock(eventId, 1_500);
    log = (await caster.get(`/log?after=${head}`)).body;
    expect(log.entries.map((e: { seq: number }) => e.seq)).toEqual([seq]);
    expect(log.cursor).toBe(seq);
    snap = (await caster.get('/snapshot')).body;
    expect(snap.cursor).toBe(seq);
    expect(gensOf(snap)).toBe(1);

    // Staff see the head immediately.
    expect((await org.get('/log')).body.horizon).toBeUndefined();
  });

  it('a mistake revoked within the window is never shown to the caster', async () => {
    const { eventId, org, caster } = await setup();
    await org.append(inc());
    const wrong = (await org.append(inc(3))).body.entries[0].seq; // mistake: 1 → 4
    await advanceClock(eventId, 3_000);
    const fix = (await org.append({ type: 'revoke', payload: { seq: wrong } })).body.entries[0].seq;
    expect((await org.get('/snapshot')).body.state.matchups[M].games[0].halves[0].values.gens).toBe(1);

    // The revoke is not released before its own delay.
    await advanceClock(eventId, DELAY - 1_000);
    const mid = (await caster.get('/log')).body;
    expect(mid.cursor).toBe(wrong);
    // The mistaken entry is released, but pre-hidden by its (not yet released) undo.
    expect(mid.entries.find((e: { seq: number }) => e.seq === wrong).undoneBy).toBe(fix);
    expect(gensOf((await caster.get('/snapshot')).body)).toBe(1);

    await advanceClock(eventId, 3_500);
    const snap = (await caster.get('/snapshot')).body;
    expect(snap.cursor).toBe(fix);
    expect(gensOf(snap)).toBe(1);
  });

  it('lowering the delay needs confirmation', async () => {
    const { caster } = await setup();
    const r = await caster.patch('/caster', { patch: { delayMs: 5_000 } });
    expect(r.status).toBe(409);
    expect(r.body.error).toBe('confirm_required');
    expect((await caster.get('/caster')).body.state.delayMs).toBe(DELAY);

    expect((await caster.patch('/caster', { patch: { delayMs: 20_000 } })).status).toBe(200);
    const ok = await caster.patch('/caster', { patch: { delayMs: 5_000 }, confirm: true });
    expect(ok.status).toBe(200);
    expect(ok.body.state.delayMs).toBe(5_000);

    // Other fields need no confirmation; invalid ones are rejected.
    expect((await caster.patch('/caster', { patch: { scene: 'bracket', lang: 'ja', matchupId: M } })).status).toBe(200);
    expect((await caster.patch('/caster', { patch: { scene: 'nope' } })).status).toBe(400);
    expect((await caster.patch('/caster', { patch: { delayMs: -1 } })).status).toBe(400);
    expect((await caster.patch('/caster', { patch: { bogus: 1 } })).status).toBe(400);
  });

  it('hold, step and show-all', async () => {
    const { eventId, org, caster, head } = await setup();
    await org.append(inc());
    await org.append(inc());

    // Hold freezes at the current cursor.
    let r = await caster.patch('/caster', { patch: { mode: 'hold' } });
    expect(r.status).toBe(200);
    expect(r.body.state).toMatchObject({ mode: 'hold', holdCursor: head });
    expect(r.body).toMatchObject({ cursor: head, horizon: head, ahead: false });

    // Stepping past the horizon needs confirmation.
    r = await caster.post('/caster/step', { count: 1 });
    expect(r.status).toBe(409);
    expect(r.body.error).toBe('confirm_required');
    expect((await caster.post('/caster/step', { count: 'all' })).status).toBe(409);
    expect((await caster.patch('/caster', { patch: { holdCursor: head + 1 } })).status).toBe(409);

    r = await caster.post('/caster/step', { count: 'all', confirm: true });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ cursor: head + 2, horizon: head, ahead: true });
    const log = (await caster.get(`/log?after=${head}`)).body;
    expect(log.ahead).toBe(true);
    expect(log.entries).toHaveLength(2);
    const snap = (await caster.get('/snapshot')).body;
    expect(snap.ahead).toBe(true);
    expect(gensOf(snap)).toBe(2);

    // Moving back resets the client.
    r = await caster.patch('/caster', { patch: { holdCursor: head } });
    expect(r.status).toBe(200);
    expect((await caster.get(`/log?after=${head + 2}`)).body.reset).toBe(true);

    // Stepping within the horizon needs no confirmation.
    await advanceClock(eventId, DELAY + 1);
    r = await caster.post('/caster/step', {});
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ cursor: head + 1, horizon: head + 2, ahead: false });

    // Back to follow.
    r = await caster.patch('/caster', { patch: { mode: 'follow' } });
    expect(r.body).toMatchObject({ cursor: head + 2, ahead: false });
  });

  it('api links use max(link minimum, requested delay)', async () => {
    const ev = await createEvent();
    const apiLink = await createLink(ev.eventId, ev.organizer.token, 'api', DELAY);
    const api = client(ev.eventId, apiLink.token);
    const org = client(ev.eventId, ev.organizer.token);
    await advanceClock(ev.eventId, DELAY + 1);
    const seq = (await org.append({ type: 'config.set', payload: { defaultBestOf: 5 } })).body.entries[0].seq;
    await advanceClock(ev.eventId, DELAY + 1);
    expect((await api.get('/log')).body.cursor).toBe(seq);
    expect((await api.get('/log?delay=0')).body.cursor).toBe(seq);
    expect((await api.get(`/log?delay=${DELAY * 1.5}`)).body.cursor).toBe(seq - 1);
    expect((await api.get(`/snapshot?delay=${DELAY * 1.5}`)).body.state.config.defaultBestOf).toBe(3);
    expect((await api.get('/log?delay=abc')).status).toBe(400);
    expect((await api.get('/claims')).status).toBe(403);
    expect((await api.get('/caster')).status).toBe(403);
  });
});
