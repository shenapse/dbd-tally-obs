import { describe, expect, it } from 'vitest';
import {
  compareGame,
  creditedSide,
  DEFAULT_CONFIG,
  emptyHalf,
  groupStandings,
  groupsOfStage,
  hasMatchData,
  isInProgress,
  isSeriesSettled,
  isTimerRunning,
  matchupNumber,
  matchupContext,
  metricById,
  metricValue,
  otherSide,
  reduce,
  resolveSlot,
  retargetedMatchups,
  seriesScore,
  sideTotals,
  sortedMatchups,
  sortedStages,
  suggestedGameHalf,
  text,
  winnerTrailsSeries,
  type EventInput,
  type Half,
  type MetricDef,
  type TournamentState,
} from '../src';
import { LogBuilder, fslot, matchup, ref, stage, team, tslot } from './helpers';

const state = (evs: EventInput[]): TournamentState => {
  const l = new LogBuilder();
  l.addAll(evs);
  return reduce(l.entries);
};
const win = (matchupId: string, winner: 'a' | 'b' | null): EventInput => ({ type: 'matchup.declareWinner', payload: { matchupId, winner } });
const gens = metricById({ mode: '1v4', customMetrics: [] }, 'gens')!;
const hooks = metricById({ mode: '1v4', customMetrics: [] }, 'hookStages')!;
const chase = metricById({ mode: '1v1', customMetrics: [] }, 'chaseTimeMs')!;

describe('text', () => {
  it('picks the language, falls back to primary', () => {
    expect(text({ primary: 'P', en: 'E', ja: 'J' }, 'ja')).toBe('J');
    expect(text({ primary: 'P', en: 'E' }, 'ja')).toBe('P');
    expect(text({ primary: 'P', ja: '   ' }, 'ja')).toBe('P');
    expect(text(undefined, 'en')).toBe('');
    expect(text(null, 'en')).toBe('');
    expect(otherSide('a')).toBe('b');
    expect(otherSide('b')).toBe('a');
  });
});

describe('resolveSlot', () => {
  // bracket: sf1 (t1 v t2), sf2 (t3 v t4), final (W sf1 v W sf2), third (L sf1 v L sf2)
  const bracket: EventInput[] = [
    ...['t1', 't2', 't3', 't4', 't5'].map(team),
    stage('s'),
    matchup('sf1', 's', tslot('t1'), tslot('t2')),
    matchup('sf2', 's', tslot('t3'), tslot('t4')),
    matchup('final', 's', fslot('sf1'), fslot('sf2')),
    matchup('third', 's', fslot('sf1', 'loser'), fslot('sf2', 'loser')),
    matchup('after', 's', fslot('final', 'loser'), tslot(null)),
  ];

  it('fixed teams and TBD', () => {
    const s = state(bracket);
    expect(resolveSlot(s, s.matchups.sf1!, 'a')).toBe('t1');
    expect(resolveSlot(s, s.matchups.after!, 'b')).toBeNull();
  });

  it('undeclared source resolves to null', () => {
    const s = state(bracket);
    expect(resolveSlot(s, s.matchups.final!, 'a')).toBeNull();
    expect(resolveSlot(s, s.matchups.third!, 'a')).toBeNull();
  });

  it('winner / loser auto-fill, chained', () => {
    const s = state([...bracket, win('sf1', 'b'), win('sf2', 'a'), win('final', 'a')]);
    expect(resolveSlot(s, s.matchups.final!, 'a')).toBe('t2');
    expect(resolveSlot(s, s.matchups.final!, 'b')).toBe('t3');
    expect(resolveSlot(s, s.matchups.third!, 'a')).toBe('t1');
    expect(resolveSlot(s, s.matchups.third!, 'b')).toBe('t4');
    // loser of final = side b of final = winner of sf2
    expect(resolveSlot(s, s.matchups.after!, 'a')).toBe('t3');
  });

  it('override beats fixed team and source; overrides propagate downstream; null clears', () => {
    const s = state([
      ...bracket,
      { type: 'slot.override', payload: { matchupId: 'sf1', side: 'a', teamId: 't5' } },
      { type: 'slot.override', payload: { matchupId: 'final', side: 'b', teamId: 't4' } },
      win('sf1', 'a'),
    ]);
    expect(resolveSlot(s, s.matchups.sf1!, 'a')).toBe('t5');
    expect(resolveSlot(s, s.matchups.final!, 'a')).toBe('t5');
    expect(resolveSlot(s, s.matchups.final!, 'b')).toBe('t4'); // sf2 not declared, override wins anyway
    const s2 = state([...bracket, { type: 'slot.override', payload: { matchupId: 'sf1', side: 'a', teamId: 't5' } }, { type: 'slot.override', payload: { matchupId: 'sf1', side: 'a', teamId: null } }]);
    expect(resolveSlot(s2, s2.matchups.sf1!, 'a')).toBe('t1');
  });

  it('vanished source and cyclic references resolve to null', () => {
    const s = state([...bracket, win('sf1', 'a'), { type: 'matchup.remove', payload: { id: 'sf1' } }]);
    expect(resolveSlot(s, s.matchups.final!, 'a')).toBeNull();
    const cyc = state([
      stage('s'),
      matchup('x', 's', tslot(null), tslot(null)),
      matchup('y', 's', fslot('x'), tslot(null)),
      matchup('x', 's', fslot('y'), tslot(null)),
      win('x', 'a'),
      win('y', 'a'),
    ]);
    expect(resolveSlot(cyc, cyc.matchups.x!, 'a')).toBeNull();
  });
});

