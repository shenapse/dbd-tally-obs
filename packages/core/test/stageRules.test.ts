import { describe, expect, it } from 'vitest';
import {
  allMetrics,
  configForMatchup,
  configForStage,
  configSeedEvents,
  evaluateWinnerRule,
  EventInputSchema,
  gameStatsIssues,
  groupMetrics,
  groupStandings,
  metricsFor,
  normalizeStageRules,
  overlayData,
  placeholderCatalog,
  Projector,
  renderTextFormat,
  sideTotals,
  validateAgainstState,
  type EventInput,
  type MetricDef,
  type StageRules,
  type TextFormat,
} from '../src';
import { basicSetup, LogBuilder, matchup, ref, stage, tslot } from './helpers';

const setRules = (stageId: string, rules: StageRules | null): EventInput => ({ type: 'stage.setRules', payload: { stageId, rules } });
const group = (id: string, stageId: string, teamIds: string[] = ['t1', 't2', 't3']): EventInput => ({ type: 'group.upsert', payload: { id, stageId, label: { primary: id }, order: 0, teamIds } });
const set = (m: string, half: 0 | 1, metric: string, value: number): EventInput => ({ type: 'metric.set', payload: { ref: ref(m, 0, half), metric, value } });
const killer = (m: string): EventInput => ({ type: 'half.setKiller', payload: { ref: ref(m), killer: 'a' } });
const custom = (id: string): MetricDef => ({ id, label: { primary: id }, kind: 'count', side: 'killer', min: 0, max: 9 });

/** t1..t3; stage s1 with m1, stage s2 with m2 (both t1 vs t2). */
function proj(...extra: EventInput[]): Projector {
  const log = new LogBuilder();
  log.addAll([...basicSetup(), stage('s2', 'custom', 1), matchup('m2', 's2', tslot('t1'), tslot('t2')), ...extra]);
  return new Projector(log.entries);
}
const check = (ev: EventInput, ...extra: EventInput[]) => validateAgainstState(proj(...extra), ev);

describe('effective config', () => {
  it('is the event config itself without overrides or for an unknown stage', () => {
    const { state } = proj();
    expect(configForStage(state, 's1')).toBe(state.config);
    expect(configForStage(state, 'nope')).toBe(state.config);
    expect(configForMatchup(state, undefined)).toBe(state.config);
  });

  it('merges field by field and follows later changes of inherited settings', () => {
    const { state } = proj(
      setRules('s1', { optionalMetrics: { escapes: true }, hookStatsCheck: false }),
      { type: 'config.set', payload: { optionalMetrics: { deathHooks: true, escapes: false }, unpoweredFullHooksCheck: true, winnerRule: { order: ['gens'] } } },
    );
    expect(configForMatchup(state, state.matchups.m1)).toMatchObject({
      optionalMetrics: { deathHooks: true, escapes: true },
      hookStatsCheck: false,
      unpoweredFullHooksCheck: true,
      winnerRule: { order: ['gens'] },
    });
    expect(configForMatchup(state, state.matchups.m2)).toBe(state.config);
    expect(state.config.optionalMetrics.escapes).toBe(false);
  });

  it('winnerRule: absent inherits, null is none, a rule replaces', () => {
    const event: EventInput = { type: 'config.set', payload: { winnerRule: { order: ['gens'] } } };
    const rule = (rules: StageRules) => configForStage(proj(event, setRules('s1', rules)).state, 's1').winnerRule;
    expect(rule({ hookStatsCheck: true })).toEqual({ order: ['gens'] });
    expect(rule({ winnerRule: null })).toBeNull();
    expect(rule({ winnerRule: { order: ['hookStages'] } })).toEqual({ order: ['hookStages'] });
  });

  it('normalizes empty overrides away, but keeps false and null', () => {
    for (const r of [null, undefined, {}, { optionalMetrics: {} }, { optionalMetrics: { escapes: undefined }, winnerRule: undefined }]) expect(normalizeStageRules(r)).toBeUndefined();
    const kept = { optionalMetrics: { escapes: false }, hookStatsCheck: false, winnerRule: null };
    expect(normalizeStageRules(kept)).toEqual(kept);
  });
});

