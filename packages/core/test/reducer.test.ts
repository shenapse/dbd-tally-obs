import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CONFIG,
  Projector,
  applyEvent,
  emptyGame,
  inactiveSeqs,
  initialState,
  reduce,
  type EventInput,
  type LogEntry,
  type TournamentState,
} from '../src';
import { LogBuilder, basicSetup, fslot, matchup, pick, prng, ref, stage, team, tslot } from './helpers';

const half = (s: TournamentState, mid = 'm1', game = 0, h: 0 | 1 = 0) => s.matchups[mid]!.games[game]!.halves[h];

function run(evs: EventInput[]): { state: TournamentState; log: LogBuilder } {
  const log = new LogBuilder();
  log.addAll(evs);
  return { state: reduce(log.entries), log };
}

describe('initialState / helpers', () => {
  it('starts empty with a copy of the default config', () => {
    const s = initialState();
    expect(s).toMatchObject({ teams: {}, stages: {}, groups: {}, matchups: {}, results: {}, cursor: 0, cursorTs: 0 });
    expect(s.config).toEqual(DEFAULT_CONFIG);
    s.config.name.primary = 'mutated';
    expect(DEFAULT_CONFIG.name.primary).toBe('New event');
  });

  it('emptyGame has two independent empty halves', () => {
    const g = emptyGame();
    expect(g).toEqual({ map: '', killerPick: null, mapPick: null, pickedBy: null, declaredWinner: null, halves: [{ killer: null, values: {}, timers: {} }, { killer: null, values: {}, timers: {} }] });
    g.halves[0].values.x = 1;
    expect(g.halves[1].values.x).toBeUndefined();
  });

  it('reduce of an empty log is the initial state', () => {
    expect(reduce([])).toEqual(initialState());
  });
});