describe('seriesScore', () => {
  it('counts declared game winners only', () => {
    const s = state([
      team('t1'),
      team('t2'),
      stage('s'),
      matchup('m', 's', tslot('t1'), tslot('t2'), { bestOf: 5 }),
      { type: 'metric.inc', payload: { ref: ref('m', 3), metric: 'gens', delta: 5 } },
      { type: 'game.declareWinner', payload: { matchupId: 'm', game: 0, winner: 'a' } },
      { type: 'game.declareWinner', payload: { matchupId: 'm', game: 1, winner: 'b' } },
      { type: 'game.declareWinner', payload: { matchupId: 'm', game: 2, winner: 'draw' } },
      { type: 'game.declareWinner', payload: { matchupId: 'm', game: 4, winner: 'a' } },
    ]);
    expect(seriesScore(s.matchups.m!)).toEqual({ a: 2, b: 1, draws: 1, declared: 4 });
  });
});

describe('creditedSide / metricValue', () => {
  it('credits killer metrics to the killer side and survivor metrics to the other', () => {
    const h: Half = { ...emptyHalf(), killer: 'a' };
    expect(creditedSide(h, hooks)).toBe('a');
    expect(creditedSide(h, gens)).toBe('b');
    expect(creditedSide({ ...h, killer: 'b' }, hooks)).toBe('b');
    expect(creditedSide({ ...h, killer: 'b' }, gens)).toBe('a');
    expect(creditedSide(emptyHalf(), gens)).toBeNull();
  });

  it('metricValue: stored value, running timer measured at viewTs, clamped to max', () => {
    const h: Half = { killer: 'a', values: { chaseTimeMs: 1000, gens: 3 }, timers: { chaseTimeMs: 10_000 } };
    expect(metricValue(h, gens)).toBe(3);
    expect(metricValue(emptyHalf(), gens)).toBe(0);
    expect(metricValue(h, chase)).toBe(1000); // no viewTs → stored value
    expect(metricValue(h, chase, 12_500)).toBe(3500);
    expect(metricValue(h, chase, 9_000)).toBe(1000); // viewTs before start never negative
    expect(metricValue(h, chase, 10_000 + 10 * 3_600_000)).toBe(chase.max);
    expect(isTimerRunning(h, 'chaseTimeMs')).toBe(true);
    expect(isTimerRunning(h, 'gens')).toBe(false);
  });
});