describe('reducer', () => {
  it('stage.setRules replaces all overrides; empty ones remove the field; unknown stages are ignored', () => {
    expect(proj(setRules('s1', { hookStatsCheck: false }), setRules('s1', { winnerRule: null })).state.stages.s1!.rules).toEqual({ winnerRule: null });
    for (const empty of [null, {}, { optionalMetrics: {} }]) expect(proj(setRules('s1', { hookStatsCheck: false }), setRules('s1', empty)).state.stages.s1).not.toHaveProperty('rules');
    expect(proj(setRules('zz', { hookStatsCheck: false })).state.stages).not.toHaveProperty('zz');
  });

  it('stage.upsert keeps the rules and never sets them', () => {
    const rules = { hookStatsCheck: false };
    const p = proj(setRules('s1', rules), stage('s1', 'single_elim', 5));
    expect(p.state.stages.s1).toMatchObject({ kind: 'single_elim', order: 5, rules });
    const smuggled = { ...stage('s2'), payload: { ...(stage('s2').payload as object), rules } } as EventInput;
    expect(proj(smuggled).state.stages.s2).not.toHaveProperty('rules');
    expect(EventInputSchema.parse(smuggled).payload).not.toHaveProperty('rules');
  });

  it('applies metrics by the stage of the matchup, and keeps values of a metric turned off later', () => {
    const p = proj(setRules('s1', { optionalMetrics: { escapes: true } }), set('m1', 0, 'escapes', 2), set('m2', 0, 'escapes', 2), setRules('s1', null));
    expect(p.state.matchups.m1!.games[0]!.halves[0].values).toEqual({ escapes: 2 });
    expect(p.state.matchups.m2!.games[0]!.halves[0].values).toEqual({});
  });

  it('undoing stage.setRules restores the previous rules', () => {
    const p = proj(setRules('s1', { hookStatsCheck: false }), setRules('s1', null));
    p.append([{ type: 'revoke', payload: { seq: p.cursor }, seq: p.cursor + 1, ts: 1e6, actor: 'x' }]);
    expect(p.state.stages.s1!.rules).toEqual({ hookStatsCheck: false });
  });
});

