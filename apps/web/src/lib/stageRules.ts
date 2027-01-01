import { applyStageRules, BUILTIN_METRICS, metricsFor, normalizeStageRules, text, type EventConfig, type Lang, type OptionalMetricId, type StageRules } from '@dto/core';
import { translate } from '../i18n';

/** Settings a stage can override, one per line of the stage rules editor. */
export type RuleField = OptionalMetricId | 'hookStatsCheck' | 'unpoweredFullHooksCheck' | 'winnerRule';
export type SwitchField = Exclude<RuleField, 'winnerRule'>;
export const SWITCH_FIELDS: readonly SwitchField[] = ['deathHooks', 'escapes', 'hookStatsCheck', 'unpoweredFullHooksCheck'];
export const RULE_FIELDS: readonly RuleField[] = [...SWITCH_FIELDS, 'winnerRule'];

const isMetric = (f: RuleField): f is OptionalMetricId => f === 'deathHooks' || f === 'escapes';

/** The stage's own value of a switch; undefined = inherited. */
export const switchOf = (rules: StageRules | undefined, f: SwitchField): boolean | undefined => (isMetric(f) ? rules?.optionalMetrics?.[f] : rules?.[f]);

export const withSwitch = (rules: StageRules, f: SwitchField, v: boolean | undefined): StageRules =>
  isMetric(f) ? { ...rules, optionalMetrics: { ...rules.optionalMetrics, [f]: v } } : { ...rules, [f]: v };

/** The settings a stage overrides. */
export function overriddenFields(rules: StageRules | undefined): RuleField[] {
  const r = normalizeStageRules(rules);
  return RULE_FIELDS.filter((f) => (f === 'winnerRule' ? r?.winnerRule !== undefined : switchOf(r, f) !== undefined));
}

/** Name of a metric of the event, also while it is turned off. */
function metricName(config: EventConfig, id: string, lang: Lang): string {
  const def = [...BUILTIN_METRICS['1v4'], ...config.customMetrics].find((m) => m.id === id);
  return def ? text(def.label, lang) || id : id;
}

/** Names of the metrics the winner rule compares under `config`, and of those it skips because they are off or gone. */
export function ruleOrder(config: EventConfig, lang: Lang): { compared: string[]; skipped: string[] } {
  const counts = new Set(metricsFor(config).filter((m) => m.kind === 'count').map((m) => m.id));
  const order = config.winnerRule?.order ?? [];
  const names = (on: boolean) => order.filter((id) => counts.has(id) === on).map((id) => metricName(config, id, lang));
  return { compared: names(true), skipped: names(false) };
}

export const fieldLabel = (f: RuleField, lang: Lang): string => translate(lang, `stages.rules.${f}`);

/** "ON" / "OFF", or the order the winner rule compares. */
export function fieldValue(config: EventConfig, f: RuleField, lang: Lang): string {
  if (f === 'winnerRule') return ruleOrder(config, lang).compared.join(' → ') || translate(lang, 'stages.rules.none');
  return translate(lang, (isMetric(f) ? config.optionalMetrics[f] : config[f]) ? 'stages.rules.on' : 'stages.rules.off');
}

/** What a stage overrides, one short text per setting: "Escapes ON", "Winner rule: None". Empty = event defaults. */
export function ruleChips(config: EventConfig, rules: StageRules | undefined, lang: Lang): string[] {
  const effective = applyStageRules(config, rules);
  return overriddenFields(rules).map((f) =>
    translate(lang, f === 'winnerRule' ? 'stages.rules.chipRule' : 'stages.rules.chipSwitch', { label: fieldLabel(f, lang), value: fieldValue(effective, f, lang) }),
  );
}