describe('config events', () => {
  it('config.set merges only provided fields', () => {
    const { state } = run([
      { type: 'config.set', payload: { name: { primary: 'Cup', ja: 'カップ' }, defaultBestOf: 5 } },
      { type: 'config.set', payload: { mode: '1v1' } },
    ]);
    expect(state.config.name).toEqual({ primary: 'Cup', ja: 'カップ' });
    expect(state.config.defaultBestOf).toBe(5);
    expect(state.config.mode).toBe('1v1');
    expect(state.config.theme).toEqual(DEFAULT_CONFIG.theme);
    expect(state.config.sandbox).toBe(false);
  });

  it('config.set ignores explicitly undefined fields', () => {
    const s = initialState();
    applyEvent(s, { type: 'config.set', payload: { name: undefined, sandbox: true } }, 1);
    expect(s.config.name).toEqual(DEFAULT_CONFIG.name);
    expect(s.config.sandbox).toBe(true);
  });

  it('team upsert / replace / remove (also removes from groups)', () => {
    const { state } = run([
      team('t1'),
      team('t2'),
      { type: 'team.upsert', payload: { id: 't1', name: { primary: 'Renamed' }, short: 'R', color: '#000000' } },
      stage('s1', 'groups'),
      { type: 'group.upsert', payload: { id: 'g1', stageId: 's1', label: { primary: 'G1' }, order: 0, teamIds: ['t1', 't2'] } },
      { type: 'team.remove', payload: { id: 't2' } },
    ]);
    expect(state.teams.t1!.name.primary).toBe('Renamed');
    expect(state.teams.t2).toBeUndefined();
    expect(state.groups.g1!.teamIds).toEqual(['t1']);
  });

  it('upserted payloads are cloned (state does not alias the log)', () => {
    const log = new LogBuilder();
    const e = log.add(team('t1'));
    const s = reduce(log.entries);
    s.teams.t1!.name.primary = 'changed';
    expect((e.payload as { name: { primary: string } }).name.primary).toBe('T1');
  });

  it('stage.remove cascades to its groups and matchups only', () => {
    const { state } = run([
      ...basicSetup(),
      stage('s2'),
      { type: 'group.upsert', payload: { id: 'g1', stageId: 's1', label: { primary: 'G1' }, order: 0, teamIds: [] } },
      { type: 'group.upsert', payload: { id: 'g2', stageId: 's2', label: { primary: 'G2' }, order: 0, teamIds: [] } },
      matchup('m2', 's2', tslot('t1'), tslot('t3')),
      { type: 'stage.remove', payload: { id: 's1' } },
    ]);
    expect(Object.keys(state.stages)).toEqual(['s2']);
    expect(Object.keys(state.groups)).toEqual(['g2']);
    expect(Object.keys(state.matchups)).toEqual(['m2']);
  });

  it('group upsert / remove', () => {
    const { state } = run([
      team('t1'),
      stage('s1'),
      { type: 'group.upsert', payload: { id: 'g1', stageId: 's1', label: { primary: 'G1' }, order: 0, teamIds: ['t1'] } },
      { type: 'group.upsert', payload: { id: 'g2', stageId: 's1', label: { primary: 'G2' }, order: 1, teamIds: [] } },
      { type: 'group.remove', payload: { id: 'g1' } },
    ]);
    expect(Object.keys(state.groups)).toEqual(['g2']);
  });

  it('matchup.upsert creates bestOf empty games', () => {
    const { state } = run(basicSetup());
    const m = state.matchups.m1!;
    expect(m.games).toHaveLength(3);
    expect(m.games[0]).toEqual(emptyGame());
    expect(m.overrides).toEqual({});
    expect(m.declaredWinner).toBeNull();
  });

  it('matchup re-upsert keeps games, overrides and declared winner; resizes games to bestOf', () => {
    const { state } = run([
      ...basicSetup(),
      { type: 'metric.inc', payload: { ref: ref('m1', 0), metric: 'gens', delta: 2 } },
      { type: 'metric.inc', payload: { ref: ref('m1', 2), metric: 'gens', delta: 1 } },
      { type: 'slot.override', payload: { matchupId: 'm1', side: 'a', teamId: 't3' } },
      { type: 'matchup.declareWinner', payload: { matchupId: 'm1', winner: 'b' } },
      matchup('m1', 's1', tslot('t1'), tslot('t2'), { bestOf: 2, context: { primary: 'Final' } }),
    ]);
    const m = state.matchups.m1!;
    expect(m.games).toHaveLength(2);
    expect(m.games[0]!.halves[0].values.gens).toBe(2);
    expect(m.context).toEqual({ primary: 'Final' });
    expect(m.overrides).toEqual({ a: 't3' });
    expect(m.declaredWinner).toBe('b');

    const { state: s2 } = run([...basicSetup(), matchup('m1', 's1', tslot('t1'), tslot('t2'), { bestOf: 5 })]);
    expect(s2.matchups.m1!.games).toHaveLength(5);
  });

  it('matchup.remove', () => {
    const { state } = run([...basicSetup(), { type: 'matchup.remove', payload: { id: 'm1' } }]);
    expect(state.matchups.m1).toBeUndefined();
  });

  it('slot.override sets and clears (null)', () => {
    const { state, log } = run([...basicSetup(), { type: 'slot.override', payload: { matchupId: 'm1', side: 'b', teamId: 't3' } }]);
    expect(state.matchups.m1!.overrides).toEqual({ b: 't3' });
    log.add({ type: 'slot.override', payload: { matchupId: 'm1', side: 'b', teamId: null } });
    expect(reduce(log.entries).matchups.m1!.overrides).toEqual({});
  });
});