describe('sideTotals', () => {
  it('sums credited metrics across games and halves, including running timers', () => {
    const s = state([
      { type: 'config.set', payload: { mode: '1v1', customMetrics: [{ id: 'downs', label: { primary: 'Downs' }, kind: 'count', side: 'killer', min: 0, max: 10 }] } },
      team('t1'),
      team('t2'),
      stage('s'),
      matchup('m', 's', tslot('t1'), tslot('t2')),
      { type: 'half.setKiller', payload: { ref: ref('m', 0, 0), killer: 'a' } }, // half1: b kills
      { type: 'half.setKiller', payload: { ref: ref('m', 1, 0), killer: 'b' } }, // half1: a kills
      { type: 'metric.set', payload: { ref: ref('m', 0, 0), metric: 'chaseTimeMs', value: 1000 } }, // → b (survivor)
      { type: 'metric.set', payload: { ref: ref('m', 0, 1), metric: 'chaseTimeMs', value: 2000 } }, // → a
      { type: 'metric.set', payload: { ref: ref('m', 1, 0), metric: 'chaseTimeMs', value: 4000 } }, // → a
      { type: 'metric.set', payload: { ref: ref('m', 0, 0), metric: 'downs', value: 2 } }, // → a (killer)
      { type: 'metric.set', payload: { ref: ref('m', 1, 1), metric: 'downs', value: 3 } }, // → a (killer in half 1 of game 1)
      { type: 'metric.set', payload: { ref: ref('m', 2, 0), metric: 'downs', value: 9 } }, // no killer → uncredited
    ]);
    const m = s.matchups.m!;
    expect(sideTotals(s, m, 'a')).toEqual({ chaseTimeMs: 6000, downs: 5 });
    expect(sideTotals(s, m, 'b')).toEqual({ chaseTimeMs: 1000, downs: 0 });
    // running timer in game 1 half 1 (survivor = b)
    m.games[1]!.halves[1].timers.chaseTimeMs = 50_000;
    expect(sideTotals(s, m, 'b', 53_000)).toEqual({ chaseTimeMs: 4000, downs: 0 });
    expect(sideTotals(s, m, 'b')).toEqual({ chaseTimeMs: 1000, downs: 0 });
  });
});

describe('matchupContext', () => {
  const base: EventInput[] = [
    team('t1'),
    team('t2'),
    stage('s'),
    { type: 'group.upsert', payload: { id: 'g', stageId: 's', label: { primary: 'Group A', ja: 'グループA' }, order: 0, teamIds: [] } },
    matchup('explicit', 's', tslot('t1'), tslot('t2'), { groupId: 'g', context: { primary: 'Semi', ja: '準決勝' } }),
    matchup('grouped', 's', tslot('t1'), tslot('t2'), { groupId: 'g' }),
    matchup('plain', 's', tslot('t1'), tslot('t2')),
  ];
  it('explicit context > group label > stage label, localized', () => {
    const s = state(base);
    expect(matchupContext(s, s.matchups.explicit!, 'ja')).toBe('準決勝');
    expect(matchupContext(s, s.matchups.explicit!, 'en')).toBe('Semi');
    expect(matchupContext(s, s.matchups.grouped!, 'ja')).toBe('グループA');
    expect(matchupContext(s, s.matchups.grouped!, 'en')).toBe('Group A');
    expect(matchupContext(s, s.matchups.plain!, 'ja')).toBe('ステージs');
    expect(matchupContext(s, s.matchups.plain!, 'en')).toBe('Stage s');
  });
  it('falls back when the group or stage vanished', () => {
    const s = state([...base, { type: 'group.remove', payload: { id: 'g' } }]);
    expect(matchupContext(s, s.matchups.grouped!, 'en')).toBe('Stage s');
    const orphan = { ...s.matchups.plain!, stageId: 'gone' };
    expect(matchupContext(s, orphan, 'en')).toBe('');
  });
});

describe('sortedMatchups / sortedStages / groupsOfStage', () => {
  it('sort by stage order, round, order, id', () => {
    const s = state([
      stage('late', 'custom', 2),
      stage('early', 'custom', 1),
      matchup('z', 'late', tslot(null), tslot(null), { round: 0, order: 0 }),
      matchup('b', 'early', tslot(null), tslot(null), { round: 1, order: 0 }),
      matchup('a2', 'early', tslot(null), tslot(null), { round: 0, order: 1 }),
      matchup('a1', 'early', tslot(null), tslot(null), { round: 0, order: 1 }),
      matchup('a0', 'early', tslot(null), tslot(null), { round: 0, order: 0 }),
      { type: 'group.upsert', payload: { id: 'g2', stageId: 'early', label: { primary: 'G2' }, order: 2, teamIds: [] } },
      { type: 'group.upsert', payload: { id: 'g1', stageId: 'early', label: { primary: 'G1' }, order: 1, teamIds: [] } },
      { type: 'group.upsert', payload: { id: 'gx', stageId: 'late', label: { primary: 'GX' }, order: 0, teamIds: [] } },
    ]);
    expect(sortedMatchups(s).map((m) => m.id)).toEqual(['a0', 'a1', 'a2', 'b', 'z']);
    expect(sortedMatchups(s, 'late').map((m) => m.id)).toEqual(['z']);
    expect(sortedStages(s).map((x) => x.id)).toEqual(['early', 'late']);
    expect(groupsOfStage(s, 'early').map((g) => g.id)).toEqual(['g1', 'g2']);
  });
});

