import { describe, expect, it } from 'vitest';
import {
  Projector,
  checkExportLog,
  configSeedEvents,
  currentGameHalf,
  doubleElim,
  validateAgainstState,
  type EventInput,
  type LogEntry,
} from '../src';

function project(events: EventInput[]): Projector {
  const p = new Projector();
  events.forEach((ev, i) => {
    const err = validateAgainstState(p, ev);
    if (err) throw new Error(`${i} ${ev.type}: ${err}`);
    p.append([{ ...ev, seq: i + 1, ts: i, actor: 'x' } as LogEntry]);
  });
  return p;
}
const base: EventInput[] = [
  { type: 'team.upsert', payload: { id: 't1', name: { primary: 'A' }, short: 'A', color: '#ff0000' } },
  { type: 'team.upsert', payload: { id: 't2', name: { primary: 'B' }, short: 'B', color: '#00ff00' } },
  { type: 'team.upsert', payload: { id: 't3', name: { primary: 'C' }, short: 'C', color: '#0000ff' } },
  { type: 'team.upsert', payload: { id: 't4', name: { primary: 'D' }, short: 'D', color: '#00ffff' } },
  { type: 'stage.upsert', payload: { id: 's', kind: 'double_elim', label: { primary: 'P' }, order: 0, bestOf: 3 } },
];

describe('matchup.setLive / currentGameHalf', () => {
  it('uses the live marker when set, heuristic otherwise', () => {
    const p = project([
      ...base,
      { type: 'matchup.upsert', payload: { id: 'm', stageId: 's', bestOf: 3, slotA: { kind: 'team', teamId: 't1' }, slotB: { kind: 'team', teamId: 't2' } } },
      { type: 'game.declareWinner', payload: { matchupId: 'm', game: 0, winner: 'a' } },
    ]);
    expect(currentGameHalf(p.state.matchups.m!)).toEqual({ game: 1, half: 0, marked: false });
    expect(validateAgainstState(p, { type: 'matchup.setLive', payload: { matchupId: 'm', live: { game: 5, half: 0 } } })).toBe('unknown_game');
    p.append([{ type: 'matchup.setLive', payload: { matchupId: 'm', live: { game: 2, half: 1 } }, seq: 99, ts: 99, actor: 'x' }]);
    expect(currentGameHalf(p.state.matchups.m!)).toEqual({ game: 2, half: 1, marked: true });
    // shrinking bestOf below the live game clears the marker
    p.append([{ type: 'matchup.upsert', payload: { id: 'm', stageId: 's', bestOf: 1, slotA: { kind: 'team', teamId: 't1' }, slotB: { kind: 'team', teamId: 't2' } }, seq: 100, ts: 100, actor: 'x' }]);
    expect(p.state.matchups.m!.live).toBeNull();
  });
});

describe('configSeedEvents', () => {
  it('rebuilds structure without results, in a valid order', () => {
    const ms = doubleElim(['t1', 't2', 't3', 't4'], { stageId: 's', bestOf: 3, grandFinalReset: true });
    // generator order is valid; the seed must re-derive a valid order from unordered state
    const src = project([...base, ...ms.map((m) => ({ type: 'matchup.upsert', payload: m }) as EventInput)]);
    const first = ms[0]!.id;
    src.append([
      { type: 'matchup.declareWinner', payload: { matchupId: first, winner: 'a' }, seq: 1000, ts: 1000, actor: 'x' },
      { type: 'slot.override', payload: { matchupId: first, side: 'b', teamId: 't4' }, seq: 1001, ts: 1001, actor: 'x' },
      { type: 'metric.inc', payload: { ref: { matchupId: first, game: 0, half: 0 }, metric: 'gens', delta: 2 }, seq: 1002, ts: 1002, actor: 'x' },
    ] as LogEntry[]);
    const seed = configSeedEvents(src.state, { config: { sandbox: true } });
    const copy = project(seed); // throws if any event is invalid in order
    expect(copy.state.config.sandbox).toBe(true);
    expect(Object.keys(copy.state.matchups).sort()).toEqual(Object.keys(src.state.matchups).sort());
    expect(copy.state.matchups[first]!.declaredWinner).toBeNull();
    expect(copy.state.matchups[first]!.overrides).toEqual({});
    expect(copy.state.matchups[first]!.games[0]!.halves[0].values).toEqual({});
    expect(copy.state.teams).toEqual(src.state.teams);
    const withOv = project(configSeedEvents(src.state, { includeOverrides: true }));
    expect(withOv.state.matchups[first]!.overrides).toEqual({ b: 't4' });
  });
});

describe('scoring settings', () => {
  const cfg = {
    optionalMetrics: { deathHooks: true, escapes: false },
    unpoweredFullHooksCheck: true,
    winnerRule: { order: ['hookStages', 'deathHooks'] },
  };
  it('default to off, and are copied by the seed', () => {
    expect(project([]).state.config).toMatchObject({ optionalMetrics: { deathHooks: false, escapes: false }, unpoweredFullHooksCheck: false, winnerRule: null });
    const src = project([...base, { type: 'config.set', payload: cfg }]);
    expect(project(configSeedEvents(src.state)).state.config).toMatchObject(cfg);
  });
  it('a rule can be cleared, and turning a metric off keeps its values', () => {
    const r = { matchupId: 'mx', game: 0, half: 0 } as const;
    const p = project([
      ...base,
      { type: 'matchup.upsert', payload: { id: 'mx', stageId: 's', bestOf: 1, slotA: { kind: 'team', teamId: 't1' }, slotB: { kind: 'team', teamId: 't2' } } },
      { type: 'config.set', payload: cfg },
      { type: 'metric.set', payload: { ref: r, metric: 'deathHooks', value: 3 } },
      { type: 'config.set', payload: { winnerRule: null, optionalMetrics: { deathHooks: false, escapes: false } } },
    ]);
    expect(p.state.config.winnerRule).toBeNull();
    expect(p.state.matchups.mx!.games[0]!.halves[0].values).toEqual({ deathHooks: 3 });
  });
});

describe('checkExportLog', () => {
  const e = (seq: number, ts: number, ev: EventInput = { type: 'team.remove', payload: { id: 'x' } }) => ({ ...ev, seq, ts, actor: 'a' }) as LogEntry;
  it('accepts contiguous monotonic logs and rejects others', () => {
    expect(checkExportLog([e(1, 1), e(2, 1), e(3, 5)])).toBeNull();
    expect(checkExportLog([e(1, 1), e(3, 2)])).toBe('non_contiguous_seq');
    expect(checkExportLog([e(1, 5), e(2, 1)])).toBe('non_monotonic_ts');
    expect(checkExportLog([e(1, 1, { type: 'revoke', payload: { seq: 1 } })])).toBe('invalid_revoke');
  });
});

describe('sortedMatchups with double elim', () => {
  it('lists upper, then lower, then grand final', async () => {
    const { sortedMatchups } = await import('../src');
    const ms = doubleElim(['t1', 't2', 't3', 't4'], { stageId: 's', bestOf: 1, grandFinalReset: true });
    const p = project([...base, ...ms.map((m) => ({ type: 'matchup.upsert', payload: m }) as EventInput)]);
    const parts = sortedMatchups(p.state, 's').map((m) => m.id.replace(/^s-/, '')[0]);
    expect(parts.join('')).toMatch(/^u+l+g+$/);
  });
});
