import { HOOK_METRIC_ID } from './penalties';
import type { EventConfig, Game, Half } from './types';

// Cross-check of the 1v4 hook stats of a half. Each survivor hooked at least once is one fresh hook
// and gives 1–3 hook stages, so ceil(hookStages / 3) <= freshHooks <= hookStages. Some event rules
// give hook stages without a hook (mori, bleed-out, disconnect); there the organizer turns the
// lower bound off (`hookStatsCheck`), and only "every fresh hook is a hook stage" is checked.
// Live presses and undo are never checked: staff press the two stats one at a time. The check runs
// when a set winner is declared, and when staff ask for it.

export const FRESH_HOOK_METRIC_ID = 'freshHooks';
/** Hook stages one survivor can give. */
export const STAGES_PER_SURVIVOR = 3;
const SURVIVORS = 4;

type CheckConfig = Pick<EventConfig, 'mode' | 'hookStatsCheck'>;

/** A half whose hook stages and fresh hooks can't happen together. */
export interface HookStatsIssue {
  /** Raw hook stages (penalties not applied). */
  hookStages: number;
  freshHooks: number;
  /** Fresh hooks this many hook stages allow. */
  minFresh: number;
  maxFresh: number;
}

/** Fresh hooks a number of hook stages allows, under the event's rule. */
export function freshHooksRange(config: CheckConfig, hookStages: number): { min: number; max: number } {
  const stages = Math.max(0, hookStages);
  return {
    min: config.hookStatsCheck ? Math.min(SURVIVORS, Math.ceil(stages / STAGES_PER_SURVIVOR)) : 0,
    max: Math.min(SURVIVORS, stages),
  };
}

/** Why a half's hook stats don't add up, or null when they do (or the event isn't 1v4). Penalties are left out on purpose. */
export function hookStatsIssue(config: CheckConfig, half: Pick<Half, 'values'>): HookStatsIssue | null {
  if (config.mode !== '1v4') return null;
  const hookStages = half.values[HOOK_METRIC_ID] ?? 0;
  const freshHooks = half.values[FRESH_HOOK_METRIC_ID] ?? 0;
  const { min, max } = freshHooksRange(config, hookStages);
  return freshHooks < min || freshHooks > max ? { hookStages, freshHooks, minFresh: min, maxFresh: max } : null;
}

/** The halves of a set whose hook stats don't add up. */
export function gameHookIssues(config: CheckConfig, g: Pick<Game, 'halves'>): { half: 0 | 1; issue: HookStatsIssue }[] {
  return ([0, 1] as const).flatMap((half) => {
    const issue = hookStatsIssue(config, g.halves[half]);
    return issue ? [{ half, issue }] : [];
  });
}
