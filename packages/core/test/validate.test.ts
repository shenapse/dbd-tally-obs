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