describe('input events', () => {
  it('half.setKiller keeps the two halves on opposite sides', () => {
    const { state, log } = run([...basicSetup(), { type: 'half.setKiller', payload: { ref: ref('m1', 0, 1), killer: 'a' } }]);
    expect(half(state, 'm1', 0, 1).killer).toBe('a');
    expect(half(state, 'm1', 0, 0).killer).toBe('b');
    // changing half 1 again flips half 0 too (sides swap killer)
    log.add({ type: 'half.setKiller', payload: { ref: ref('m1', 0, 1), killer: 'b' } });
    const s2 = reduce(log.entries);
    expect(half(s2, 'm1', 0, 1).killer).toBe('b');
    expect(half(s2, 'm1', 0, 0).killer).toBe('a');
    // clearing does not touch the other half
    log.add({ type: 'half.setKiller', payload: { ref: ref('m1', 0, 0), killer: null } });
    const s3 = reduce(log.entries);
    expect(half(s3, 'm1', 0, 0).killer).toBeNull();
    expect(half(s3, 'm1', 0, 1).killer).toBe('b');
    // other games untouched
    expect(half(s3, 'm1', 1, 0).killer).toBeNull();
  });

  it('metric.inc accumulates and clamps to [min,max]', () => {
    const r = ref('m1');
    const { state } = run([
      ...basicSetup(),
      { type: 'metric.inc', payload: { ref: r, metric: 'gens', delta: 3 } },
      { type: 'metric.inc', payload: { ref: r, metric: 'gens', delta: 4 } }, // 7 → clamped 5
      { type: 'metric.inc', payload: { ref: r, metric: 'hookStages', delta: -2 } }, // clamped 0
      { type: 'metric.inc', payload: { ref: r, metric: 'freshHooks', delta: 100 } }, // clamped 4
    ]);
    expect(half(state).values).toEqual({ gens: 5, hookStages: 0, freshHooks: 4 });
  });

  it('metric.set replaces and clamps', () => {
    const r = ref('m1');
    const { state } = run([
      ...basicSetup(),
      { type: 'metric.set', payload: { ref: r, metric: 'gens', value: 3 } },
      { type: 'metric.set', payload: { ref: r, metric: 'hookStages', value: 99 } },
    ]);
    expect(half(state).values).toEqual({ gens: 3, hookStages: 12 });
  });

  it('unknown metric / unknown half / unknown matchup are ignored', () => {
    const { state } = run([
      ...basicSetup(),
      { type: 'metric.inc', payload: { ref: ref('m1'), metric: 'nope', delta: 1 } },
      { type: 'metric.inc', payload: { ref: ref('m1', 7), metric: 'gens', delta: 1 } },
      { type: 'metric.inc', payload: { ref: ref('zz'), metric: 'gens', delta: 1 } },
      { type: 'metric.set', payload: { ref: ref('zz'), metric: 'gens', value: 1 } },
      { type: 'half.setKiller', payload: { ref: ref('zz'), killer: 'a' } },
      { type: 'half.setKiller', payload: { ref: ref('m1', 8), killer: 'a' } },
      { type: 'timer.start', payload: { ref: ref('zz'), metric: 'gens' } },
      { type: 'game.setMap', payload: { matchupId: 'm1', game: 8, map: 'x' } },
      { type: 'game.declareWinner', payload: { matchupId: 'zz', game: 0, winner: 'a' } },
      { type: 'matchup.declareWinner', payload: { matchupId: 'zz', winner: 'a' } },
      { type: 'slot.override', payload: { matchupId: 'zz', side: 'a', teamId: 't1' } },
    ]);
    expect(state.matchups.m1!.games.every((g) => JSON.stringify(g) === JSON.stringify(emptyGame()))).toBe(true);
    expect(Object.keys(state.matchups)).toEqual(['m1']);
  });

  it('custom metrics work; builtin ids cannot be shadowed', () => {
    const { state } = run([
      {
        type: 'config.set',
        payload: {
          customMetrics: [
            { id: 'pallets', label: { primary: 'Pallets' }, kind: 'count', side: 'survivor', min: 0, max: 3 },
            { id: 'gens', label: { primary: 'Fake' }, kind: 'count', side: 'killer', min: 0, max: 100 },
          ],
        },
      },
      ...basicSetup(),
      { type: 'metric.inc', payload: { ref: ref('m1'), metric: 'pallets', delta: 9 } },
      { type: 'metric.inc', payload: { ref: ref('m1'), metric: 'gens', delta: 9 } },
    ]);
    expect(half(state).values).toEqual({ pallets: 3, gens: 5 });
  });
});