describe('groupStandings', () => {
  const setup: EventInput[] = [
    ...['t1', 't2', 't3', 'outsider'].map(team),
    stage('s', 'groups'),
    { type: 'group.upsert', payload: { id: 'g', stageId: 's', label: { primary: 'G' }, order: 0, teamIds: ['t1', 't2', 't3'] } },
    matchup('m12', 's', tslot('t1'), tslot('t2'), { groupId: 'g', bestOf: 1 }),
    matchup('m13', 's', tslot('t1'), tslot('t3'), { groupId: 'g', bestOf: 1 }),
    matchup('m23', 's', tslot('t2'), tslot('t3'), { groupId: 'g', bestOf: 1 }),
    matchup('mOut', 's', tslot('t1'), tslot('outsider'), { groupId: 'g', bestOf: 1 }),
    matchup('notInGroup', 's', tslot('t1'), tslot('t2'), { bestOf: 1 }),
    // stats: m12 half0 t1 kills (a), t2 does 3 gens; t1 4 hook stages
    { type: 'half.setKiller', payload: { ref: ref('m12'), killer: 'a' } },
    { type: 'metric.set', payload: { ref: ref('m12'), metric: 'gens', value: 3 } },
    { type: 'metric.set', payload: { ref: ref('m12'), metric: 'hookStages', value: 4 } },
    { type: 'half.setKiller', payload: { ref: ref('notInGroup'), killer: 'a' } },
    { type: 'metric.set', payload: { ref: ref('notInGroup'), metric: 'hookStages', value: 12 } },
  ];

  it('unknown group → empty', () => {
    expect(groupStandings(state(setup), 'nope')).toEqual([]);
  });

  it('counts declared results and sums stats; keeps group order without declared ranks (no auto-ranking)', () => {
    const s = state([...setup, win('m12', 'b'), win('m13', 'b'), win('mOut', 'a'), win('notInGroup', 'a')]);
    const rows = groupStandings(s, 'g');
    // t3 has the best record (1-0) but the order stays the group's team order
    expect(rows.map((r) => r.teamId)).toEqual(['t1', 't2', 't3']);
    const by = Object.fromEntries(rows.map((r) => [r.teamId, r]));
    expect(by.t1).toMatchObject({ played: 3, wins: 1, losses: 2, advances: false });
    expect(by.t1!.rank).toBeUndefined();
    expect(by.t2).toMatchObject({ played: 1, wins: 1, losses: 0 });
    expect(by.t3).toMatchObject({ played: 1, wins: 1, losses: 0 });
    expect(by.t1!.totals).toMatchObject({ hookStages: 4, gens: 0, freshHooks: 0 });
    expect(by.t2!.totals).toMatchObject({ hookStages: 0, gens: 3 });
    expect(by.t3!.totals).toMatchObject({ hookStages: 0, gens: 0 });
  });

  it('declared ranks order the table; unranked teams follow; advancers flagged', () => {
    const s = state([...setup, { type: 'stage.declareResults', payload: { stageId: 's', groupId: 'g', ranks: ['t3', 't1'], advancers: ['t3'] } }]);
    const rows = groupStandings(s, 'g');
    expect(rows.map((r) => [r.teamId, r.rank, r.advances])).toEqual([
      ['t3', 1, true],
      ['t1', 2, false],
      ['t2', undefined, false],
    ]);
  });

  it('slots resolved through overrides and sources count', () => {
    const s = state([
      ...setup,
      matchup('fromSrc', 's', fslot('m12', 'loser'), tslot('t3'), { groupId: 'g', bestOf: 1 }),
      win('m12', 'a'),
      win('fromSrc', 'a'),
      { type: 'slot.override', payload: { matchupId: 'm23', side: 'a', teamId: 't1' } },
      win('m23', 'a'),
    ]);
    const by = Object.fromEntries(groupStandings(s, 'g').map((r) => [r.teamId, r]));
    expect(by.t2).toMatchObject({ played: 2, wins: 1, losses: 1 }); // lost m12, won fromSrc
    expect(by.t1).toMatchObject({ played: 2, wins: 2, losses: 0 }); // won m12 and (via override) m23
    expect(by.t3).toMatchObject({ played: 2, wins: 0, losses: 2 });
  });
});

