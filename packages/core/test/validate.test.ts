import { describe, expect, it } from 'vitest';
import { Projector, validateAgainstState, type EventInput, type MetricDef } from '../src';
import { LogBuilder, basicSetup, fslot, matchup, ref, stage, team, tslot } from './helpers';

const chase: MetricDef = { id: 'chase2', label: { primary: 'C' }, kind: 'time', side: 'survivor', min: 0, max: 60_000 };

/** Projector with: teams t1..t3, stage s1 + s2, group g1 (stage s1), matchup m1 (t1 v t2, Bo3), custom time metric chase2. */
function proj(extra: EventInput[] = []): Projector {
  const log = new LogBuilder();
  log.addAll([
    { type: 'config.set', payload: { customMetrics: [chase] } },
    ...basicSetup(),
    stage('s2'),
    { type: 'group.upsert', payload: { id: 'g1', stageId: 's1', label: { primary: 'G1' }, order: 0, teamIds: ['t1'] } },
    ...extra,
  ]);
  return new Projector(log.entries);
}

const v = (ev: EventInput, extra: EventInput[] = []) => validateAgainstState(proj(extra), ev);
const r = ref('m1');

describe('validateAgainstState', () => {
  it('config.set: ok, duplicate_metric, invalid_metric_range', () => {
    expect(v({ type: 'config.set', payload: { name: { primary: 'X' } } })).toBeNull();
    expect(v({ type: 'config.set', payload: { customMetrics: [chase, { ...chase, id: 'other' }] } })).toBeNull();
    expect(v({ type: 'config.set', payload: { customMetrics: [chase, chase] } })).toBe('duplicate_metric');
    expect(v({ type: 'config.set', payload: { customMetrics: [{ ...chase, min: 10, max: 5 }] } })).toBe('invalid_metric_range');
  });

  it('team / stage upsert always ok', () => {
    expect(v(team('new'))).toBeNull();
    expect(v(team('t1'))).toBeNull();
    expect(v(stage('s9'))).toBeNull();
  });

  it('team.remove / stage.remove / group.remove / matchup.remove: unknown_*', () => {
    expect(v({ type: 'team.remove', payload: { id: 't1' } })).toBeNull();
    expect(v({ type: 'team.remove', payload: { id: 'zz' } })).toBe('unknown_team');
    expect(v({ type: 'stage.remove', payload: { id: 's1' } })).toBeNull();
    expect(v({ type: 'stage.remove', payload: { id: 'zz' } })).toBe('unknown_stage');
    expect(v({ type: 'group.remove', payload: { id: 'g1' } })).toBeNull();
    expect(v({ type: 'group.remove', payload: { id: 'zz' } })).toBe('unknown_group');
    expect(v({ type: 'matchup.remove', payload: { id: 'm1' } })).toBeNull();
    expect(v({ type: 'matchup.remove', payload: { id: 'zz' } })).toBe('unknown_matchup');
  });

  it('group.upsert: unknown_stage, unknown_team, duplicate_team', () => {
    const g = (stageId: string, teamIds: string[]): EventInput => ({
      type: 'group.upsert',
      payload: { id: 'g2', stageId, label: { primary: 'G2' }, order: 1, teamIds },
    });
    expect(v(g('s1', ['t1', 't2']))).toBeNull();
    expect(v(g('s1', []))).toBeNull();
    expect(v(g('zz', ['t1']))).toBe('unknown_stage');
    expect(v(g('s1', ['t1', 'zz']))).toBe('unknown_team');
    expect(v(g('s1', ['t1', 't1']))).toBe('duplicate_team');
  });

  it('matchup.upsert: unknown_stage, unknown_group, invalid_slot', () => {
    expect(v(matchup('m2', 's1', tslot('t1'), tslot(null)))).toBeNull();
    expect(v(matchup('m2', 's1', fslot('m1'), fslot('m1', 'loser'), { groupId: 'g1' }))).toBeNull();
    expect(v(matchup('m2', 'zz', tslot('t1'), tslot('t2')))).toBe('unknown_stage');
    expect(v(matchup('m2', 's1', tslot('t1'), tslot('t2'), { groupId: 'zz' }))).toBe('unknown_group');
    // group belongs to a different stage
    expect(v(matchup('m2', 's2', tslot('t1'), tslot('t2'), { groupId: 'g1' }))).toBe('unknown_group');
    expect(v(matchup('m2', 's1', tslot('zz'), tslot('t2')))).toBe('invalid_slot');
    expect(v(matchup('m2', 's1', tslot('t1'), fslot('zz')))).toBe('invalid_slot');
    // self reference
    expect(v(matchup('m2', 's1', tslot('t1'), fslot('m2')))).toBe('invalid_slot');
    expect(v(matchup('m1', 's1', fslot('m1'), tslot('t2')))).toBe('invalid_slot');
  });

  it('slot.override: unknown_matchup, unknown_team; null clears', () => {
    expect(v({ type: 'slot.override', payload: { matchupId: 'm1', side: 'a', teamId: 't3' } })).toBeNull();
    expect(v({ type: 'slot.override', payload: { matchupId: 'm1', side: 'a', teamId: null } })).toBeNull();
    expect(v({ type: 'slot.override', payload: { matchupId: 'zz', side: 'a', teamId: 't3' } })).toBe('unknown_matchup');
    expect(v({ type: 'slot.override', payload: { matchupId: 'm1', side: 'b', teamId: 'zz' } })).toBe('unknown_team');
  });

  it('half.setKiller: unknown_half', () => {
    expect(v({ type: 'half.setKiller', payload: { ref: r, killer: 'a' } })).toBeNull();
    expect(v({ type: 'half.setKiller', payload: { ref: ref('m1', 3), killer: 'a' } })).toBe('unknown_half');
    expect(v({ type: 'half.setKiller', payload: { ref: ref('zz'), killer: 'a' } })).toBe('unknown_half');
  });

  it('metric.inc: unknown_half, unknown_metric, out_of_range (both ends), timer_running', () => {
    expect(v({ type: 'metric.inc', payload: { ref: r, metric: 'gens', delta: 5 } })).toBeNull();
    expect(v({ type: 'metric.inc', payload: { ref: ref('m1', 5), metric: 'gens', delta: 1 } })).toBe('unknown_half');
    expect(v({ type: 'metric.inc', payload: { ref: r, metric: 'zz', delta: 1 } })).toBe('unknown_metric');
    expect(v({ type: 'metric.inc', payload: { ref: r, metric: 'gens', delta: 6 } })).toBe('out_of_range');
    expect(v({ type: 'metric.inc', payload: { ref: r, metric: 'gens', delta: -1 } })).toBe('out_of_range');
    const atFour: EventInput[] = [{ type: 'metric.set', payload: { ref: r, metric: 'gens', value: 4 } }];
    expect(v({ type: 'metric.inc', payload: { ref: r, metric: 'gens', delta: 1 } }, atFour)).toBeNull();
    expect(v({ type: 'metric.inc', payload: { ref: r, metric: 'gens', delta: 2 } }, atFour)).toBe('out_of_range');
    expect(v({ type: 'metric.inc', payload: { ref: r, metric: 'gens', delta: -4 } }, atFour)).toBeNull();
    const running: EventInput[] = [{ type: 'timer.start', payload: { ref: r, metric: 'chase2' } }];
    expect(v({ type: 'metric.inc', payload: { ref: r, metric: 'chase2', delta: 1 } }, running)).toBe('timer_running');
  });

  it('metric.set: out_of_range; allowed while a timer runs', () => {
    expect(v({ type: 'metric.set', payload: { ref: r, metric: 'hookStages', value: 12 } })).toBeNull();
    expect(v({ type: 'metric.set', payload: { ref: r, metric: 'hookStages', value: 13 } })).toBe('out_of_range');
    expect(v({ type: 'metric.set', payload: { ref: r, metric: 'zz', value: 1 } })).toBe('unknown_metric');
    expect(v({ type: 'metric.set', payload: { ref: ref('zz'), metric: 'gens', value: 1 } })).toBe('unknown_half');
    const running: EventInput[] = [{ type: 'timer.start', payload: { ref: r, metric: 'chase2' } }];
    expect(v({ type: 'metric.set', payload: { ref: r, metric: 'chase2', value: 1000 } }, running)).toBeNull();
  });

  it('timer.start / timer.stop: not_a_timer, timer_running, timer_not_running', () => {
    expect(v({ type: 'timer.start', payload: { ref: r, metric: 'chase2' } })).toBeNull();
    expect(v({ type: 'timer.start', payload: { ref: r, metric: 'gens' } })).toBe('not_a_timer');
    expect(v({ type: 'timer.stop', payload: { ref: r, metric: 'gens' } })).toBe('not_a_timer');
    expect(v({ type: 'timer.stop', payload: { ref: r, metric: 'chase2' } })).toBe('timer_not_running');
    expect(v({ type: 'timer.start', payload: { ref: r, metric: 'zz' } })).toBe('unknown_metric');
    expect(v({ type: 'timer.stop', payload: { ref: ref('zz'), metric: 'chase2' } })).toBe('unknown_half');
    const running: EventInput[] = [{ type: 'timer.start', payload: { ref: r, metric: 'chase2' } }];
    expect(v({ type: 'timer.start', payload: { ref: r, metric: 'chase2' } }, running)).toBe('timer_running');
    expect(v({ type: 'timer.stop', payload: { ref: r, metric: 'chase2' } }, running)).toBeNull();
    // timer state is per half
    expect(v({ type: 'timer.start', payload: { ref: ref('m1', 0, 1), metric: 'chase2' } }, running)).toBeNull();
  });

  it('game.setMap / game.declareWinner: unknown_game', () => {
    expect(v({ type: 'game.setMap', payload: { matchupId: 'm1', game: 2, map: 'x' } })).toBeNull();
    expect(v({ type: 'game.setMap', payload: { matchupId: 'm1', game: 3, map: 'x' } })).toBe('unknown_game');
    expect(v({ type: 'game.declareWinner', payload: { matchupId: 'm1', game: 0, winner: 'draw' } })).toBeNull();
    expect(v({ type: 'game.declareWinner', payload: { matchupId: 'zz', game: 0, winner: 'a' } })).toBe('unknown_game');
  });

  describe('hook stages vs fresh hooks (issue #7)', () => {
    const setStats = (stages: number, fresh: number, half: 0 | 1 = 0): EventInput[] => [
      { type: 'metric.set', payload: { ref: ref('m1', 0, half), metric: 'hookStages', value: stages } },
      { type: 'metric.set', payload: { ref: ref('m1', 0, half), metric: 'freshHooks', value: fresh } },
    ];
    const declare = (winner: 'a' | 'b' | 'draw' | null, confirmInconsistent?: true): EventInput => ({
      type: 'game.declareWinner',
      payload: { matchupId: 'm1', game: 0, winner, ...(confirmInconsistent ? { confirmInconsistent } : {}) },
    });
    it('presses and undo are never checked, in either order', () => {
      const inc = (metric: string, delta = 1): EventInput => ({ type: 'metric.inc', payload: { ref: r, metric, delta } });
      expect(v(inc('hookStages'))).toBeNull();
      expect(v(inc('freshHooks'))).toBeNull();
      expect(v(inc('hookStages'), setStats(4, 1))).toBeNull();
      expect(v(inc('freshHooks', -1), setStats(1, 1))).toBeNull();
      expect(v({ type: 'metric.set', payload: { ref: r, metric: 'hookStages', value: 5 } }, setStats(3, 1))).toBeNull();
      // Undoing the fresh hook of a first hook leaves 1 stage / 0 fresh.
      const p = proj(setStats(1, 1));
      expect(validateAgainstState(p, { type: 'revoke', payload: { seq: p.cursor } })).toBeNull();
    });

    it('game.declareWinner: inconsistent_stats unless confirmed; clearing is always ok', () => {
      expect(v(declare('a'), setStats(5, 2))).toBeNull();
      expect(v(declare('a'), setStats(5, 1))).toBe('inconsistent_stats');
      expect(v(declare('draw'), setStats(1, 2, 1))).toBe('inconsistent_stats');
      expect(v(declare('a', true), setStats(5, 1))).toBeNull();
      expect(v(declare(null), setStats(5, 1))).toBeNull();
    });

    it('penalties are left out', () => {
      const penalized: EventInput[] = [
        { type: 'config.set', payload: { hookPenalty: { enabled: true, unit: 0.5 } } },
        ...setStats(3, 1),
        { type: 'half.setKiller', payload: { ref: r, killer: 'a' } },
        { type: 'half.setPenalty', payload: { ref: r, survivor: 4 } },
      ];
      expect(v(declare('a'), penalized)).toBeNull();
    });

    it('organizer setting: off allows stages without a hook, still refuses more fresh hooks than stages', () => {
      const offCfg: EventInput = { type: 'config.set', payload: { hookStatsCheck: false } };
      expect(v(declare('a'), [offCfg, ...setStats(6, 1)])).toBeNull();
      expect(v(declare('a'), [offCfg, ...setStats(1, 2)])).toBe('inconsistent_stats');
    });
  });

  it('config.set: an optional metric that is turned on cannot share its id with a custom metric', () => {
    const custom: MetricDef = { ...chase, id: 'escapes' };
    const set = (payload: Extract<EventInput, { type: 'config.set' }>['payload']): EventInput => ({ type: 'config.set', payload });
    const on = { deathHooks: false, escapes: true };
    expect(v(set({ customMetrics: [custom] }))).toBeNull();
    expect(v(set({ customMetrics: [custom], optionalMetrics: on }))).toBe('duplicate_metric');
    expect(v(set({ optionalMetrics: on }), [set({ customMetrics: [custom] })])).toBe('duplicate_metric');
    expect(v(set({ customMetrics: [custom] }), [set({ optionalMetrics: on })])).toBe('duplicate_metric');
    expect(v(set({ optionalMetrics: { deathHooks: true, escapes: false } }), [set({ customMetrics: [custom] })])).toBeNull();
    expect(v(set({ mode: '1v1', optionalMetrics: on, customMetrics: [custom] }))).toBeNull();
  });

  describe('game.declareWinner against the winner rule', () => {
    const put = (half: 0 | 1, metric: string, value: number): EventInput => ({ type: 'metric.set', payload: { ref: ref('m1', 0, half), metric, value } });
    const rule: EventInput = { type: 'config.set', payload: { winnerRule: { order: ['gens', 'hookStages'] } } };
    // Half 0: a is killer with 3 stages; half 1: b is killer with 2 stages. Team a wins by rule.
    const played: EventInput[] = [
      { type: 'half.setKiller', payload: { ref: r, killer: 'a' } },
      ...[put(0, 'hookStages', 3), put(0, 'freshHooks', 1), put(1, 'hookStages', 2), put(1, 'freshHooks', 1)],
    ];
    const declare = (winner: 'a' | 'b' | 'draw' | null, flags: { confirmInconsistent?: true; confirmRuleMismatch?: true } = {}): EventInput => ({
      type: 'game.declareWinner',
      payload: { matchupId: 'm1', game: 0, winner, ...flags },
    });

    it('winner_rule_mismatch unless it agrees, is confirmed or clears the winner', () => {
      expect(v(declare('b'), played)).toBeNull(); // no rule
      expect(v(declare('a'), [rule, ...played])).toBeNull();
      expect(v(declare('b'), [rule, ...played])).toBe('winner_rule_mismatch');
      expect(v(declare('draw'), [rule, ...played])).toBe('winner_rule_mismatch');
      expect(v(declare('b', { confirmRuleMismatch: true }), [rule, ...played])).toBeNull();
      expect(v(declare(null), [rule, ...played])).toBeNull();
      expect(v(declare('b'), [rule])).toBeNull(); // nothing entered: a forfeit
    });

    it('each problem needs its own confirm', () => {
      const both = [rule, ...played, put(0, 'freshHooks', 4)];
      expect(v(declare('b'), both)).toBe('inconsistent_stats');
      expect(v(declare('b', { confirmInconsistent: true }), both)).toBe('winner_rule_mismatch');
      expect(v(declare('b', { confirmRuleMismatch: true }), both)).toBe('inconsistent_stats');
      expect(v(declare('b', { confirmInconsistent: true, confirmRuleMismatch: true }), both)).toBeNull();
    });
  });

  it('game.declareWinner checks the unpowered rule only for halves with stats', () => {
    const cfg: EventInput = { type: 'config.set', payload: { unpoweredFullHooksCheck: true } };
    const declare: EventInput = { type: 'game.declareWinner', payload: { matchupId: 'm1', game: 0, winner: 'a' } };
    expect(v(declare, [cfg])).toBeNull();
    const gens = (value: number): EventInput => ({ type: 'metric.set', payload: { ref: r, metric: 'gens', value } });
    expect(v(declare, [cfg, gens(4)])).toBe('inconsistent_stats');
    expect(v(declare, [cfg, gens(5)])).toBeNull();
    expect(v(declare, [gens(4)])).toBeNull();
  });

  it('matchup.declareWinner: unknown_matchup', () => {
    expect(v({ type: 'matchup.declareWinner', payload: { matchupId: 'm1', winner: 'a' } })).toBeNull();
    expect(v({ type: 'matchup.declareWinner', payload: { matchupId: 'zz', winner: 'a' } })).toBe('unknown_matchup');
  });

  it('stage.declareResults: unknown_stage, unknown_group, unknown_team', () => {
    expect(v({ type: 'stage.declareResults', payload: { stageId: 's1', groupId: 'g1', ranks: ['t1'], advancers: ['t1'] } })).toBeNull();
    expect(v({ type: 'stage.declareResults', payload: { stageId: 'zz' } })).toBe('unknown_stage');
    expect(v({ type: 'stage.declareResults', payload: { stageId: 's2', groupId: 'g1' } })).toBe('unknown_group');
    expect(v({ type: 'stage.declareResults', payload: { stageId: 's1', groupId: 'zz' } })).toBe('unknown_group');
    expect(v({ type: 'stage.declareResults', payload: { stageId: 's1', ranks: ['zz'] } })).toBe('unknown_team');
    expect(v({ type: 'stage.declareResults', payload: { stageId: 's1', advancers: ['t1', 'zz'] } })).toBe('unknown_team');
  });

  it('revoke: unknown_entry, already_revoked; revoke of a revoke (redo) ok', () => {
    // base log has 8 entries
    const p = proj();
    expect(p.cursor).toBe(8);
    expect(validateAgainstState(p, { type: 'revoke', payload: { seq: 8 } })).toBeNull();
    expect(validateAgainstState(p, { type: 'revoke', payload: { seq: 99 } })).toBe('unknown_entry');

    const log = new LogBuilder();
    log.addAll(basicSetup()); // 1..5
    log.add({ type: 'metric.inc', payload: { ref: r, metric: 'gens', delta: 1 } }); // 6
    log.add({ type: 'revoke', payload: { seq: 6 } }); // 7
    const q = new Projector(log.entries);
    expect(validateAgainstState(q, { type: 'revoke', payload: { seq: 6 } })).toBe('already_revoked');
    expect(validateAgainstState(q, { type: 'revoke', payload: { seq: 7 } })).toBeNull();
    log.add({ type: 'revoke', payload: { seq: 7 } }); // 8 redo
    const q2 = new Projector(log.entries);
    expect(validateAgainstState(q2, { type: 'revoke', payload: { seq: 7 } })).toBe('already_revoked');
    expect(validateAgainstState(q2, { type: 'revoke', payload: { seq: 6 } })).toBeNull();
    expect(validateAgainstState(q2, { type: 'revoke', payload: { seq: 8 } })).toBeNull();
  });
});