describe('timers', () => {
  const setup1v1 = (): EventInput[] => [{ type: 'config.set', payload: { mode: '1v1' } }, ...basicSetup()];
  const r = ref('m1');

  it('start/stop accumulates using entry ts', () => {
    const log = new LogBuilder();
    log.addAll(setup1v1());
    log.add({ type: 'timer.start', payload: { ref: r, metric: 'chaseTimeMs' } }, 10_000);
    let s = reduce(log.entries);
    expect(half(s).timers).toEqual({ chaseTimeMs: 10_000 });
    expect(half(s).values.chaseTimeMs).toBeUndefined();
    log.add({ type: 'timer.stop', payload: { ref: r, metric: 'chaseTimeMs' } }, 15_250);
    s = reduce(log.entries);
    expect(half(s).timers).toEqual({});
    expect(half(s).values.chaseTimeMs).toBe(5_250);
    log.add({ type: 'timer.start', payload: { ref: r, metric: 'chaseTimeMs' } }, 20_000);
    log.add({ type: 'timer.stop', payload: { ref: r, metric: 'chaseTimeMs' } }, 21_000);
    expect(half(reduce(log.entries)).values.chaseTimeMs).toBe(6_250);
  });

  it('start while running keeps the original start; stop while stopped is a no-op', () => {
    const log = new LogBuilder();
    log.addAll(setup1v1());
    log.add({ type: 'timer.stop', payload: { ref: r, metric: 'chaseTimeMs' } }, 1_000);
    log.add({ type: 'timer.start', payload: { ref: r, metric: 'chaseTimeMs' } }, 10_000);
    log.add({ type: 'timer.start', payload: { ref: r, metric: 'chaseTimeMs' } }, 12_000);
    log.add({ type: 'timer.stop', payload: { ref: r, metric: 'chaseTimeMs' } }, 13_000);
    expect(half(reduce(log.entries)).values.chaseTimeMs).toBe(3_000);
  });

  it('timer events on count metrics are ignored', () => {
    const log = new LogBuilder();
    log.addAll(basicSetup());
    log.add({ type: 'timer.start', payload: { ref: r, metric: 'gens' } }, 10_000);
    log.add({ type: 'timer.stop', payload: { ref: r, metric: 'gens' } }, 12_000);
    expect(half(reduce(log.entries))).toEqual({ killer: null, values: {}, timers: {} });
  });

  it('metric.set stops a running timer and sets the value', () => {
    const log = new LogBuilder();
    log.addAll(setup1v1());
    log.add({ type: 'timer.start', payload: { ref: r, metric: 'chaseTimeMs' } }, 10_000);
    log.add({ type: 'metric.set', payload: { ref: r, metric: 'chaseTimeMs', value: 42_000 } }, 30_000);
    log.add({ type: 'timer.stop', payload: { ref: r, metric: 'chaseTimeMs' } }, 40_000);
    const h = half(reduce(log.entries));
    expect(h.timers).toEqual({});
    expect(h.values.chaseTimeMs).toBe(42_000);
  });

  it('stop clamps at max', () => {
    const log = new LogBuilder();
    log.add({
      type: 'config.set',
      payload: { mode: '1v1', customMetrics: [{ id: 'short', label: { primary: 'S' }, kind: 'time', side: 'killer', min: 0, max: 5_000 }] },
    });
    log.addAll(basicSetup());
    log.add({ type: 'timer.start', payload: { ref: r, metric: 'short' } }, 10_000);
    log.add({ type: 'timer.stop', payload: { ref: r, metric: 'short' } }, 100_000);
    expect(half(reduce(log.entries)).values.short).toBe(5_000);
  });

  it('inc while running is applied by the reducer (rejecting it is a validate concern)', () => {
    const log = new LogBuilder();
    log.addAll(setup1v1());
    log.add({ type: 'timer.start', payload: { ref: r, metric: 'chaseTimeMs' } }, 10_000);
    log.add({ type: 'metric.inc', payload: { ref: r, metric: 'chaseTimeMs', delta: 50 } }, 11_000);
    log.add({ type: 'timer.stop', payload: { ref: r, metric: 'chaseTimeMs' } }, 12_000);
    expect(half(reduce(log.entries)).values.chaseTimeMs).toBe(2_050);
  });

  it('applyEvent uses the ts argument, not wall time', () => {
    const s = reduce(new LogBuilder().addAll(setup1v1()));
    applyEvent(s, { type: 'timer.start', payload: { ref: r, metric: 'chaseTimeMs' } }, 123);
    expect(half(s).timers.chaseTimeMs).toBe(123);
  });
});

