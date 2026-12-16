import { describe, expect, it } from 'vitest';
import { Projector, horizonSeq, type EventInput, type LogEntry, singleElim, resolveSlot, roundRobin, seriesScore } from '../src';

let seq = 0;
const mk = (ev: EventInput, ts = seq * 1000): LogEntry => ({ ...ev, seq: ++seq, ts, actor: 'x' } as LogEntry);

describe('smoke', () => {
  it('counts, undoes, redoes, and delays', () => {
    seq = 0;
    const p = new Projector();
    const ref = { matchupId: 'm1', game: 0, half: 0 as const };
    p.append([
      mk({ type: 'team.upsert', payload: { id: 't1', name: { primary: 'A' }, short: 'A', color: '#ff0000' } }),
      mk({ type: 'team.upsert', payload: { id: 't2', name: { primary: 'B' }, short: 'B', color: '#00ff00' } }),
      mk({ type: 'stage.upsert', payload: { id: 's1', kind: 'single_elim', label: { primary: 'Playoffs' }, order: 0, bestOf: 3 } }),
      mk({ type: 'matchup.upsert', payload: { id: 'm1', stageId: 's1', bestOf: 3, slotA: { kind: 'team', teamId: 't1' }, slotB: { kind: 'team', teamId: 't2' } } }),
      mk({ type: 'half.setKiller', payload: { ref, killer: 'a' } }),
      mk({ type: 'metric.inc', payload: { ref, metric: 'gens', delta: 1 } }),
      mk({ type: 'metric.inc', payload: { ref, metric: 'gens', delta: 1 } }),
    ]);
    const half = () => p.state.matchups.m1!.games[0]!.halves[0];
    expect(half().values.gens).toBe(2);
    expect(p.state.matchups.m1!.games[0]!.halves[1].killer).toBe('b');
    p.append([mk({ type: 'revoke', payload: { seq: 7 } })]);
    expect(half().values.gens).toBe(1);
    p.append([mk({ type: 'revoke', payload: { seq: 8 } })]); // redo
    expect(half().values.gens).toBe(2);
    p.append([mk({ type: 'game.declareWinner', payload: { matchupId: 'm1', game: 0, winner: 'b' } })]);
    expect(seriesScore(p.state.matchups.m1!)).toMatchObject({ a: 0, b: 1 });
    expect(horizonSeq(p.entries, 7000, 1000)).toBe(7);
    expect(horizonSeq(p.entries, 0, 1000)).toBe(0);
  });
  it('single elim with byes auto-fills', () => {
    const ms = singleElim(['t1', 't2', 't3'], { stageId: 's', bestOf: 3 });
    expect(ms.map((m) => m.id)).toEqual(['s-r0-m1', 's-r1-m0']);
    const final = ms.find((m) => m.id === 's-r1-m0')!;
    expect(final.slotA).toEqual({ kind: 'team', teamId: 't1' });
    expect(final.slotB).toEqual({ kind: 'from', matchupId: 's-r0-m1', take: 'winner' });
    seq = 0;
    const p = new Projector([
      mk({ type: 'stage.upsert', payload: { id: 's', kind: 'single_elim', label: { primary: 'P' }, order: 0, bestOf: 3 } }),
      ...ms.map((m) => mk({ type: 'matchup.upsert', payload: m })),
      mk({ type: 'matchup.declareWinner', payload: { matchupId: 's-r0-m1', winner: 'b' } }),
    ]);
    expect(resolveSlot(p.state, p.state.matchups['s-r1-m0']!, 'b')).toBe('t3');
  });
  it('round robin covers all pairs once', () => {
    const ms = roundRobin({ id: 'g', stageId: 's', label: { primary: 'G' }, order: 0, teamIds: ['a', 'b', 'c', 'd', 'e'] }, 1);
    expect(ms.length).toBe(10);
    const pairs = new Set(ms.map((m) => [ (m.slotA as any).teamId, (m.slotB as any).teamId ].sort().join()));
    expect(pairs.size).toBe(10);
  });
});
