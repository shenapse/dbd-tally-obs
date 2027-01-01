import { metricsFor, type MetricsConfig } from './metrics';
import { adjustedValue, creditedSide } from './selectors';
import { isHalfEmpty } from './statsCheck';
import type { AB, EventConfig, Game, WinnerRule } from './types';

// Optional event or stage rule that says which team wins a set from its stats. It never declares anything:
// staff see what the rule gives, and confirm a declaration that goes against it.

export type WinnerRulePreset = 'none' | 'gens_hooks_fresh' | 'custom';

/** Orders staff can pick without building one. */
export const WINNER_RULE_PRESETS: Record<Exclude<WinnerRulePreset, 'custom'>, WinnerRule | null> = {
  none: null,
  gens_hooks_fresh: { order: ['gens', 'hookStages', 'freshHooks'] },
};

/** The preset a saved rule corresponds to. */
export function winnerRulePreset(rule: WinnerRule | null | undefined): WinnerRulePreset {
  if (!rule) return 'none';
  return rule.order.join() === WINNER_RULE_PRESETS.gens_hooks_fresh!.order.join() ? 'gens_hooks_fresh' : 'custom';
}

export type WinnerRuleConfig = MetricsConfig & Pick<EventConfig, 'hookPenalty'> & Partial<Pick<EventConfig, 'winnerRule'>>;

/** What the rule gives for a set: the first metric that differs decides, and the larger number wins. */
export type WinnerRuleResult =
  | { winner: AB; /** Metric id. */ decidingMetric: string; a: number; b: number }
  | { winner: 'draw'; decidingMetric: null; a: null; b: null };

/**
 * Compare both teams along the event's winner rule, with penalties applied. Null when there is nothing
 * to go by: no rule, not 1v4, or a set that isn't fully entered (no killer side, an empty half, a running timer).
 */
export function evaluateWinnerRule(config: WinnerRuleConfig, game: Pick<Game, 'halves'>): WinnerRuleResult | null {
  if (!config.winnerRule || config.mode !== '1v4') return null;
  if (game.halves.some((h) => !h.killer || isHalfEmpty(h) || Object.keys(h.timers).length > 0)) return null;
  const counts = new Map(metricsFor(config).filter((m) => m.kind === 'count').map((m) => [m.id, m]));
  // Metrics that were removed or turned off since the rule was set are skipped.
  const order = config.winnerRule.order.flatMap((id) => counts.get(id) ?? []);
  if (!order.length) return null;
  for (const def of order) {
    const valueOf = (side: AB) => {
      const half = game.halves.find((h) => creditedSide(h, def) === side);
      return half && adjustedValue(config, half, def);
    };
    const a = valueOf('a');
    const b = valueOf('b');
    if (a === undefined || b === undefined) return null;
    if (a !== b) return { winner: a > b ? 'a' : 'b', decidingMetric: def.id, a, b };
  }
  return { winner: 'draw', decidingMetric: null, a: null, b: null };
}
