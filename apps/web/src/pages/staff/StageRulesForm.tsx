import { useState, type FormEvent } from 'react';
import { applyStageRules, hasMatchData, metricsFor, normalizeStageRules, text, WINNER_RULE_PRESETS, type Stage, type StageRules } from '@dto/core';
import { useI18n } from '../../i18n';
import { Field } from '../../components/common';
import { fieldLabel, fieldValue, overriddenFields, RULE_FIELDS, ruleOrder, SWITCH_FIELDS, switchOf, withSwitch } from '../../lib/stageRules';
import { useStream } from '../../lib/streamContext';
import { useToast } from '../../lib/toast';
import { WinnerRuleEditor } from './WinnerRuleEditor';

/** What gets saved: an order without metrics is no rule. */
const clean = (r: StageRules): StageRules | null =>
  normalizeStageRules({ ...r, winnerRule: r.winnerRule && !r.winnerRule.order.length ? null : r.winnerRule }) ?? null;

/** Organizer's editor for the settings one stage overrides. Nothing is applied before Save. */
export function StageRulesForm({ stage, onDone }: { stage: Stage; onDone: () => void }) {
  const { t, lang } = useI18n();
  const s = useStream();
  const toast = useToast();
  const [draft, setDraft] = useState<StageRules>(() => structuredClone(stage.rules ?? {}));
  const { config } = s.state;
  const effective = applyStageRules(config, draft);
  const { compared, skipped } = ruleOrder(effective, lang);
  const name = text(stage.label, lang);
  const rules = clean(draft);
  const dirty = JSON.stringify(rules) !== JSON.stringify(clean(stage.rules ?? {}));
  const inherit = (value: string) => t('stages.rules.inherit', { value });
  const ruleMode = draft.winnerRule === undefined ? 'inherit' : draft.winnerRule === null ? 'none' : 'custom';

  const chooseRule = (mode: string) => {
    if (mode === 'inherit') setDraft({ ...draft, winnerRule: undefined });
    else if (mode === 'none') setDraft({ ...draft, winnerRule: null });
    else setDraft({ ...draft, winnerRule: structuredClone(config.winnerRule?.order.length ? config.winnerRule : WINNER_RULE_PRESETS.gens_hooks_fresh) });
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    const recorded = Object.values(s.state.matchups).filter((m) => m.stageId === stage.id && hasMatchData(m)).length;
    if (recorded && !confirm(t('stages.rules.confirmRecorded', { name, n: recorded }))) return;
    if (!(await s.append([{ type: 'stage.setRules', payload: { stageId: stage.id, rules } }]))) return;
    toast.push('success', t('stages.rules.saved', { name }));
    onDone();
  };

  return (
    <form className="editor stack" onSubmit={save}>
      <div className="row between wrap">
        <h3>{t('stages.rules.editTitle', { name })}</h3>
        <button type="button" className="btn-sm" disabled={!overriddenFields(draft).length} onClick={() => setDraft({})}>
          {t('stages.rules.resetAll')}
        </button>
      </div>
      <p className="hint">{t('stages.rules.hint')}</p>
      <div className="row wrap">
        {SWITCH_FIELDS.map((f) => {
          const own = switchOf(draft, f);
          return (
            <Field key={f} label={fieldLabel(f, lang)}>
              <select
                value={own === undefined ? 'inherit' : own ? 'on' : 'off'}
                onChange={(e) => setDraft(withSwitch(draft, f, e.target.value === 'inherit' ? undefined : e.target.value === 'on'))}
              >
                <option value="inherit">{inherit(fieldValue(config, f, lang))}</option>
                <option value="on">{t('stages.rules.on')}</option>
                <option value="off">{t('stages.rules.off')}</option>
              </select>
            </Field>
          );
        })}
      </div>
      <div className="row wrap">
        <Field label={fieldLabel('winnerRule', lang)}>
          <select value={ruleMode} onChange={(e) => chooseRule(e.target.value)}>
            <option value="inherit">{inherit(fieldValue(config, 'winnerRule', lang))}</option>
            <option value="none">{t('stages.rules.ruleNone')}</option>
            <option value="custom">{t('stages.rules.ruleCustom')}</option>
          </select>
        </Field>
      </div>
      {draft.winnerRule && (
        <WinnerRuleEditor rule={draft.winnerRule} metrics={metricsFor(effective)} allowNone={false} onChange={(winnerRule) => setDraft({ ...draft, winnerRule })} />
      )}
      <p role="status">
        {t('stages.rules.effectiveOrder')} <strong>{compared.join(' → ') || t('stages.rules.none')}</strong>
      </p>
      {skipped.length > 0 && <p className="notice warn">{t('stages.rules.skipped', { metrics: skipped.join(t('stages.rules.listSep')) })}</p>}
      <div className="row">
        <button className="btn-primary" disabled={!dirty}>
          {t('common.save')}
        </button>
        <button type="button" className="btn-ghost" onClick={onDone}>
          {t('common.cancel')}
        </button>
      </div>
    </form>
  );
}

/** Read-only list of every setting in effect in a stage, for staff who can't change them. */
export function StageRulesView({ stage }: { stage: Stage }) {
  const { t, lang } = useI18n();
  const s = useStream();
  const effective = applyStageRules(s.state.config, stage.rules);
  const own = overriddenFields(stage.rules);
  return (
    <details className="small">
      <summary>{t('stages.rules.details')}</summary>
      <ul className="plain-list stage-rules">
        {RULE_FIELDS.map((f) => (
          <li key={f}>
            {fieldLabel(f, lang)}: <strong>{fieldValue(effective, f, lang)}</strong>{' '}
            <span className="muted">({t(own.includes(f) ? 'stages.rules.fromStage' : 'stages.rules.fromEvent')})</span>
          </li>
        ))}
      </ul>
    </details>
  );
}
