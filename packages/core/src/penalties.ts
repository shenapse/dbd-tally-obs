import type { EventConfig, Half, MetricDef, Side } from './types';

// Hook stage penalties for rule violations. Optional, set up by the organizer (1v4 only).
// A half keeps the tapped hook stage count and the penalties apart; what is shown is their sum:
// a penalty on the killer side takes hook stages away, one on the survivor side adds them. Both
// therefore count for the team playing killer, and may push the result below 0 or above the max.

export const HOOK_METRIC_ID = 'hookStages';
/** Largest penalty for one side in one half: every hook stage there is. */
export const PENALTY_MAX = 12;

type PenaltyConfig = Pick<EventConfig, 'mode' | 'hookPenalty'>;

/** Drop floating-point noise: amounts have at most 2 decimals. */
export const round2 = (v: number): number => Math.round(v * 100) / 100;

/** A penalty amount staff may enter for one side of a half: 0 to `PENALTY_MAX`, at most 2 decimals. */
export const isPenaltyAmount = (v: number): boolean => v >= 0 && v <= PENALTY_MAX && round2(v) === v;

export const penaltiesOn = (config: PenaltyConfig): boolean => config.hookPenalty.enabled && config.mode === '1v4';

/** Penalty amount of one side in a half, as entered (never negative). */
export const penaltyAmount = (half: Half, side: Side): number => half.penalties?.[side] ?? 0;

/** How penalties change a hook stage number. Kept apart, so that −0.5 and +0.5 don't hide each other. */
export interface HookPenalty {
  /** Taken away: penalties on the killer side. */
  minus: number;
  /** Added: penalties on the survivor side. */
  plus: number;
}

/** The penalties that apply to `def` in a half, or null if there are none (or the organizer has them off). */
export function hookPenalty(config: PenaltyConfig, half: Half, def: Pick<MetricDef, 'id'>): HookPenalty | null {
  if (def.id !== HOOK_METRIC_ID || !penaltiesOn(config)) return null;
  const minus = penaltyAmount(half, 'killer');
  const plus = penaltyAmount(half, 'survivor');
  return minus || plus ? { minus, plus } : null;
}

export function addPenalties(x: HookPenalty | null, y: HookPenalty | null): HookPenalty | null {
  if (!x || !y) return x ?? y;
  return { minus: round2(x.minus + y.minus), plus: round2(x.plus + y.plus) };
}

export const applyPenalty = (value: number, p: HookPenalty | null): number => (p ? round2(value - p.minus + p.plus) : value);

/** "−0.5", "+0.5", or "−0.5 +0.5" when both sides were penalized. */
export const formatPenalty = (p: HookPenalty): string =>
  [p.minus ? `−${p.minus}` : '', p.plus ? `+${p.plus}` : ''].filter(Boolean).join(' ');