describe('validation', () => {
  it('unknown_metric depends on the stage, in both directions', () => {
    const on = setRules('s1', { optionalMetrics: { escapes: true } });
    expect(check(set('m1', 0, 'escapes', 1), on)).toBeNull();
    expect(check(set('m2', 0, 'escapes', 1), on)).toBe('unknown_metric');
    const evOn: EventInput = { type: 'config.set', payload: { optionalMetrics: { deathHooks: false, escapes: true } } };
    const inc = (m: string): EventInput => ({ type: 'metric.inc', payload: { ref: ref(m), metric: 'escapes', delta: 1 } });
    expect(check(inc('m1'), evOn, setRules('s1', { optionalMetrics: { escapes: false } }))).toBe('unknown_metric');
    expect(check(inc('m2'), evOn, setRules('s1', { optionalMetrics: { escapes: false } }))).toBeNull();
  });

  it('the same stats pass or fail the stats check by stage', () => {
    const data = ['m1', 'm2'].flatMap((m) => [killer(m), set(m, 0, 'hookStages', 9), set(m, 0, 'freshHooks', 1), set(m, 1, 'hookStages', 12), set(m, 1, 'freshHooks', 4)]);
    const evs = [...data, setRules('s1', { hookStatsCheck: false })];
    const declare = (matchupId: string): EventInput => ({ type: 'game.declareWinner', payload: { matchupId, game: 0, winner: 'a' } });
    expect(check(declare('m1'), ...evs)).toBeNull();
    expect(check(declare('m2'), ...evs)).toBe('inconsistent_stats');
    const unpowered = [...data, setRules('s1', { hookStatsCheck: false, unpoweredFullHooksCheck: true })];
    expect(check(declare('m1'), ...unpowered)).toBe('inconsistent_stats');
    const { state } = proj(...unpowered);
    const issues = (m: string) => gameStatsIssues(configForMatchup(state, state.matchups[m]), state.matchups[m]!.games[0]!).map((x) => x.issue.rule);
    expect([issues('m1'), issues('m2')]).toEqual([['stagesUnpowered'], ['stagesOverFresh']]);
  });

  it('the same stats give another winner by rule per stage; metrics that are off are skipped', () => {
    const data = ['m1', 'm2'].flatMap((m) => [killer(m), set(m, 0, 'gens', 5), set(m, 1, 'gens', 4), set(m, 0, 'hookStages', 2), set(m, 0, 'freshHooks', 2), set(m, 1, 'hookStages', 1), set(m, 1, 'freshHooks', 1)]);
    const event: EventInput = { type: 'config.set', payload: { winnerRule: { order: ['gens'] } } };
    const declare = (matchupId: string, winner: 'a' | 'b'): EventInput => ({ type: 'game.declareWinner', payload: { matchupId, game: 0, winner } });
    const evs = [...data, event, setRules('s1', { winnerRule: { order: ['escapes', 'hookStages'] } })];
    expect([check(declare('m1', 'a'), ...evs), check(declare('m1', 'b'), ...evs)]).toEqual([null, 'winner_rule_mismatch']);
    expect([check(declare('m2', 'a'), ...evs), check(declare('m2', 'b'), ...evs)]).toEqual(['winner_rule_mismatch', null]);
    expect(check(declare('m1', 'b'), ...data, event, setRules('s1', { winnerRule: null }))).toBeNull();
    const { state } = proj(...evs);
    expect(evaluateWinnerRule(configForMatchup(state, state.matchups.m1), state.matchups.m1!.games[0]!)).toMatchObject({ winner: 'a', decidingMetric: 'hookStages' });
  });

  it('stage.setRules: unknown_stage; a winner rule may name metrics that are off', () => {
    expect(check(setRules('zz', null))).toBe('unknown_stage');
    expect(check(setRules('s1', { winnerRule: { order: ['escapes', 'gone'] } }))).toBeNull();
    expect(EventInputSchema.safeParse(setRules('s1', { winnerRule: { order: ['gens', 'gens'] } })).success).toBe(false);
  });

  it('duplicate_metric over the event and all stages', () => {
    const own: EventInput = { type: 'config.set', payload: { customMetrics: [custom('escapes')] } };
    expect(check(setRules('s1', { optionalMetrics: { escapes: true } }), own)).toBe('duplicate_metric');
    expect(check(setRules('s1', { optionalMetrics: { escapes: false, deathHooks: true } }), own)).toBeNull();
    const on = setRules('s2', { optionalMetrics: { escapes: true } });
    expect(check(own, on)).toBe('duplicate_metric');
    expect(check(own, on, setRules('s2', null))).toBeNull();
    // Turning it off for the event doesn't help while a stage has it on.
    expect(check({ type: 'config.set', payload: { customMetrics: [custom('escapes')], optionalMetrics: { deathHooks: false, escapes: false } } }, on)).toBe('duplicate_metric');
    expect(check({ type: 'config.set', payload: { defaultBestOf: 5 } }, on)).toBeNull();
  });

  it('group.upsert: no stage change while the group has matchups', () => {
    const withMatchup = [group('g1', 's1'), matchup('m3', 's1', tslot('t1'), tslot('t2'), { groupId: 'g1' })];
    expect(check(group('g1', 's2'), ...withMatchup)).toBe('group_has_matchups');
    expect(check(group('g1', 's1', ['t1']), ...withMatchup)).toBeNull();
    expect(check(group('g1', 's2'), group('g1', 's1'))).toBeNull();
    expect(check(group('g1', 's2'), ...withMatchup, { type: 'matchup.remove', payload: { id: 'm3' } })).toBeNull();
  });
});