describe('declarations', () => {
  it('game.setMap, game.declareWinner (incl. draw and clear), matchup.declareWinner', () => {
    const { state, log } = run([
      ...basicSetup(),
      { type: 'game.setMap', payload: { matchupId: 'm1', game: 1, map: 'Coldwind' } },
      { type: 'game.declareWinner', payload: { matchupId: 'm1', game: 0, winner: 'a' } },
      { type: 'game.declareWinner', payload: { matchupId: 'm1', game: 1, winner: 'draw' } },
      { type: 'matchup.declareWinner', payload: { matchupId: 'm1', winner: 'a' } },
    ]);
    const m = state.matchups.m1!;
    expect(m.games[1]!.map).toBe('Coldwind');
    expect(m.games.map((g) => g.declaredWinner)).toEqual(['a', 'draw', null]);
    expect(m.declaredWinner).toBe('a');
    log.add({ type: 'game.declareWinner', payload: { matchupId: 'm1', game: 0, winner: null } });
    log.add({ type: 'matchup.declareWinner', payload: { matchupId: 'm1', winner: null } });
    const s2 = reduce(log.entries);
    expect(s2.matchups.m1!.games[0]!.declaredWinner).toBeNull();
    expect(s2.matchups.m1!.declaredWinner).toBeNull();
  });

  it('stage.declareResults keys by group or stage and merges partial updates', () => {
    const { state } = run([
      team('t1'),
      team('t2'),
      stage('s1', 'groups'),
      { type: 'group.upsert', payload: { id: 'g1', stageId: 's1', label: { primary: 'G' }, order: 0, teamIds: ['t1', 't2'] } },
      { type: 'stage.declareResults', payload: { stageId: 's1', groupId: 'g1', ranks: ['t2', 't1'] } },
      { type: 'stage.declareResults', payload: { stageId: 's1', groupId: 'g1', advancers: ['t2'] } },
      { type: 'stage.declareResults', payload: { stageId: 's1', advancers: ['t1'] } },
      { type: 'stage.declareResults', payload: { stageId: 's1', advancers: [] } },
    ]);
    expect(state.results).toEqual({ g1: { ranks: ['t2', 't1'], advancers: ['t2'] }, s1: { advancers: [] } });
  });
});

describe('cursor', () => {
  it('tracks the last entry seq and ts, including revokes and ignored events', () => {
    const log = new LogBuilder();
    log.addAll(basicSetup());
    log.add({ type: 'metric.inc', payload: { ref: ref('zz'), metric: 'gens', delta: 1 } }, 77_000);
    let s = reduce(log.entries);
    expect(s.cursor).toBe(6);
    expect(s.cursorTs).toBe(77_000);
    log.add({ type: 'revoke', payload: { seq: 6 } }, 78_000);
    s = reduce(log.entries);
    expect(s.cursor).toBe(7);
    expect(s.cursorTs).toBe(78_000);
  });
});