describe('isInProgress', () => {
  it('true with data and no declared winner', () => {
    const base: EventInput[] = [team('t1'), team('t2'), stage('s'), matchup('m', 's', tslot('t1'), tslot('t2'))];
    expect(isInProgress(state(base).matchups.m!)).toBe(false);
    // sides are planned before the match
    expect(isInProgress(state([...base, { type: 'half.setKiller', payload: { ref: ref('m'), killer: 'a' } }]).matchups.m!)).toBe(false);
    expect(isInProgress(state([...base, { type: 'metric.inc', payload: { ref: ref('m', 1, 1), metric: 'gens', delta: 1 } }]).matchups.m!)).toBe(true);
    expect(isInProgress(state([...base, { type: 'metric.inc', payload: { ref: ref('m'), metric: 'gens', delta: 1 } }, win('m', 'a')]).matchups.m!)).toBe(false);
  });
});

describe('series status', () => {
  const games = (bestOf: number, ...ws: ('a' | 'b' | 'draw')[]) =>
    state([
      stage('s'),
      matchup('m', 's', tslot(null), tslot(null), { bestOf }),
      ...ws.map((winner, game): EventInput => ({ type: 'game.declareWinner', payload: { matchupId: 'm', game, winner } })),
    ]).matchups.m!;

  it('isSeriesSettled: lead out of reach or all games declared', () => {
    expect(isSeriesSettled(games(3))).toBe(false);
    expect(isSeriesSettled(games(3, 'a'))).toBe(false);
    expect(isSeriesSettled(games(3, 'a', 'a'))).toBe(true);
    expect(isSeriesSettled(games(3, 'a', 'b'))).toBe(false);
    expect(isSeriesSettled(games(3, 'a', 'draw'))).toBe(false);
    expect(isSeriesSettled(games(3, 'b', 'draw', 'draw'))).toBe(true);
    expect(isSeriesSettled(games(2, 'a', 'b'))).toBe(true);
    expect(isSeriesSettled(games(1, 'draw'))).toBe(true);
  });

  it('winnerTrailsSeries: only when the declared winner has fewer game wins', () => {
    const m = games(3, 'a', 'a');
    expect(winnerTrailsSeries(m)).toBe(false);
    expect(winnerTrailsSeries({ ...m, declaredWinner: 'a' })).toBe(false);
    expect(winnerTrailsSeries({ ...m, declaredWinner: 'b' })).toBe(true);
    expect(winnerTrailsSeries({ ...games(3), declaredWinner: 'b' })).toBe(false); // forfeit before any game
    expect(winnerTrailsSeries({ ...games(2, 'a', 'b'), declaredWinner: 'b' })).toBe(false); // tie
  });
});

