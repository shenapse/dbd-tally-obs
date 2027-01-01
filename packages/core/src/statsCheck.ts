import { metricsFor, type MetricsConfig } from './metrics';
import { HOOK_METRIC_ID } from './penalties';
import type { EventConfig, Game, Half } from './types';

// Cross-check of the 1v4 stats of a half: numbers that can't happen together in one trial.
//
// Each survivor hooked at least once is one fresh hook and gives 1–3 hook stages; reaching the 2nd
// stage is a death hook, and the 3rd stage is a death. Some event rules give hook stages without a
// hook (mori, bleed-out, disconnect); there the organizer turns `hookStatsCheck` off, which drops the
// rules that derive hook stages from hooks and keeps the ones that hold either way.
//
// Raw values are checked (penalties left out). Live presses and undo are never checked: staff press
// the stats one at a time. The check runs when a set winner is declared, and when staff ask for it.

export const GENS_METRIC_ID = 'gens';
export const FRESH_HOOK_METRIC_ID = 'freshHooks';
export const DEATH_HOOK_METRIC_ID = 'deathHooks';
export const ESCAPE_METRIC_ID = 'escapes';
/** Hook stages one survivor can give. */
export const STAGES_PER_SURVIVOR = 3;
const SURVIVORS = 4;
const MAX_STAGES = SURVIVORS * STAGES_PER_SURVIVOR;
/** Gens that power the exit gates. */
const GENS_TO_POWER = 5;

export type StatsCheckConfig = MetricsConfig & Pick<EventConfig, 'hookStatsCheck'> & Partial<Pick<EventConfig, 'unpoweredFullHooksCheck'>>;

/**
 * - `freshOverStages`: every fresh hook is a hook stage.
 * - `stagesOverFresh`: a survivor gives at most 3 stages (only without death hooks; `stagesOverHooks` is stricter).
 * - `deathOverFresh`: a survivor on their 2nd stage was hooked before.
 * - `hooksOverStages`: a fresh hook and a death hook are one stage each.
 * - `stagesOverHooks`: every survivor on their 2nd stage gives at most 2 more stages than their fresh hook.
 * - `escapesOverStages`: a survivor who escaped gives at most 2 stages.
 * - `escapesOverDeaths`: survivors whose 3rd stage was reached did not escape.
 * - `escapesUnpowered`: without 5 gens only the hatch is left, for one survivor.
 * - `stagesUnpowered`: event rule, without 5 gens all 12 stages are scored. Only true once a half is over.
 */
export type StatsRule =
  | 'freshOverStages'
  | 'stagesOverFresh'
  | 'deathOverFresh'
  | 'hooksOverStages'
  | 'stagesOverHooks'
  | 'escapesOverStages'
  | 'escapesOverDeaths'
  | 'escapesUnpowered'
  | 'stagesUnpowered';

/** One broken rule of a half, with the raw values (penalties not applied; 0 for a metric that is off). */
export interface StatsIssue {
  rule: StatsRule;
  gens: number;
  stages: number;
  fresh: number;
  death: number;
  escapes: number;
  /** The bound that was broken: a minimum for `stagesOverFresh`, `hooksOverStages` and `stagesUnpowered`, else a maximum. */
  limit: number;
}

/** No stats entered and not locked: not played (yet), or a forfeit. */
export const isHalfEmpty = (half: Pick<Half, 'values' | 'locked'>): boolean => !half.locked && Object.keys(half.values).length === 0;

/**
 * The rules a half breaks, empty when its stats add up (or the event isn't 1v4). When one cause breaks
 * several rules, only the one that explains it is listed.
 * @param finished also check `stagesUnpowered`, which every half breaks while it is still being played.
 */
export function halfStatsIssues(config: StatsCheckConfig, half: Pick<Half, 'values' | 'locked'>, finished: boolean): StatsIssue[] {
  if (config.mode !== '1v4') return [];
  const enabled = new Set(metricsFor(config).filter((m) => m.builtin).map((m) => m.id));
  const value = (id: string) => (enabled.has(id) ? (half.values[id] ?? 0) : 0);
  const gens = value(GENS_METRIC_ID);
  const stages = value(HOOK_METRIC_ID);
  const fresh = value(FRESH_HOOK_METRIC_ID);
  const death = value(DEATH_HOOK_METRIC_ID);
  const escapes = value(ESCAPE_METRIC_ID);
  const withDeath = enabled.has(DEATH_HOOK_METRIC_ID);
  const withEscapes = enabled.has(ESCAPE_METRIC_ID);

  const out: StatsIssue[] = [];
  const add = (rule: StatsRule, limit: number) => out.push({ rule, gens, stages, fresh, death, escapes, limit });
  const has = (rule: StatsRule) => out.some((x) => x.rule === rule);

  const maxFresh = Math.min(SURVIVORS, stages);
  if (fresh > maxFresh) add('freshOverStages', maxFresh);
  if (withDeath) {
    if (death > fresh) add('deathOverFresh', fresh);
    if (fresh + death > stages && !has('freshOverStages')) add('hooksOverStages', fresh + death);
    // Together with deathOverFresh this covers stagesOverFresh: fresh + 2 × death <= 3 × fresh.
    if (config.hookStatsCheck && stages > fresh + 2 * death) add('stagesOverHooks', fresh + 2 * death);
  } else if (config.hookStatsCheck) {
    const minFresh = Math.ceil(stages / STAGES_PER_SURVIVOR);
    if (fresh < minFresh) add('stagesOverFresh', minFresh);
  }
  if (withEscapes) {
    if (stages + escapes > MAX_STAGES) add('escapesOverStages', MAX_STAGES - stages);
    // Stages beyond the fresh and death hooks are 3rd stages; that count means nothing if the hooks don't add up.
    const deaths = stages - fresh - death;
    if (withDeath && config.hookStatsCheck && deaths >= 0 && escapes > SURVIVORS - deaths && !has('stagesOverHooks') && !has('escapesOverStages'))
      add('escapesOverDeaths', SURVIVORS - deaths);
    if (gens < GENS_TO_POWER && escapes > 1) add('escapesUnpowered', 1);
  }
  if (finished && config.unpoweredFullHooksCheck && !isHalfEmpty(half) && gens < GENS_TO_POWER && stages !== MAX_STAGES) add('stagesUnpowered', MAX_STAGES);
  return out;
}

/** Every broken rule in a set that is being closed (winner declared, halves locked, or checked by staff). */
export function gameStatsIssues(config: StatsCheckConfig, g: Pick<Game, 'halves'>): { half: 0 | 1; issue: StatsIssue }[] {
  return ([0, 1] as const).flatMap((half) => halfStatsIssues(config, g.halves[half], true).map((issue) => ({ half, issue })));
}