describe('revoke / undo / redo', () => {
  const inc = (delta = 1): EventInput => ({ type: 'metric.inc', payload: { ref: ref('m1'), metric: 'gens', delta } });
  const gens = (entries: readonly LogEntry[]) => half(reduce(entries)).values.gens ?? 0;

  it('revoke disables its target', () => {
    const log = new LogBuilder();
    log.addAll(basicSetup()); // 1..5
    log.add(inc()); // 6
    log.add(inc()); // 7
    log.add({ type: 'revoke', payload: { seq: 7 } }); // 8
    expect(gens(log.entries)).toBe(1);
    expect(inactiveSeqs(log.entries)).toEqual(new Set([7]));
  });

  it('revoke of revoke re-enables (redo), and chains alternate', () => {
    const log = new LogBuilder();
    log.addAll(basicSetup());
    log.add(inc(2)); // 6
    log.add({ type: 'revoke', payload: { seq: 6 } }); // 7 undo
    expect(gens(log.entries)).toBe(0);
    log.add({ type: 'revoke', payload: { seq: 7 } }); // 8 redo
    expect(gens(log.entries)).toBe(2);
    expect(inactiveSeqs(log.entries)).toEqual(new Set([7]));
    log.add({ type: 'revoke', payload: { seq: 8 } }); // 9 undo the redo
    expect(gens(log.entries)).toBe(0);
    expect(inactiveSeqs(log.entries)).toEqual(new Set([8, 6]));
    log.add({ type: 'revoke', payload: { seq: 9 } }); // 10 redo again
    expect(gens(log.entries)).toBe(2);
  });

  it('chained independent undos (multi-step undo)', () => {
    const log = new LogBuilder();
    log.addAll(basicSetup());
    log.add(inc()); // 6
    log.add(inc()); // 7
    log.add(inc()); // 8
    log.add({ type: 'revoke', payload: { seq: 8 } });
    log.add({ type: 'revoke', payload: { seq: 7 } });
    expect(gens(log.entries)).toBe(1);
    log.add({ type: 'revoke', payload: { seq: 6 } });
    expect(gens(log.entries)).toBe(0);
  });

  it('revoking a structural event makes dependent events vanish leniently', () => {
    const log = new LogBuilder();
    log.addAll(basicSetup()); // m1 is seq 5
    log.add(inc(3)); // 6
    log.add({ type: 'half.setKiller', payload: { ref: ref('m1'), killer: 'a' } }); // 7
    log.add({ type: 'game.declareWinner', payload: { matchupId: 'm1', game: 0, winner: 'a' } }); // 8
    log.add({ type: 'revoke', payload: { seq: 5 } }); // remove the matchup
    const s = reduce(log.entries);
    expect(s.matchups.m1).toBeUndefined();
    // redo brings everything back
    log.add({ type: 'revoke', payload: { seq: 9 } });
    const s2 = reduce(log.entries);
    expect(half(s2).values.gens).toBe(3);
    expect(s2.matchups.m1!.games[0]!.declaredWinner).toBe('a');
  });

  it('events targeting a removed matchup / team are ignored, later re-creation starts fresh', () => {
    const { state } = run([
      ...basicSetup(),
      { type: 'matchup.remove', payload: { id: 'm1' } },
      inc(),
      { type: 'slot.override', payload: { matchupId: 'm1', side: 'a', teamId: 't3' } },
      matchup('m1', 's1', tslot('t1'), tslot('t2')),
    ]);
    expect(state.matchups.m1!.overrides).toEqual({});
    expect(half(state).values).toEqual({});
  });

  it('timer undo: revoking a stop resumes the running timer', () => {
    const log = new LogBuilder();
    log.add({ type: 'config.set', payload: { mode: '1v1' } });
    log.addAll(basicSetup());
    const start = log.add({ type: 'timer.start', payload: { ref: ref('m1'), metric: 'chaseTimeMs' } }, 10_000);
    const stop = log.add({ type: 'timer.stop', payload: { ref: ref('m1'), metric: 'chaseTimeMs' } }, 14_000);
    log.add({ type: 'revoke', payload: { seq: stop.seq } }, 15_000);
    const h = half(reduce(log.entries));
    expect(h.timers.chaseTimeMs).toBe(start.ts);
    expect(h.values.chaseTimeMs).toBeUndefined();
  });

  it('reduce over a prefix ignores revokes beyond the prefix', () => {
    const log = new LogBuilder();
    log.addAll(basicSetup());
    log.add(inc()); // 6
    log.add(inc()); // 7
    log.add({ type: 'revoke', payload: { seq: 7 } }); // 8
    log.add({ type: 'revoke', payload: { seq: 8 } }); // 9
    expect(gens(log.entries.slice(0, 7))).toBe(2);
    expect(gens(log.entries.slice(0, 8))).toBe(1);
    expect(gens(log.entries.slice(0, 9))).toBe(2);
    expect(inactiveSeqs(log.entries.slice(0, 7)).size).toBe(0);
  });
});