describe('compareGame', () => {
  const inc = (half: 0 | 1, metric: string, delta: number): EventInput => ({ type: 'metric.inc', payload: { ref: ref('m', 0, half), metric, delta } });
  const set = (half: 0 | 1, metric: string, value: number): EventInput => ({ type: 'metric.set', payload: { ref: ref('m', 0, half), metric, value } });
  const killer = (k: 'a' | 'b' | null): EventInput => ({ type: 'half.setKiller', payload: { ref: ref('m'), killer: k } });
  const base: EventInput[] = [stage('s'), matchup('m', 's', tslot(null), tslot(null))];
  const compare = (evs: EventInput[]) => compareGame(DEFAULT_CONFIG, state([...base, ...evs]).matchups.m!.games[0]!);
  const half = (k: 'a' | 'b' | null, values: Record<string, number>, timers: Record<string, number> = {}): Half => ({ ...emptyHalf(), killer: k, values, timers });
  const chaseGame = (a: Half, b: Half) => ({ ...state(base).matchups.m!.games[0]!, halves: [a, b] as [Half, Half] });

  it('pairs each metric across the two halves, gens first', () => {
    const rows = compare([killer('a'), inc(0, 'hookStages', 9), inc(0, 'gens', 3), inc(1, 'hookStages', 7), inc(1, 'gens', 4), inc(0, 'freshHooks', 4), inc(1, 'freshHooks', 4)]);
    expect(rows.map((r) => [r.def.id, r.a.value, r.b.value, r.diff])).toEqual([
      ['gens', 4, 3, { side: 'a', amount: 1 }],
      ['hookStages', 9, 7, { side: 'a', amount: 2 }],
      ['freshHooks', 4, 4, null],
    ]);
  });

  it('follows the killer side when it is corrected', () => {
    const [g] = compare([killer('a'), inc(0, 'gens', 3), inc(1, 'gens', 4), killer('b')]);
    expect(g).toMatchObject({ a: { value: 3 }, b: { value: 4 }, diff: { side: 'b', amount: 1 } });
  });

  it('tells missing values from an entered 0', () => {
    const [missing] = compare([killer('a'), inc(1, 'gens', 4)]);
    expect(missing).toMatchObject({ a: { value: 4 }, b: { value: null }, diff: null });
    const [zero] = compare([killer('a'), inc(1, 'gens', 4), set(0, 'gens', 0)]);
    expect(zero).toMatchObject({ a: { value: 4 }, b: { value: 0 }, diff: { side: 'a', amount: 4 } });
    for (const r of compare([])) expect(r).toMatchObject({ a: { value: null }, b: { value: null }, diff: null });
  });

  it('marks running stopwatches and withholds the difference', () => {
    const g = chaseGame(half('a', { chaseTimeMs: 60_000 }), half('b', {}, { chaseTimeMs: 1_000 }));
    const [r] = compareGame({ ...DEFAULT_CONFIG, mode: '1v1' }, g, 6_000);
    expect(r).toMatchObject({ a: { value: 5_000, running: true }, b: { value: 60_000, running: false }, diff: null });
  });

  it('subtracts times as displayed', () => {
    const diff = (a: number, b: number) =>
      compareGame({ ...DEFAULT_CONFIG, mode: '1v1' }, chaseGame(half('b', { chaseTimeMs: a }), half('a', { chaseTimeMs: b })))[0]!.diff;
    expect(diff(10_005, 9_999)).toEqual({ side: 'a', amount: 10 });
    expect(diff(10_001, 10_009)).toBeNull();
  });
});

describe('suggestedGameHalf', () => {
  const base: EventInput[] = [team('t1'), team('t2'), stage('s'), matchup('m', 's', tslot('t1'), tslot('t2'))];
  const at = (...evs: EventInput[]) => suggestedGameHalf(state([...base, ...evs]).matchups.m!);
  const gameWin = (game: number): EventInput => ({ type: 'game.declareWinner', payload: { matchupId: 'm', game, winner: 'a' } });
  const inc = (game: number, half: 0 | 1): EventInput => ({ type: 'metric.inc', payload: { ref: ref('m', game, half), metric: 'gens', delta: 1 } });

  it('not started: set 1, half 1, even with planned killer sides', () => {
    expect(at()).toEqual({ game: 0, half: 0, reason: 'notStarted' });
    expect(at({ type: 'half.setKiller', payload: { ref: ref('m'), killer: 'a' } })).toEqual({ game: 0, half: 0, reason: 'notStarted' });
  });
  it('first set without a winner, half 2 once it has data', () => {
    expect(at(inc(0, 0))).toEqual({ game: 0, half: 0, reason: 'firstOpen' });
    expect(at(inc(0, 0), inc(0, 1))).toEqual({ game: 0, half: 1, reason: 'firstOpen' });
    expect(at(inc(0, 1), gameWin(0))).toEqual({ game: 1, half: 0, reason: 'firstOpen' });
  });
  it('last set once every set has a winner', () => {
    expect(at(gameWin(0), gameWin(1), gameWin(2))).toEqual({ game: 2, half: 0, reason: 'allDecided' });
  });
  it('the on-air marker wins', () => {
    expect(at(gameWin(0), { type: 'matchup.setLive', payload: { matchupId: 'm', live: { game: 0, half: 1 } } })).toEqual({
      game: 0,
      half: 1,
      reason: 'onAir',
    });
  });
});

