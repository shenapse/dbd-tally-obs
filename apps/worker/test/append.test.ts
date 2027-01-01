import { describe, expect, it } from 'vitest';
import type { EventInput } from '@dto/core';
import { M, client, createEvent, createLink, inc, ref, setupMatchup } from './helpers';

async function setup() {
  const ev = await createEvent();
  await setupMatchup(ev.eventId, ev.organizer.token);
  const inp = await createLink(ev.eventId, ev.organizer.token, 'inputter');
  const inp2 = await createLink(ev.eventId, ev.organizer.token, 'inputter');
  const op = await createLink(ev.eventId, ev.organizer.token, 'operator');
  return {
    ...ev,
    org: client(ev.eventId, ev.organizer.token),
    inp: client(ev.eventId, inp.token),
    inpId: inp.link.id,
    inp2: client(ev.eventId, inp2.token),
    op: client(ev.eventId, op.token),
  };
}

describe('append', () => {
  it('rejects schema errors with 400 and the failing index', async () => {
    const { org } = await setup();
    const r = await org.append(inc(), { type: 'metric.inc', payload: { ref: ref(), metric: 'gens', delta: 'x' } } as never);
    expect(r.status).toBe(400);
    expect(r.body).toMatchObject({ error: 'invalid_event', index: 1 });
    expect((await org.post('/events', { events: [] })).status).toBe(400);
    expect((await org.post('/events', { nope: 1 })).status).toBe(400);
  });

  it('rejects unknown matchups with 422', async () => {
    const { org } = await setup();
    const r = await org.append({ type: 'metric.inc', payload: { ref: { matchupId: 'zz', game: 0, half: 0 }, metric: 'gens', delta: 1 } });
    expect(r.status).toBe(422);
    expect(r.body).toEqual({ error: 'unknown_half', index: 0 });
    const r2 = await org.append({ type: 'matchup.declareWinner', payload: { matchupId: 'zz', winner: 'a' } });
    expect(r2.body.error).toBe('unknown_matchup');
    const r3 = await org.append(inc(6));
    expect(r3.status).toBe(422);
    expect(r3.body.error).toBe('out_of_range');
  });

  it('set winner: inconsistent_stats over mismatched hook stats unless confirmed; counting is never refused', async () => {
    const { org } = await setup();
    // A stage pressed before its fresh hook goes through.
    expect((await org.append({ type: 'half.setKiller', payload: { ref: ref(), killer: 'a' } }, inc(5, 'hookStages'), inc(1, 'freshHooks'))).status).toBe(200);
    const declare = (extra = {}) => org.append({ type: 'game.declareWinner', payload: { matchupId: M, game: 0, winner: 'a', ...extra } });
    const r = await declare();
    expect(r.status).toBe(422);
    expect(r.body).toEqual({ error: 'inconsistent_stats', index: 0 });
    expect((await declare({ confirmInconsistent: true })).status).toBe(200);
    // Organizer rule for stages without a hook (mori, disconnect): the lower bound is off.
    expect((await org.append({ type: 'config.set', payload: { hookStatsCheck: false } })).status).toBe(200);
    expect((await declare()).status).toBe(200);
  });

  it('set winner: winner_rule_mismatch unless confirmed, next to the stats confirm', async () => {
    const { org } = await setup();
    const at = (half: 0 | 1, metric: string, value: number): EventInput => ({ type: 'metric.set', payload: { ref: { ...ref(), half }, metric, value } });
    expect(
      (
        await org.append(
          { type: 'config.set', payload: { winnerRule: { order: ['gens', 'hookStages', 'deathHooks'] }, optionalMetrics: { deathHooks: true, escapes: false } } },
          { type: 'half.setKiller', payload: { ref: ref(), killer: 'a' } },
          ...[at(0, 'hookStages', 3), at(0, 'freshHooks', 2), at(0, 'deathHooks', 1)],
          ...[at(1, 'hookStages', 2), at(1, 'freshHooks', 2)],
        )
      ).status,
    ).toBe(200);
    const declare = (winner: 'a' | 'b', extra = {}) => org.append({ type: 'game.declareWinner', payload: { matchupId: M, game: 0, winner, ...extra } });
    const bad = await declare('b');
    expect([bad.status, bad.body]).toEqual([422, { error: 'winner_rule_mismatch', index: 0 }]);
    expect((await declare('b', { confirmRuleMismatch: true })).status).toBe(200);
    expect((await declare('a')).status).toBe(200);
    // Two death hooks over two fresh hooks need 4 stages.
    expect((await org.append(at(0, 'deathHooks', 2))).status).toBe(200);
    expect((await declare('b', { confirmRuleMismatch: true })).body.error).toBe('inconsistent_stats');
    expect((await declare('b', { confirmRuleMismatch: true, confirmInconsistent: true })).status).toBe(200);
    expect((await org.append({ type: 'config.set', payload: { winnerRule: { order: ['gens', 'gens'] } } })).status).toBe(400);
  });

  it('stage rules: organizer only, apply per stage, and survive a stage edit by an operator', async () => {
    const { org, op } = await setup();
    const stage = Object.values((await org.get('/snapshot')).body.state.stages)[0] as { id: string };
    const setRules: EventInput = { type: 'stage.setRules', payload: { stageId: stage.id, rules: { optionalMetrics: { escapes: true }, winnerRule: null } } };
    const denied = await op.append(setRules);
    expect([denied.status, denied.body]).toEqual([403, { error: 'forbidden', index: 0 }]);
    expect((await org.append(inc(1, 'escapes'))).body.error).toBe('unknown_metric');
    const saved = await org.append(setRules);
    expect(saved.status).toBe(200);
    const { seq } = saved.body.entries[0];
    expect((await org.append(inc(1, 'escapes'))).status).toBe(200);
    // Rules sent along with a stage are dropped, and saving the stage keeps the organizer's.
    expect((await op.append({ type: 'stage.upsert', payload: { ...stage, bestOf: 5, rules: { hookStatsCheck: false } } } as never)).status).toBe(200);
    expect((await org.get('/snapshot')).body.state.stages[stage.id]).toMatchObject({ bestOf: 5, rules: { optionalMetrics: { escapes: true }, winnerRule: null } });
    expect((await op.append({ type: 'revoke', payload: { seq } })).status).toBe(403);
    const undo = await org.append({ type: 'revoke', payload: { seq } });
    expect(undo.status).toBe(200);
    expect((await op.append({ type: 'revoke', payload: { seq: undo.body.entries[0].seq } })).status).toBe(403);
    expect((await org.get('/snapshot')).body.state.stages[stage.id]).not.toHaveProperty('rules');
  });

  it('inputters need a claim; claims are exclusive unless forced by staff', async () => {
    const { inp, inp2, op, inpId } = await setup();
    const noClaim = await inp.append(inc());
    expect(noClaim.status).toBe(403);
    expect(noClaim.body).toEqual({ error: 'claim_required', index: 0 });

    const c = await inp.post('/claims', { matchupId: M });
    expect(c.status).toBe(200);
    expect(c.body.claims).toEqual([expect.objectContaining({ matchupId: M, linkId: inpId, label: 'inputter link' })]);
    expect((await inp.post('/claims', { matchupId: M })).status).toBe(200); // idempotent
    expect((await inp.post('/claims', { matchupId: 'zz' })).status).toBe(422);

    const ok = await inp.append(inc());
    expect(ok.status).toBe(200);
    expect(ok.body.entries[0]).toMatchObject({ type: 'metric.inc', actor: inpId });

    // Another inputter cannot take it, even with force.
    expect((await inp2.post('/claims', { matchupId: M })).status).toBe(409);
    expect((await inp2.post('/claims', { matchupId: M, force: true })).status).toBe(409);
    expect((await inp2.append(inc())).body.error).toBe('claim_required');
    expect((await inp2.del(`/claims/${M}`)).status).toBe(403);

    // Operator force-takes it.
    expect((await op.post('/claims', { matchupId: M })).status).toBe(409);
    const forced = await op.post('/claims', { matchupId: M, force: true });
    expect(forced.status).toBe(200);
    expect((await inp.append(inc())).body.error).toBe('claim_required');

    // Operator releases; inputter 2 claims.
    expect((await op.del(`/claims/${M}`)).body.claims).toEqual([]);
    expect((await inp2.post('/claims', { matchupId: M })).status).toBe(200);
    expect((await inp2.get('/claims')).body.claims).toHaveLength(1);
  });

  it('inputters cannot append config events', async () => {
    const { inp } = await setup();
    await inp.post('/claims', { matchupId: M });
    const r = await inp.append({ type: 'config.set', payload: { defaultBestOf: 5 } });
    expect(r.status).toBe(403);
    expect(r.body.error).toBe('forbidden');
    const r2 = await inp.append({ type: 'matchup.upsert', payload: { id: M, stageId: 's1', bestOf: 3, slotA: { kind: 'team', teamId: 'ta' }, slotB: { kind: 'team', teamId: 'tb' } } });
    expect(r2.status).toBe(403);
    const r3 = await inp.append({ type: 'stage.declareResults', payload: { stageId: 's1', advancers: ['ta'] } });
    expect(r3.status).toBe(403);
  });

  it('inputters declare and undo the matchup winner only while they hold the claim', async () => {
    const { inp, inp2, org } = await setup();
    const declare: EventInput = { type: 'matchup.declareWinner', payload: { matchupId: M, winner: 'a' } };
    const winner = async () => (await org.get('/snapshot')).body.state.matchups[M].declaredWinner;
    expect((await inp.append(declare)).body.error).toBe('claim_required');
    await inp.post('/claims', { matchupId: M });
    const r = await inp.append(declare);
    expect(r.status).toBe(200);
    expect(await winner()).toBe('a');
    const undo: EventInput = { type: 'revoke', payload: { seq: r.body.entries[0].seq } };
    expect((await inp2.append(undo)).body.error).toBe('claim_required');
    expect((await inp.append(undo)).status).toBe(200);
    expect(await winner()).toBeNull();
  });

  it('operators cannot change event config; casters cannot write', async () => {
    const ev = await setup();
    expect((await ev.op.append({ type: 'config.set', payload: { defaultBestOf: 5 } })).status).toBe(403);
    const cas = await createLink(ev.eventId, ev.organizer.token, 'caster');
    expect((await client(ev.eventId, cas.token).append(inc())).status).toBe(403);
  });

  it('batches are all-or-nothing and validated in order', async () => {
    const { org } = await setup();
    const before = (await org.get('/log')).body.cursor;
    const bad = await org.append(inc(), inc(), inc(4)); // 1+1+4 > 5
    expect(bad.status).toBe(422);
    expect(bad.body).toEqual({ error: 'out_of_range', index: 2 });
    expect((await org.get('/log')).body.cursor).toBe(before);

    // Later events see earlier ones of the same batch.
    const ok = await org.append(
      { type: 'team.upsert', payload: { id: 'tc', name: { primary: 'C' }, short: 'C', color: '#00ff00' } },
      { type: 'slot.override', payload: { matchupId: M, side: 'a', teamId: 'tc' } },
      inc(2),
    );
    expect(ok.status).toBe(200);
    const seqs = ok.body.entries.map((e: { seq: number }) => e.seq);
    expect(seqs).toEqual([before + 1, before + 2, before + 3]);
    const ts = ok.body.entries.map((e: { ts: number }) => e.ts);
    expect(new Set(ts).size).toBe(1);
    const snap = await org.get('/snapshot');
    expect(snap.body.state.matchups[M].overrides.a).toBe('tc');
    expect(snap.body.state.matchups[M].games[0].halves[0].values.gens).toBe(2);
  });

  it('undo and redo via revoke', async () => {
    const { org, inp, op } = await setup();
    await inp.post('/claims', { matchupId: M });
    const a = (await inp.append(inc())).body.entries[0].seq;
    const gens = async () => (await org.get('/snapshot')).body.state.matchups[M].games[0].halves[0].values.gens ?? 0;
    expect(await gens()).toBe(1);

    const r1 = await inp.append({ type: 'revoke', payload: { seq: a } });
    expect(r1.status).toBe(200);
    expect(await gens()).toBe(0);
    expect((await inp.append({ type: 'revoke', payload: { seq: a } })).body.error).toBe('already_revoked');

    const r2 = await op.append({ type: 'revoke', payload: { seq: r1.body.entries[0].seq } });
    expect(r2.status).toBe(200);
    expect(await gens()).toBe(1);

    // Inputters cannot undo config entries.
    expect((await inp.append({ type: 'revoke', payload: { seq: 2 } })).body.error).toBe('forbidden');
  });

  it('a locked half refuses input until unlocked; undo still works', async () => {
    const { inp, op } = await setup();
    await inp.post('/claims', { matchupId: M });
    const lock = (locked: boolean): EventInput => ({ type: 'half.setLock', payload: { ref: ref(), locked } });
    const first = await inp.append(inc());
    expect((await inp.append(lock(true))).status).toBe(200);
    const blocked = await inp.append(inc());
    expect(blocked.status).toBe(422);
    expect(blocked.body).toEqual({ error: 'half_locked', index: 0 });
    // Other halves stay open.
    expect((await inp.append({ type: 'metric.inc', payload: { ref: ref(1), metric: 'gens', delta: 1 } })).status).toBe(200);
    // Undo is not blocked by the lock (the console asks first).
    expect((await inp.append({ type: 'revoke', payload: { seq: first.body.entries[0].seq } })).status).toBe(200);
    // Anyone who can edit the matchup may unlock, including staff who did not lock it.
    expect((await op.append(lock(false))).status).toBe(200);
    expect((await inp.append(inc())).status).toBe(200);
  });
});
