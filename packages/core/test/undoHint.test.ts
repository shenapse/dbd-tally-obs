import { describe, expect, it } from 'vitest';
import { Projector, annotateUndone, horizonSeq, reduce, revokeIndex, type EventInput, type LogEntry } from '../src';

const ref = { matchupId: 'm', game: 0, half: 0 as const };
function build(spec: [EventInput, number][]): LogEntry[] {
  return spec.map(([ev, ts], i) => ({ ...ev, seq: i + 1, ts, actor: 'x' }) as LogEntry);
}
const setup: [EventInput, number][] = [
  [{ type: 'stage.upsert', payload: { id: 's', kind: 'custom', label: { primary: 'S' }, order: 0, bestOf: 1 } }, 0],
  [{ type: 'matchup.upsert', payload: { id: 'm', stageId: 's', bestOf: 1, slotA: { kind: 'team', teamId: null }, slotB: { kind: 'team', teamId: null } } }, 0],
];
const inc = (ts: number): [EventInput, number] => [{ type: 'metric.inc', payload: { ref, metric: 'gens', delta: 1 } }, ts];
const rev = (seq: number, ts: number): [EventInput, number] => [{ type: 'revoke', payload: { seq } }, ts];

/** Simulate what a delayed reader sees at each time t: annotated prefix up to its horizon. */
function viewAt(log: LogEntry[], t: number, delay: number) {
  const h = horizonSeq(log, t, delay);
  return reduce(annotateUndone(log.slice(0, h), delay, revokeIndex(log)));
}
const gens = (s: ReturnType<typeof reduce>) => s.matchups.m?.games[0]?.halves[0].values.gens ?? 0;

describe('undo hints for delayed readers', () => {
  it('a mistake undone within the delay never appears', () => {
    const log = build([...setup, inc(1000), inc(2000), rev(4, 5000)]); // seq4 undone 3s later
    for (let t = 0; t <= 30000; t += 250) {
      const g = gens(viewAt(log, t, 10000));
      expect(g).toBeLessThanOrEqual(1);
    }
    expect(gens(viewAt(log, 30000, 10000))).toBe(1);
  });
  it('an undo after the delay window shows the value then corrects it', () => {
    const log = build([...setup, inc(1000), rev(3, 20000)]);
    expect(gens(viewAt(log, 12000, 10000))).toBe(1);
    expect(gens(viewAt(log, 31000, 10000))).toBe(0);
  });
  it('undo then redo later still re-applies the entry', () => {
    const log = build([...setup, inc(1000), rev(3, 2000), rev(4, 60000)]);
    expect(gens(viewAt(log, 11000, 10000))).toBe(0);
    expect(gens(viewAt(log, 13000, 10000))).toBe(0);
    expect(gens(viewAt(log, 71000, 10000))).toBe(1);
  });
  it('quick undo+redo inside the window is invisible', () => {
    const log = build([...setup, inc(1000), rev(3, 2000), rev(4, 3000)]);
    for (let t = 11000; t <= 20000; t += 100) expect(gens(viewAt(log, t, 10000))).toBe(1);
  });
  it('Projector incremental matches reduce with hints', () => {
    const log = build([...setup, inc(1000), inc(1500), rev(4, 3000), rev(5, 4000), rev(6, 30000)]);
    const idx = revokeIndex(log);
    const p = new Projector();
    let cur = 0;
    for (let t = 0; t <= 50000; t += 500) {
      const h = horizonSeq(log, t, 10000);
      if (h > cur) {
        p.append(annotateUndone(log.slice(cur, h), 10000, idx));
        cur = h;
      }
      expect(p.state.matchups).toEqual(viewAt(log, t, 10000).matchups);
    }
  });
});