describe('totals and group tables', () => {
  const evs = [
    group('g1', 's1'),
    matchup('m3', 's1', tslot('t1'), tslot('t2'), { groupId: 'g1' }),
    setRules('s1', { optionalMetrics: { escapes: true } }),
    killer('m3'),
    set('m3', 0, 'escapes', 2),
  ];
  const ids = (l: { id: string }[]) => l.map((m) => m.id);

  it('use the metrics of the stage; teams without a matchup have 0', () => {
    const { state } = proj(...evs);
    expect(sideTotals(state, state.matchups.m3!, 'b')).toMatchObject({ escapes: 2 });
    expect(sideTotals(state, state.matchups.m2!, 'b')).not.toHaveProperty('escapes');
    expect(ids(groupMetrics(state, 'g1'))).toEqual(['gens', 'hookStages', 'freshHooks', 'escapes']);
    expect(groupStandings(state, 'g1').map((r) => [r.teamId, r.totals.escapes])).toEqual([['t1', 0], ['t2', 2], ['t3', 0]]);
  });

  it('a table over several stages shows the union, blank where the metric is off', () => {
    // Possible in logs from before group_has_matchups, or after an undo.
    const { state } = proj(...evs, group('g1', 's2', ['t1', 't2', 't3']), matchup('m4', 's2', tslot('t3'), tslot(null), { groupId: 'g1' }));
    expect(ids(groupMetrics(state, 'g1'))).toContain('escapes');
    expect(groupStandings(state, 'g1').map((r) => r.totals.escapes)).toEqual([0, 2, undefined]);
    const g = overlayData(state, { cursor: 0, delayMs: 0, now: 0 }, { focus: 'g1' }).groups[0]!;
    expect(ids(g.metrics)).toEqual(ids(g.rows[0]!.totals));
    expect(g.rows.map((r) => r.totals.find((x) => x.id === 'escapes')!.value)).toEqual([0, 2, null]);
  });
});

describe('overlays and texts', () => {
  const evs = [setRules('s1', { optionalMetrics: { escapes: true } }), ...['m1', 'm2'].flatMap((m) => [killer(m), set(m, 0, 'gens', 3)]), set('m1', 0, 'escapes', 1)];

  it('overlay data lists the metrics of the matchup\'s stage', () => {
    const { state } = proj(...evs);
    const of = (id: string) => overlayData(state, { cursor: 0, delayMs: 0, now: 0 }, { matchup: id }).matchup!;
    expect(of('m1').b.metrics.map((x) => x.id)).toEqual(['gens', 'escapes']);
    expect(of('m2').b.metrics.map((x) => x.id)).toEqual(['gens']);
    expect(of('m1').metrics.map((x) => x.id)).toEqual(metricsFor(configForStage(state, 's1')).map((x) => x.id));
    expect(of('m2').metrics.map((x) => x.id)).not.toContain('escapes');
    expect(JSON.stringify(of('m1'))).not.toContain('winnerRule');
  });

  it('the placeholder catalog has the metrics of all stages and marks stage-only ones', () => {
    const { state } = proj(...evs);
    expect(allMetrics(state).map((m) => m.id)).toContain('escapes');
    const cat = placeholderCatalog(state, 'audience');
    expect(cat.find((p) => p.name === 'S.escapes')).toMatchObject({ stageOnly: true });
    expect(cat.find((p) => p.name === 'S.gens')).not.toHaveProperty('stageOnly');
    expect(placeholderCatalog(proj().state, 'audience').some((p) => p.name === 'S.escapes')).toBe(false);
  });

  it('a metric that is off in the stage is empty, so its [[ ]] part drops out', () => {
    const { state } = proj(...evs);
    const f: TextFormat = { id: 'x', name: { primary: 'x' }, level: 'half', en: { full: '{S.gens} gens[[, {S.escapes} out]] ({survivorStats})', statItem: '{label}={value}', statSep: ' ', playerSep: '', gameItem: '', gameSep: '' } };
    const show = (matchupId: string) => renderTextFormat(state, f, { matchupId, game: 0, half: 0 }, 'en', 'audience')!.text;
    expect(show('m1')).toBe('3 gens, 1 out (Gens=3 Escapes=1)');
    expect(show('m2')).toBe('3 gens (Gens=3)');
  });
});

describe('configSeedEvents', () => {
  it('copies stage rules in events that validate in order', () => {
    const rules: StageRules = { optionalMetrics: { deathHooks: true }, unpoweredFullHooksCheck: true, winnerRule: null };
    const src = proj(setRules('s1', rules));
    const copy = new Projector();
    configSeedEvents(src.state).forEach((ev, i) => {
      expect(validateAgainstState(copy, ev)).toBeNull();
      expect(EventInputSchema.safeParse(ev).success).toBe(true);
      copy.append([{ ...ev, seq: i + 1, ts: i, actor: 'x' }]);
    });
    expect(copy.state.stages).toEqual(src.state.stages);
    expect(copy.state.stages.s1!.rules).toEqual(rules);
  });
});