describe('matchupNumber', () => {
  const g = (id: string): EventInput => ({ type: 'group.upsert', payload: { id, stageId: 's', label: { primary: id }, order: 0, teamIds: [] } });
  const s = state([
    stage('s'),
    g('ga'),
    g('gb'),
    // round robin: order counts across the group
    ...[0, 1, 2, 3, 4, 5].map((o) => matchup(`a${o}`, 's', tslot(null), tslot(null), { groupId: 'ga', round: Math.floor(o / 2), order: o })),
    matchup('b0', 's', tslot(null), tslot(null), { groupId: 'gb', round: 1, order: 9 }),
    // bracket: explicit context keeps order + 1 (gaps from byes stay, matching bracket labels)
    matchup('sf', 's', tslot(null), tslot(null), { round: 1, order: 2, context: { primary: 'Semi-final' } }),
    matchup('free', 's', tslot(null), tslot(null), { order: 4 }),
    matchup('bare', 's', tslot(null), tslot(null)),
  ]);
  const n = (id: string) => matchupNumber(s, s.matchups[id]!);

  it('numbers round-robin matchups within their round and group', () => {
    expect(['a0', 'a1', 'a2', 'a3', 'a4', 'a5'].map(n)).toEqual([1, 2, 1, 2, 1, 2]);
    expect(n('b0')).toBe(1);
  });
  it('uses order + 1 otherwise, undefined without either', () => {
    expect(n('sf')).toBe(3);
    expect(n('free')).toBe(5);
    expect(n('bare')).toBeUndefined();
  });
});

describe('hasMatchData', () => {
  it('counts play data, not planned picks and killer sides', () => {
    const base: EventInput[] = [stage('s'), matchup('m', 's', tslot(null), tslot(null))];
    const has = (...evs: EventInput[]) => hasMatchData(state([...base, ...evs]).matchups.m!);
    expect(has()).toBe(false);
    expect(has({ type: 'game.setMap', payload: { matchupId: 'm', game: 0, map: 'X' } })).toBe(false);
    expect(has({ type: 'half.setKiller', payload: { ref: ref('m'), killer: 'a' } })).toBe(false);
    expect(has({ type: 'metric.inc', payload: { ref: ref('m'), metric: 'gens', delta: 1 } })).toBe(true);
    expect(has({ type: 'game.declareWinner', payload: { matchupId: 'm', game: 0, winner: 'draw' } })).toBe(true);
    expect(has({ type: 'matchup.setLive', payload: { matchupId: 'm', live: { game: 0, half: 0 } } })).toBe(true);
    expect(has(win('m', 'a'))).toBe(true);
  });
});

describe('retargetedMatchups', () => {
  // sf (t1 vs t2) -> final (winner of sf vs t3) -> next (winner of final vs t4)
  const base: EventInput[] = [
    ...['t1', 't2', 't3', 't4'].map(team),
    stage('s'),
    matchup('sf', 's', tslot('t1'), tslot('t2'), { order: 0 }),
    matchup('final', 's', fslot('sf'), tslot('t3'), { order: 1 }),
    matchup('next', 's', fslot('final'), tslot('t4'), { order: 2 }),
  ];
  const played = (id: string): EventInput => ({ type: 'metric.inc', payload: { ref: ref(id), metric: 'gens', delta: 1 } });
  const ids = (before: EventInput[], change: EventInput) =>
    retargetedMatchups(state([...base, ...before]), state([...base, ...before, change])).map((m) => m.id);

  it('lists fed matchups with data when their known team changes or is cleared', () => {
    expect(ids([win('sf', 'a'), played('final')], win('sf', 'b'))).toEqual(['final']);
    expect(ids([win('sf', 'a'), played('final')], win('sf', null))).toEqual(['final']);
  });

  it('ignores first declarations, matchups without data, unchanged and overridden slots', () => {
    expect(ids([played('final')], win('sf', 'a'))).toEqual([]);
    expect(ids([win('sf', 'a')], win('sf', 'b'))).toEqual([]);
    expect(ids([win('sf', 'a'), played('final')], win('sf', 'a'))).toEqual([]);
    const ov: EventInput = { type: 'slot.override', payload: { matchupId: 'final', side: 'a', teamId: 't4' } };
    expect(ids([win('sf', 'a'), played('final'), ov], win('sf', 'b'))).toEqual([]);
  });

  it('follows the chain only through the advancing side', () => {
    expect(ids([win('sf', 'a'), win('final', 'a'), played('next')], win('sf', 'b'))).toEqual(['final', 'next']);
    expect(ids([win('sf', 'a'), win('final', 'b'), played('next')], win('sf', 'b'))).toEqual(['final']);
  });
});

describe('metric defs used here', () => {
  it('sanity', () => {
    const defs: MetricDef[] = [gens, hooks, chase];
    expect(defs.map((d) => d.side)).toEqual(['survivor', 'killer', 'survivor']);
  });
});
