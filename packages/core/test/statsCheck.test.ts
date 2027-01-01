import { describe, expect, it } from 'vitest';
import { gameStatsIssues, halfStatsIssues, type Half, type StatsCheckConfig } from '../src';

type Opts = Partial<Omit<StatsCheckConfig, 'optionalMetrics'>> & { death?: boolean; esc?: boolean };
const cfg = ({ death = false, esc = false, ...o }: Opts = {}): StatsCheckConfig => ({
  mode: '1v4',
  customMetrics: [],
  hookStatsCheck: true,
  ...o,
  optionalMetrics: { deathHooks: death, escapes: esc },
});
const both = { death: true, esc: true };

/** [gens, stages, fresh, death, escapes] */
type Row = [number, number, number, number?, number?];
const half = ([gens, hookStages, freshHooks, deathHooks, escapes]: Row, locked?: boolean): Pick<Half, 'values' | 'locked'> => ({
  values: { gens, hookStages, freshHooks, ...(deathHooks !== undefined && { deathHooks }), ...(escapes !== undefined && { escapes }) },
  ...(locked && { locked }),
});
const rules = (o: Opts, row: Row, finished = false) => halfStatsIssues(cfg(o), half(row), finished).map((x) => x.rule);

describe('halfStatsIssues', () => {
  it('without optional metrics: ceil(stages / 3) to min(stages, 4) fresh hooks', () => {
    for (let stages = 0; stages <= 12; stages++)
      for (let fresh = 0; fresh <= 4; fresh++) {
        const over = fresh > Math.min(4, stages);
        expect(rules({}, [5, stages, fresh]), `${stages}/${fresh}`).toEqual(over ? ['freshOverStages'] : fresh < Math.ceil(stages / 3) ? ['stagesOverFresh'] : []);
        expect(rules({ hookStatsCheck: false }, [5, stages, fresh])).toEqual(over ? ['freshOverStages'] : []);
      }
  });

  it('carries the raw values and the bound; 1v4 only; missing values are 0', () => {
    expect(halfStatsIssues(cfg(), half([2, 5, 1]), false)).toEqual([{ rule: 'stagesOverFresh', gens: 2, stages: 5, fresh: 1, death: 0, escapes: 0, limit: 2 }]);
    expect(halfStatsIssues(cfg(both), { values: {} }, true)).toEqual([]);
    expect(halfStatsIssues(cfg({ mode: '1v1', ...both }), half([0, 5, 0, 4, 4]), true)).toEqual([]);
  });

  it('ignores values of metrics that are off', () => {
    expect(rules({}, [0, 3, 1, 4, 4])).toEqual([]);
  });

  it('a custom metric with an optional metric\'s id is not checked', () => {
    const custom = { id: 'escapes', label: { primary: 'X' }, kind: 'count', side: 'survivor', min: 0, max: 99 } as const;
    expect(halfStatsIssues(cfg({ customMetrics: [custom] }), { values: { escapes: 50 } }, false)).toEqual([]);
  });

  it('death hooks: at most the fresh hooks, and one stage each', () => {
    expect(rules({ death: true }, [5, 6, 2, 3])).toEqual(['deathOverFresh']);
    expect(rules({ death: true, hookStatsCheck: false }, [5, 6, 2, 3])).toEqual(['deathOverFresh']);
    expect(rules({ death: true }, [5, 3, 2, 2])).toEqual(['hooksOverStages']);
    expect(rules({ death: true, hookStatsCheck: false }, [5, 3, 2, 2])).toEqual(['hooksOverStages']);
    // One cause, one line.
    expect(rules({ death: true }, [5, 1, 2, 0])).toEqual(['freshOverStages']);
  });

  it('death hooks: stages <= fresh + 2 × death, only while stages come from hooks', () => {
    expect(rules({ death: true }, [5, 6, 2, 2])).toEqual([]);
    expect(rules({ death: true }, [5, 5, 3, 0])).toEqual(['stagesOverHooks']);
    expect(rules({ death: true, hookStatsCheck: false }, [5, 5, 3, 0])).toEqual([]);
  });

  it('escapes: an escaped survivor has at most 2 stages', () => {
    expect(rules({ esc: true }, [5, 8, 4, undefined, 4])).toEqual([]);
    expect(rules({ esc: true }, [5, 9, 4, undefined, 4])).toEqual(['escapesOverStages']);
    expect(rules({ esc: true, hookStatsCheck: false }, [5, 12, 4, undefined, 1])).toEqual(['escapesOverStages']);
  });

  it('escapes: not more than the survivors whose 3rd stage was not reached', () => {
    // 2 fresh + 2 death + 2 third stages: 2 survivors are dead.
    expect(rules(both, [5, 6, 2, 2, 2])).toEqual([]);
    expect(rules(both, [5, 6, 2, 2, 3])).toEqual(['escapesOverDeaths']);
    expect(rules({ ...both, hookStatsCheck: false }, [5, 6, 2, 2, 3])).toEqual([]);
  });

  it('escapes: without 5 gens, the hatch is for one', () => {
    expect(rules({ esc: true }, [4, 0, 0, undefined, 1])).toEqual([]);
    expect(rules({ esc: true, hookStatsCheck: false }, [4, 0, 0, undefined, 2])).toEqual(['escapesUnpowered']);
    expect(rules({ esc: true }, [5, 0, 0, undefined, 4])).toEqual([]);
  });

  it('with everything on, accepts exactly the numbers four survivors can produce', () => {
    // Each survivor: 0–2 stages and out or left behind, or 3 stages (dead).
    const possible = new Set<string>();
    const walk = (n: number, h: number, f: number, d: number, e: number) => {
      if (n === 4) return void possible.add([h, f, d, e].join());
      for (const s of [0, 1, 2, 3]) for (const out of s < 3 ? [0, 1] : [0]) walk(n + 1, h + s, f + +(s >= 1), d + +(s >= 2), e + out);
    };
    walk(0, 0, 0, 0, 0);
    for (let h = 0; h <= 12; h++)
      for (let f = 0; f <= 4; f++)
        for (let d = 0; d <= 4; d++)
          for (let e = 0; e <= 4; e++) expect(rules(both, [5, h, f, d, e]).length === 0, [h, f, d, e].join()).toBe(possible.has([h, f, d, e].join()));
  });

  describe('unpoweredFullHooksCheck', () => {
    const on = { unpoweredFullHooksCheck: true };
    it('only for finished halves, and off by default', () => {
      expect(rules(on, [4, 9, 4], true)).toEqual(['stagesUnpowered']);
      expect(rules(on, [4, 9, 4], false)).toEqual([]);
      expect(rules({}, [4, 9, 4], true)).toEqual([]);
      expect(rules(on, [4, 12, 4], true)).toEqual([]);
      expect(rules(on, [5, 9, 4], true)).toEqual([]);
    });
    it('skips a half with no stats, unless it is locked', () => {
      expect(halfStatsIssues(cfg(on), { values: {} }, true)).toEqual([]);
      expect(halfStatsIssues(cfg(on), { values: {}, locked: true }, true).map((x) => x.rule)).toEqual(['stagesUnpowered']);
    });
    it('is part of the set check, per half', () => {
      const halves = [half([5, 9, 4]), half([3, 9, 4])].map((h) => ({ killer: null, timers: {}, ...h })) as [Half, Half];
      expect(gameStatsIssues(cfg(on), { halves }).map((x) => [x.half, x.issue.rule])).toEqual([[1, 'stagesUnpowered']]);
    });
  });
});
