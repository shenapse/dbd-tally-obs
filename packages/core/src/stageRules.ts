import { metricsFor } from './metrics';
import type { EventConfig, Group, Matchup, MetricDef, StageRules, TournamentState } from './types';

// Per-stage overrides of the event's 1v4 scoring settings. Each setting is inherited from the event
// unless the stage sets it, so a later change of the event setting still reaches the other stages.
// Whatever depends on one matchup must read its config through `configForMatchup`.

type RulesState = Pick<TournamentState, 'config' | 'stages'>;

/** Only what a stage really overrides, or undefined if that is nothing. */
export function normalizeStageRules(rules: StageRules | null | undefined): StageRules | undefined {
  if (!rules) return undefined;
  const { optionalMetrics: om, hookStatsCheck, unpoweredFullHooksCheck, winnerRule } = rules;
  const optionalMetrics = {
    ...(om?.deathHooks !== undefined && { deathHooks: om.deathHooks }),
    ...(om?.escapes !== undefined && { escapes: om.escapes }),
  };
  const out: StageRules = {
    ...(Object.keys(optionalMetrics).length > 0 && { optionalMetrics }),
    ...(hookStatsCheck !== undefined && { hookStatsCheck }),
    ...(unpoweredFullHooksCheck !== undefined && { unpoweredFullHooksCheck }),
    ...(winnerRule !== undefined && { winnerRule: winnerRule && { order: [...winnerRule.order] } }),
  };
  return Object.keys(out).length > 0 ? out : undefined;
}

/** The event config with the overrides of a stage applied. */
export function applyStageRules(config: EventConfig, rules: StageRules | null | undefined): EventConfig {
  const r = normalizeStageRules(rules);
  return r ? { ...config, ...r, optionalMetrics: { ...config.optionalMetrics, ...r.optionalMetrics } } : config;
}

/** The config in effect in a stage. The event's own config for an unknown stage. */
export const configForStage = (state: RulesState, stageId: string | null | undefined): EventConfig =>
  applyStageRules(state.config, stageId ? state.stages[stageId]?.rules : undefined);

/** The config in effect for a matchup: that of its stage. */
export const configForMatchup = (state: RulesState, m: Pick<Matchup, 'stageId'> | null | undefined): EventConfig => configForStage(state, m?.stageId);

/** Every metric that is on in at least one of the configs of an event, in the usual order. */
function metricsUnion(configs: readonly EventConfig[], config: EventConfig): MetricDef[] {
  return metricsFor({
    ...config,
    optionalMetrics: {
      deathHooks: configs.some((c) => c.optionalMetrics.deathHooks),
      escapes: configs.some((c) => c.optionalMetrics.escapes),
    },
  });
}

/** Every metric that is on for the event or in at least one of its stages. */
export const allMetrics = (state: RulesState): MetricDef[] =>
  metricsUnion([state.config, ...Object.keys(state.stages).map((id) => configForStage(state, id))], state.config);

/**
 * The metrics of a group table: those of the group's stage. Should its matchups be in other stages too
 * (possible after an undo), also the ones of those stages.
 */
export function groupMetrics(state: RulesState & Pick<TournamentState, 'groups' | 'matchups'>, groupId: string): MetricDef[] {
  const g: Group | undefined = state.groups[groupId];
  const stageIds = new Set(Object.values(state.matchups).flatMap((m) => (m.groupId === groupId ? [m.stageId] : [])));
  if (g) stageIds.add(g.stageId);
  return metricsUnion([...stageIds].map((id) => configForStage(state, id)), state.config);
}
