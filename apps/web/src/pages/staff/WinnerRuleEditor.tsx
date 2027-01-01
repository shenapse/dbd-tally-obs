import { useState } from 'react';
import { text, WINNER_RULE_PRESETS, winnerRulePreset, type MetricDef, type WinnerRule, type WinnerRulePreset } from '@dto/core';
import { useI18n } from '../../i18n';
import { Field } from '../../components/common';

/** Winner rule of the event or a stage: a preset, or the count metrics in the order they are compared. */
export function WinnerRuleEditor({
  rule,
  metrics,
  allowNone = true,
  onChange,
}: {
  rule: WinnerRule | null;
  metrics: MetricDef[];
  /** Offer "None" here. Off in the stage rules, which have their own choice for it. */
  allowNone?: boolean;
  onChange: (rule: WinnerRule | null) => void;
}) {
  const { t, lang } = useI18n();
  // Staff who pick "Custom order" stay there, also while their order equals a preset.
  const [custom, setCustom] = useState(false);
  const preset: WinnerRulePreset = rule && custom ? 'custom' : winnerRulePreset(rule);
  const counts = metrics.filter((m) => m.kind === 'count');
  const used = (rule?.order ?? []).flatMap((id) => counts.find((m) => m.id === id) ?? []);
  const unused = counts.filter((m) => !used.includes(m));

  const choose = (p: WinnerRulePreset) => {
    setCustom(p === 'custom');
    if (p === 'custom') onChange(rule ?? structuredClone(WINNER_RULE_PRESETS.gens_hooks_fresh));
    else onChange(structuredClone(WINNER_RULE_PRESETS[p]));
  };
  const setOrder = (order: MetricDef[]) => onChange({ order: order.map((m) => m.id) });
  const move = (i: number, d: -1 | 1) => {
    const next = [...used];
    [next[i], next[i + d]] = [next[i + d]!, next[i]!];
    setOrder(next);
  };
  const name = (m: MetricDef) => text(m.label, lang) || m.id;

  return (
    <>
      <div className="row wrap">
        <Field label={t('settings.winnerRulePreset')}>
          <select value={preset} onChange={(e) => choose(e.target.value as WinnerRulePreset)}>
            {allowNone && <option value="none">{t('settings.winnerRule.none')}</option>}
            <option value="gens_hooks_fresh">{t('settings.winnerRule.gens_hooks_fresh')}</option>
            <option value="custom">{t('settings.winnerRule.custom')}</option>
          </select>
        </Field>
      </div>
      {preset === 'custom' && (
        <>
          <ol className="rule-order" aria-label={t('settings.winnerRuleOrder')}>
            {used.map((m, i) => (
              <li key={m.id}>
                <label className="check">
                  <input type="checkbox" checked onChange={() => setOrder(used.filter((x) => x !== m))} />
                  <span className="mono muted">{i + 1}.</span> {name(m)}
                </label>
                <button type="button" className="btn-sm btn-ghost" disabled={i === 0} aria-label={t('a11y.moveUp', { name: name(m) })} onClick={() => move(i, -1)}>
                  ↑
                </button>
                <button type="button" className="btn-sm btn-ghost" disabled={i === used.length - 1} aria-label={t('a11y.moveDown', { name: name(m) })} onClick={() => move(i, 1)}>
                  ↓
                </button>
              </li>
            ))}
            {unused.map((m) => (
              <li key={m.id}>
                <label className="check muted">
                  <input type="checkbox" checked={false} onChange={() => setOrder([...used, m])} />
                  {name(m)}
                </label>
              </li>
            ))}
          </ol>
          {used.length === 0 && <p className="notice warn">{t('settings.winnerRuleEmpty')}</p>}
        </>
      )}
      <p className="hint">{t('settings.winnerRuleHint')}</p>
    </>
  );
}