describe('Projector', () => {
  const inc = (delta = 1): EventInput => ({ type: 'metric.inc', payload: { ref: ref('m1'), metric: 'gens', delta } });

  it('constructor/reset equals reduce', () => {
    const log = new LogBuilder();
    log.addAll(basicSetup());
    log.add(inc());
    const p = new Projector(log.entries);
    expect(p.state).toEqual(reduce(log.entries));
    expect(p.cursor).toBe(6);
    expect(new Projector().cursor).toBe(0);
  });

  it('does not alias the input array', () => {
    const log = new LogBuilder();
    log.addAll(basicSetup());
    const p = new Projector(log.entries);
    log.add(inc());
    expect(p.entries).toHaveLength(5);
  });

  it('ignores duplicate / out-of-order delivery', () => {
    const log = new LogBuilder();
    log.addAll(basicSetup());
    log.add(inc());
    log.add(inc());
    const p = new Projector();
    p.append(log.entries.slice(0, 6));
    p.append(log.entries.slice(4)); // 5,6 again, then 7
    p.append([log.entries[5]!]);
    expect(p.entries.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(half(p.state).values.gens).toBe(2);
    expect(p.state).toEqual(reduce(log.entries));
  });

  it('append with revokes recomputes, isActive and bySeq', () => {
    const log = new LogBuilder();
    log.addAll(basicSetup());
    log.add(inc()); // 6
    const p = new Projector(log.entries);
    const rv = log.add({ type: 'revoke', payload: { seq: 6 } }); // 7
    const after = log.add(inc(3)); // 8
    p.append([rv, after]);
    expect(half(p.state).values.gens).toBe(3);
    expect(p.isActive(6)).toBe(false);
    expect(p.isActive(7)).toBe(true);
    expect(p.isActive(8)).toBe(true);
    expect(p.bySeq(7)).toBe(rv);
    expect(p.bySeq(1)!.seq).toBe(1);
    expect(p.bySeq(8)).toBe(after);
    expect(p.bySeq(0)).toBeUndefined();
    expect(p.bySeq(99)).toBeUndefined();
    expect(p.state.cursor).toBe(8);
  });

  it('bySeq works with gaps in seq', () => {
    const entries: LogEntry[] = [1, 3, 4, 9, 12].map((seq) => ({ ...team(`t${seq}`), seq, ts: seq, actor: 'x' }) as LogEntry);
    const p = new Projector(entries);
    for (const seq of [1, 3, 4, 9, 12]) expect(p.bySeq(seq)?.seq).toBe(seq);
    for (const seq of [0, 2, 5, 10, 13]) expect(p.bySeq(seq)).toBeUndefined();
  });

  it('truncate drops entries after seq and recomputes', () => {
    const log = new LogBuilder();
    log.addAll(basicSetup());
    log.add(inc()); // 6
    log.add(inc()); // 7
    log.add({ type: 'revoke', payload: { seq: 6 } }); // 8
    const p = new Projector(log.entries);
    expect(half(p.state).values.gens).toBe(1);
    p.truncate(7);
    expect(p.cursor).toBe(7);
    expect(half(p.state).values.gens).toBe(2);
    expect(p.isActive(6)).toBe(true);
    expect(p.state).toEqual(reduce(log.entries.slice(0, 7)));
    p.truncate(0);
    expect(p.state).toEqual(initialState());
  });

  it('incremental append equals full reduce for random event sequences (property)', () => {
    for (let seed = 1; seed <= 60; seed++) {
      const rnd = prng(seed);
      const log = new LogBuilder();
      const p = new Projector();
      let ts = 0;
      const teams = ['t1', 't2', 't3', 't4'];
      const matchups = ['m1', 'm2', 'm3'];
      const metrics = ['gens', 'hookStages', 'freshHooks', 'chaseTimeMs', 'bogus'];
      const randomEvent = (): EventInput => {
        const mid = pick(rnd, matchups);
        const r = { matchupId: mid, game: Math.floor(rnd() * 4), half: (rnd() < 0.5 ? 0 : 1) as 0 | 1 };
        const x = rnd();
        if (x < 0.04) return { type: 'config.set', payload: { mode: rnd() < 0.5 ? '1v4' : '1v1' } };
        if (x < 0.08) return team(pick(rnd, teams));
        if (x < 0.1) return { type: 'team.remove', payload: { id: pick(rnd, teams) } };
        if (x < 0.13) return stage(pick(rnd, ['s1', 's2']));
        if (x < 0.14) return { type: 'stage.remove', payload: { id: pick(rnd, ['s1', 's2']) } };
        if (x < 0.17)
          return { type: 'group.upsert', payload: { id: 'g1', stageId: 's1', label: { primary: 'G' }, order: 0, teamIds: teams.filter(() => rnd() < 0.5) } };
        if (x < 0.25)
          return matchup(mid, pick(rnd, ['s1', 's2']), tslot(pick(rnd, teams)), rnd() < 0.5 ? fslot(pick(rnd, matchups)) : tslot(null), {
            bestOf: 1 + Math.floor(rnd() * 4),
          });
        if (x < 0.27) return { type: 'matchup.remove', payload: { id: mid } };
        if (x < 0.3) return { type: 'slot.override', payload: { matchupId: mid, side: rnd() < 0.5 ? 'a' : 'b', teamId: rnd() < 0.3 ? null : pick(rnd, teams) } };
        if (x < 0.35) return { type: 'half.setKiller', payload: { ref: r, killer: pick(rnd, ['a', 'b', null] as const) } };
        if (x < 0.55) return { type: 'metric.inc', payload: { ref: r, metric: pick(rnd, metrics), delta: Math.floor(rnd() * 7) - 3 } };
        if (x < 0.6) return { type: 'metric.set', payload: { ref: r, metric: pick(rnd, metrics), value: Math.floor(rnd() * 20) } };
        if (x < 0.65) return { type: 'timer.start', payload: { ref: r, metric: pick(rnd, metrics) } };
        if (x < 0.7) return { type: 'timer.stop', payload: { ref: r, metric: pick(rnd, metrics) } };
        if (x < 0.72) return { type: 'game.setMap', payload: { matchupId: mid, game: r.game, map: `map${Math.floor(rnd() * 3)}` } };
        if (x < 0.76) return { type: 'game.declareWinner', payload: { matchupId: mid, game: r.game, winner: pick(rnd, ['a', 'b', 'draw', null] as const) } };
        if (x < 0.79) return { type: 'matchup.declareWinner', payload: { matchupId: mid, winner: pick(rnd, ['a', 'b', null] as const) } };
        if (x < 0.82) return { type: 'stage.declareResults', payload: { stageId: 's1', ranks: teams.filter(() => rnd() < 0.5) } };
        // revoke of any earlier entry (including revokes → redo chains)
        if (log.seq === 0) return team('t1');
        return { type: 'revoke', payload: { seq: 1 + Math.floor(rnd() * log.seq) } };
      };
      const total = 40 + Math.floor(rnd() * 80);
      let pending: LogEntry[] = [];
      for (let i = 0; i < total; i++) {
        ts += Math.floor(rnd() * 3000);
        pending.push(log.add(randomEvent(), ts));
        // deliver in random batch sizes, sometimes redelivering the previous batch
        if (rnd() < 0.4) {
          if (rnd() < 0.2) p.append(p.entries.slice(-2));
          p.append(pending);
          pending = [];
          expect(p.state, `seed ${seed} after seq ${log.seq}`).toEqual(reduce(log.entries));
        }
      }
      p.append(pending);
      expect(p.state, `seed ${seed} final`).toEqual(reduce(log.entries));
      expect(p.inactive).toEqual(inactiveSeqs(log.entries));
      // every prefix: truncating gives the same state as reducing the prefix
      const cut = Math.floor(rnd() * log.seq);
      p.truncate(cut);
      expect(p.state).toEqual(reduce(log.entries.slice(0, cut)));
    }
  });
});
