import { describe, expect, it } from 'vitest';
import { defaultCasterState, overlayData, reduce, type CasterState, type EventInput } from '../src';
import { LogBuilder, basicSetup, fslot, halfResultText, matchup, ref, team, tslot } from './helpers';

const build = (...evs: EventInput[]) => {
  const log = new LogBuilder();
  log.addAll([...basicSetup(), ...evs]);
  return reduce(log.entries);
};
const caster = (p: Partial<CasterState> = {}): CasterState => ({ ...defaultCasterState(0), matchupId: 'm1', ...p });

describe('overlayData', () => {
  it('shows scores, resolved slots and the current half of the selected matchup', () => {
    const state = build(
      matchup('m2', 's1', fslot('m1'), tslot(null), { order: 1 }),
      { type: 'half.setKiller', payload: { ref: ref('m1'), killer: 'a' } },
      { type: 'metric.set', payload: { ref: ref('m1'), metric: 'hookStages', value: 7 } },
      { type: 'metric.set', payload: { ref: ref('m1'), metric: 'gens', value: 3 } },
      { type: 'game.declareWinner', payload: { matchupId: 'm1', game: 0, winner: 'a' } },
      { type: 'matchup.setLive', payload: { matchupId: 'm1', live: { game: 0, half: 0 } } },
      { type: 'matchup.declareWinner', payload: { matchupId: 'm1', winner: 'a' } },
    );
    const d = overlayData(state, { cursor: state.cursor, delayMs: 0, now: 1e6, caster: caster({ lang: 'ja' }) });
    expect(d).toMatchObject({ lang: 'ja', caster: { scene: 'scoreboard', visible: true, hold: false }, stage: { id: 's1', label: 'ステージs1' } });
    expect(d.matchup).toMatchObject({
      id: 'm1',
      a: { name: 'T1', score: 1, role: 'killer' },
      b: { name: 'T2', score: 0, role: 'survivor' },
      winner: 'a',
      current: { game: 1, half: 1, marked: true },
    });
    expect(d.matchup!.a.metrics.find((x) => x.id === 'hookStages')).toMatchObject({ value: 7, penalty: null, ticking: false });
    expect(d.matchup!.b.metrics.find((x) => x.id === 'gens')).toMatchObject({ value: 3 });
    expect(d.matchups.map((m) => [m.id, m.a.name, m.b.name])).toEqual([
      ['m1', 'T1', 'T2'],
      ['m2', 'T1', null],
    ]);
  });

  it('lists optional metrics only while they are on, in overlays and texts; the winner rule never shows', () => {
    const evs: EventInput[] = [
      { type: 'config.set', payload: { optionalMetrics: { deathHooks: true, escapes: true }, winnerRule: { order: ['hookStages'] } } },
      { type: 'half.setKiller', payload: { ref: ref('m1'), killer: 'a' } },
      { type: 'metric.set', payload: { ref: ref('m1'), metric: 'deathHooks', value: 2 } },
      { type: 'metric.set', payload: { ref: ref('m1'), metric: 'escapes', value: 1 } },
    ];
    const show = (state: ReturnType<typeof build>) => {
      const m = overlayData(state, { cursor: state.cursor, delayMs: 0, now: 0 }, { matchup: 'm1' }).matchup!;
      return [m.a.metrics, m.b.metrics].map((l) => l.map((x) => `${x.id}=${x.value}`).join());
    };
    const on = build(...evs);
    expect(show(on)).toEqual(['hookStages=0,freshHooks=0,deathHooks=2', 'gens=0,escapes=1']);
    expect(halfResultText(on, 'm1', 0, 0, 'en')!.text).toMatch(/Death hooks: 2\).*\(Gens: 0 \/ Escapes: 1\)/);
    expect(JSON.stringify(overlayData(on, { cursor: on.cursor, delayMs: 0, now: 0 }, { matchup: 'm1' }))).not.toContain('winnerRule');
    const off = build(...evs, { type: 'config.set', payload: { optionalMetrics: { deathHooks: false, escapes: false } } });
    expect(show(off)).toEqual(['hookStages=0,freshHooks=0', 'gens=0']);
  });

  it('includes penalties in the value', () => {
    const state = build(
      { type: 'config.set', payload: { hookPenalty: { enabled: true, unit: 0.5 } } },
      { type: 'half.setKiller', payload: { ref: ref('m1'), killer: 'a' } },
      { type: 'metric.set', payload: { ref: ref('m1'), metric: 'hookStages', value: 7 } },
      { type: 'half.setPenalty', payload: { ref: ref('m1'), killer: 0.5 } },
    );
    const d = overlayData(state, { cursor: state.cursor, delayMs: 0, now: 0 }, { matchup: 'm1' });
    const hooks = d.matchup!.a.metrics.find((x) => x.id === 'hookStages')!;
    expect(hooks.value).toBe(6.5);
    expect(hooks.penalty).toContain('0.5');
  });

  it('measures running stopwatches at stream time, and freezes them on hold', () => {
    const state = build(
      { type: 'config.set', payload: { mode: '1v1' } },
      { type: 'half.setKiller', payload: { ref: ref('m1'), killer: 'a' } },
      { type: 'timer.start', payload: { ref: ref('m1'), metric: 'chaseTimeMs' } },
    );
    const started = state.cursorTs;
    const at = (cs: CasterState) => {
      const m = overlayData(state, { cursor: state.cursor, delayMs: 5000, now: started + 8000, caster: cs }).matchup!;
      return [...m.a.metrics, ...m.b.metrics].find((x) => x.kind === 'time');
    };
    expect(at(caster())).toMatchObject({ value: 3000, ticking: true });
    expect(at(caster({ mode: 'hold' }))).toMatchObject({ value: 0, ticking: false });
  });

  it('selection beats the caster; unknown ids and no caster show no matchup', () => {
    const state = build(
      matchup('m2', 's1', tslot('t3'), tslot('t1')),
      { type: 'group.upsert', payload: { id: 'g1', stageId: 's1', label: { primary: 'Group A' }, order: 0, teamIds: ['t1', 't3'] } },
      team('t4'),
    );
    const v = { cursor: state.cursor, delayMs: 0, now: 0 };
    expect(overlayData(state, { ...v, caster: caster() }, { matchup: 'm2' }).matchup!.id).toBe('m2');
    expect(overlayData(state, v, { matchup: 'nope' }).matchup).toBeNull();
    const none = overlayData(state, v);
    expect(none).toMatchObject({ caster: null, matchup: null, stage: null, groups: [], lang: 'en' });
    expect(overlayData(state, v, { focus: 'g1' }).groups).toMatchObject([{ label: 'Group A', rows: [{ name: 'T1', wins: 0 }, { name: 'T3' }] }]);
  });
});
