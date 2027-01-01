import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, evaluateWinnerRule, WINNER_RULE_PRESETS, winnerRulePreset, type EventConfig, type Half } from '../src';

const cfg = (order: string[] | null = ['gens', 'hookStages', 'freshHooks'], o: Partial<EventConfig> = {}): EventConfig => ({ ...DEFAULT_CONFIG, winnerRule: order && { order }, ...o });
const mk = (killer: 'a' | 'b' | null, values: Record<string, number>, o: Partial<Half> = {}): Half => ({ killer, values, timers: {}, ...o });
/** a is killer first: a's hooks are in half 1 and its gens in half 2. */
const set = (h1: Record<string, number>, h2: Record<string, number>, o1: Partial<Half> = {}, o2: Partial<Half> = {}) => ({ halves: [mk('a', h1, o1), mk('b', h2, o2)] as [Half, Half] });

describe('evaluateWinnerRule', () => {
  it('the first metric that differs decides, larger wins', () => {
    expect(evaluateWinnerRule(cfg(), set({ gens: 3, hookStages: 9 }, { gens: 4, hookStages: 12 }))).toEqual({ winner: 'a', decidingMetric: 'gens', a: 4, b: 3 });
    expect(evaluateWinnerRule(cfg(), set({ gens: 3, hookStages: 7 }, { gens: 3, hookStages: 9 }))).toEqual({ winner: 'b', decidingMetric: 'hookStages', a: 7, b: 9 });
    expect(evaluateWinnerRule(cfg(['freshHooks', 'gens']), set({ gens: 5, freshHooks: 4 }, { gens: 0, freshHooks: 3 }))).toMatchObject({ winner: 'a', decidingMetric: 'freshHooks' });
  });

  it('all equal is a draw; missing values count as 0', () => {
    expect(evaluateWinnerRule(cfg(), set({ gens: 3 }, { gens: 3 }))).toEqual({ winner: 'draw', decidingMetric: null, a: null, b: null });
    expect(evaluateWinnerRule(cfg(), set({ gens: 0 }, { hookStages: 1 }))).toMatchObject({ winner: 'b', a: 0, b: 1 });
  });

  it('uses penalties while they are on', () => {
    const g = set({ gens: 3, hookStages: 8 }, { gens: 3, hookStages: 8 }, { penalties: { killer: 0.5 } });
    expect(evaluateWinnerRule(cfg(undefined, { hookPenalty: { enabled: true, unit: 0.5 } }), g)).toEqual({ winner: 'b', decidingMetric: 'hookStages', a: 7.5, b: 8 });
    expect(evaluateWinnerRule(cfg(), g)).toMatchObject({ winner: 'draw' });
  });

  it('null without a rule, outside 1v4, or while a half is not ready', () => {
    const ok = set({ gens: 3 }, { gens: 4 });
    expect(evaluateWinnerRule(cfg(null), ok)).toBeNull();
    expect(evaluateWinnerRule(cfg([]), ok)).toBeNull();
    expect(evaluateWinnerRule(cfg(undefined, { mode: '1v1' }), ok)).toBeNull();
    expect(evaluateWinnerRule(cfg(), { halves: [mk(null, { gens: 3 }), mk('b', { gens: 4 })] })).toBeNull();
    expect(evaluateWinnerRule(cfg(), set({ gens: 3 }, {}))).toBeNull();
    expect(evaluateWinnerRule(cfg(), set({ gens: 3 }, {}, {}, { locked: true }))).toMatchObject({ winner: 'b' });
    expect(evaluateWinnerRule(cfg(), set({ gens: 3 }, { gens: 4 }, { timers: { chase: 1 } }))).toBeNull();
  });

  it('skips metrics that are off, gone or timers; null when none is left', () => {
    const g = set({ gens: 3, escapes: 0, t: 1 }, { gens: 3, escapes: 2, t: 9 });
    const customMetrics = [{ id: 't', label: { primary: 'T' }, kind: 'time', side: 'killer', min: 0, max: 99 } as const];
    expect(evaluateWinnerRule(cfg(['gone', 't', 'escapes', 'gens'], { customMetrics: [...customMetrics] }), g)).toMatchObject({ winner: 'draw' });
    expect(evaluateWinnerRule(cfg(['escapes']), g)).toBeNull();
    expect(evaluateWinnerRule(cfg(['escapes'], { optionalMetrics: { deathHooks: false, escapes: true } }), g)).toMatchObject({ winner: 'a', a: 2, b: 0 });
  });

  it('compares custom count metrics', () => {
    const customMetrics = [{ id: 'pallets', label: { primary: 'P' }, kind: 'count', side: 'survivor', min: 0, max: 99 } as const];
    expect(evaluateWinnerRule(cfg(['pallets'], { customMetrics: [...customMetrics] }), set({ pallets: 5 }, { pallets: 2 }))).toMatchObject({ winner: 'b', a: 2, b: 5 });
  });

  it('presets', () => {
    expect(winnerRulePreset(null)).toBe('none');
    expect(winnerRulePreset(WINNER_RULE_PRESETS.gens_hooks_fresh)).toBe('gens_hooks_fresh');
    expect(winnerRulePreset({ order: ['hookStages', 'gens'] })).toBe('custom');
    expect(winnerRulePreset({ order: [] })).toBe('custom');
  });
});
