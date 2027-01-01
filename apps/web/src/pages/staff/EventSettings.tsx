import { useContext, useEffect, useState, type FormEvent } from 'react';
import { BUILTIN_METRICS, isPenaltyAmount, metricsFor, PENALTY_MAX, sortedStages, text, type EventConfig, type MetricDef, type Mode, type OptionalMetricId } from '@dto/core';
import { useI18n } from '../../i18n';
import { cleanI18n } from '../../lib/format';
import { OpenStagesContext } from '../../lib/openTab';
import { overriddenFields, type RuleField } from '../../lib/stageRules';
import { useStream } from '../../lib/streamContext';
import { useToast } from '../../lib/toast';
import { Field, I18nTextField } from '../../components/common';
import { PrivateFooterEditor } from '../../components/Texts';
import { DeletePanel, ExportPanel, RehearsalPanel } from './EventTools';
import { WinnerRuleEditor } from './WinnerRuleEditor';

/** Killers, maps and the picker rule have their own tab (Pools). */
type Draft = Omit<EventConfig, 'sandbox' | 'killers' | 'maps' | 'pickerPlaysKillerFirst'>;

function toDraft(c: EventConfig): Draft {
  return structuredClone({
    name: c.name,
    mode: c.mode,
    customMetrics: c.customMetrics,
    optionalMetrics: c.optionalMetrics,
    defaultBestOf: c.defaultBestOf,
    hookPenalty: c.hookPenalty,
    hookStatsCheck: c.hookStatsCheck,
    unpoweredFullHooksCheck: c.unpoweredFullHooksCheck,
    winnerRule: c.winnerRule,
    theme: c.theme,
  });
}

export function EventSettings() {
  const { t, lang } = useI18n();
  const s = useStream();
  const toast = useToast();
  const [draft, setDraft] = useState<Draft>(() => toDraft(s.state.config));
  const [dirty, setDirty] = useState(false);

  // Follow remote changes until the user starts editing.
  useEffect(() => {
    if (!dirty) setDraft(toDraft(s.state.config));
  }, [s.version, dirty, s.state.config]);

  const update = (patch: Partial<Draft>) => {
    setDirty(true);
    setDraft((d) => ({ ...d, ...patch }));
  };
  const updateMetric = (i: number, patch: Partial<MetricDef>) =>
    update({ customMetrics: draft.customMetrics.map((m, j) => (j === i ? { ...m, ...patch } : m)) });

  const metrics = metricsFor(draft);
  /** What the editor shows: metrics that are gone or off don't stay in the rule, and an empty order is no rule. Kept as is in 1v1, where it is hidden. */
  const savedRule = () => {
    if (!draft.winnerRule || draft.mode !== '1v4') return draft.winnerRule;
    const order = draft.winnerRule.order.filter((id) => metrics.some((m) => m.id === id && m.kind === 'count'));
    return order.length ? { order } : null;
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    const theme = { primary: draft.theme.primary, accent: draft.theme.accent, ...(draft.theme.logoUrl?.trim() ? { logoUrl: draft.theme.logoUrl.trim() } : {}) };
    // The unit field is hidden while penalties are off, so a half-typed unit can't be corrected there: keep the saved one.
    const unitOk = draft.hookPenalty.unit > 0 && isPenaltyAmount(draft.hookPenalty.unit);
    const hookPenalty = unitOk ? draft.hookPenalty : { ...draft.hookPenalty, unit: s.state.config.hookPenalty.unit };
    const ok = await s.append([
      {
        type: 'config.set',
        payload: {
          name: cleanI18n(draft.name),
          mode: draft.mode,
          defaultBestOf: draft.defaultBestOf,
          hookPenalty,
          hookStatsCheck: draft.hookStatsCheck,
          unpoweredFullHooksCheck: draft.unpoweredFullHooksCheck,
          winnerRule: savedRule(),
          optionalMetrics: draft.optionalMetrics,
          theme,
          customMetrics: draft.customMetrics.map((m) => ({ ...m, label: cleanI18n(m.label), builtin: undefined })),
        },
      },
    ]);
    if (ok) {
      setDirty(false);
      toast.push('success', t('settings.saved'));
    }
  };

  const penaltiesEntered = () => Object.values(s.state.matchups).some((m) => m.games.some((g) => g.halves.some((h) => h.penalties)));
  const updatePenalty = (patch: Partial<Draft['hookPenalty']>) => update({ hookPenalty: { ...draft.hookPenalty, ...patch } });

  const isTime = (m: MetricDef) => m.kind === 'time';
  const scale = (m: MetricDef) => (isTime(m) ? 1000 : 1);
  const optional = BUILTIN_METRICS[draft.mode].filter((m) => m.optional);

  return (
    <div className="stack">
      <form className="stack" onSubmit={save}>
        <section className="card stack">
          <I18nTextField label={t('settings.name')} value={draft.name} onChange={(name) => update({ name })} />
          <div className="row wrap">
            <Field label={t('settings.mode')}>
              <select value={draft.mode} onChange={(e) => update({ mode: e.target.value as Mode })}>
                <option value="1v4">1v4</option>
                <option value="1v1">1v1</option>
              </select>
            </Field>
            <Field label={t('settings.defaultBestOf')}>
              <input type="number" min={1} max={9} value={draft.defaultBestOf} onChange={(e) => update({ defaultBestOf: Number(e.target.value) })} />
            </Field>
          </div>
          {draft.mode !== s.state.config.mode && <p className="notice warn">{t('settings.modeWarn')}</p>}
        </section>

        {draft.mode === '1v4' && (
          <section className="card stack">
            <h3>{t('settings.hookCheck')}</h3>
            <label className="check">
              <input type="checkbox" checked={draft.hookStatsCheck} onChange={(e) => update({ hookStatsCheck: e.target.checked })} />
              {t('settings.hookCheckOn')}
            </label>
            <p className="hint">{t('settings.hookCheckHint')}</p>
            <label className="check">
              <input type="checkbox" checked={draft.unpoweredFullHooksCheck} onChange={(e) => update({ unpoweredFullHooksCheck: e.target.checked })} />
              {t('settings.unpoweredCheckOn')}
            </label>
            <p className="hint">{t('settings.unpoweredCheckHint')}</p>
            <StageOverrides fields={['hookStatsCheck', 'unpoweredFullHooksCheck']} dirty={dirty} />
          </section>
        )}

        {draft.mode === '1v4' && (
          <section className="card stack">
            <h3>{t('settings.winnerRule')}</h3>
            <WinnerRuleEditor rule={draft.winnerRule} metrics={metrics} onChange={(winnerRule) => update({ winnerRule })} />
            <StageOverrides fields={['winnerRule']} dirty={dirty} />
          </section>
        )}

        {draft.mode === '1v4' && (
          <section className="card stack">
            <h3>{t('settings.penalty')}</h3>
            <label className="check">
              <input type="checkbox" checked={draft.hookPenalty.enabled} onChange={(e) => updatePenalty({ enabled: e.target.checked })} />
              {t('settings.penaltyOn')}
            </label>
            {draft.hookPenalty.enabled && (
              <div className="row wrap">
                <Field label={t('settings.penaltyUnit')}>
                  <input
                    type="number"
                    required
                    min={0.01}
                    max={PENALTY_MAX}
                    step={0.01}
                    value={draft.hookPenalty.unit || ''}
                    onChange={(e) => updatePenalty({ unit: Number(e.target.value) })}
                  />
                </Field>
              </div>
            )}
            <p className="hint">{t('settings.penaltyHint')}</p>
            {!draft.hookPenalty.enabled && penaltiesEntered() && <p className="notice warn">{t('settings.penaltyOffWarn')}</p>}
          </section>
        )}

        <section className="card stack">
          <h3>{t('settings.theme')}</h3>
          <div className="row wrap">
            <Field label={t('settings.themePrimary')}>
              <input type="color" value={draft.theme.primary} onChange={(e) => update({ theme: { ...draft.theme, primary: e.target.value } })} />
            </Field>
            <Field label={t('settings.themeAccent')}>
              <input type="color" value={draft.theme.accent} onChange={(e) => update({ theme: { ...draft.theme, accent: e.target.value } })} />
            </Field>
            <Field label={t('settings.logoUrl')} className="grow">
              <input type="url" value={draft.theme.logoUrl ?? ''} onChange={(e) => update({ theme: { ...draft.theme, logoUrl: e.target.value } })} />
            </Field>
          </div>
        </section>

        <section className="card stack">
          <h3>{t('settings.builtinMetrics')}</h3>
          <ul className="chips">
            {BUILTIN_METRICS[draft.mode].filter((m) => !m.optional).map((m) => (
              <li key={m.id} className="chip">
                {text(m.label, lang)} <span className="muted">({t(`side.${m.side}`)}, {m.min}–{isTime(m) ? `${m.max / 1000}s` : m.max})</span>
              </li>
            ))}
          </ul>
          {optional.length > 0 && (
            <>
              <div className="checks">
                {optional.map((m) => (
                  <label key={m.id} className="check">
                    <input
                      type="checkbox"
                      checked={draft.optionalMetrics[m.id as OptionalMetricId]}
                      onChange={(e) => update({ optionalMetrics: { ...draft.optionalMetrics, [m.id]: e.target.checked } })}
                    />
                    <span>
                      {text(m.label, lang)} <span className="muted">({t(`side.${m.side}`)}, {m.min}–{m.max})</span>
                    </span>
                  </label>
                ))}
              </div>
              <p className="hint">{t('settings.optionalMetricsHint')}</p>
              <StageOverrides fields={['deathHooks', 'escapes']} dirty={dirty} />
            </>
          )}
          <h3>{t('settings.customMetrics')}</h3>
          {draft.customMetrics.map((m, i) => (
            <div key={i} className="metric-row">
              <div className="row wrap">
                <Field label={t('common.id')}>
                  <input value={m.id} pattern="[A-Za-z0-9_-]{1,64}" required onChange={(e) => updateMetric(i, { id: e.target.value })} className="mono" />
                </Field>
                <Field label={t('settings.metricKind')}>
                  <select value={m.kind} onChange={(e) => updateMetric(i, { kind: e.target.value as MetricDef['kind'] })}>
                    <option value="count">{t('metric.kind.count')}</option>
                    <option value="time">{t('metric.kind.time')}</option>
                  </select>
                </Field>
                <Field label={t('settings.metricSide')}>
                  <select value={m.side} onChange={(e) => updateMetric(i, { side: e.target.value as MetricDef['side'] })}>
                    <option value="killer">{t('side.killer')}</option>
                    <option value="survivor">{t('side.survivor')}</option>
                  </select>
                </Field>
                <Field label={`${t('settings.min')} ${isTime(m) ? t('settings.seconds') : ''}`}>
                  <input type="number" min={0} step={isTime(m) ? 0.01 : 1} value={m.min / scale(m)} onChange={(e) => updateMetric(i, { min: Math.round(Number(e.target.value) * scale(m)) })} />
                </Field>
                <Field label={`${t('settings.max')} ${isTime(m) ? t('settings.seconds') : ''}`}>
                  <input type="number" min={0} step={isTime(m) ? 0.01 : 1} value={m.max / scale(m)} onChange={(e) => updateMetric(i, { max: Math.round(Number(e.target.value) * scale(m)) })} />
                </Field>
                <button type="button" className="btn-danger btn-sm self-end" onClick={() => update({ customMetrics: draft.customMetrics.filter((_, j) => j !== i) })}>
                  {t('common.remove')}
                </button>
              </div>
              <I18nTextField label={t('common.label')} value={m.label} onChange={(label) => updateMetric(i, { label })} />
            </div>
          ))}
          <div>
            <button
              type="button"
              onClick={() =>
                update({
                  customMetrics: [
                    ...draft.customMetrics,
                    { id: `m${draft.customMetrics.length + 1}`, label: { primary: '' }, kind: 'count', side: 'killer', min: 0, max: 99 },
                  ],
                })
              }
            >
              {t('settings.addMetric')}
            </button>
          </div>
        </section>

        <div className="sticky-actions">
          <button className="btn-primary" disabled={!dirty}>
            {t('common.save')}
          </button>
          {dirty && (
            <button type="button" className="btn-ghost" onClick={() => setDirty(false)}>
              {t('common.cancel')}
            </button>
          )}
        </div>
      </form>
      <PrivateFooterEditor />
      <ExportPanel />
      <RehearsalPanel />
      <DeletePanel />
    </div>
  );
}

/** Says that stages can override the settings above, and which ones do. */
function StageOverrides({ fields, dirty }: { fields: RuleField[]; dirty: boolean }) {
  const { t, lang } = useI18n();
  const { state } = useStream();
  const openStages = useContext(OpenStagesContext);
  const stages = sortedStages(state).filter((st) => overriddenFields(st.rules).some((f) => fields.includes(f)));
  return (
    <p className="hint">
      {t('settings.stageOverridable')}
      {stages.length > 0 && <strong> {t('settings.stageOverrides', { stages: stages.map((st) => text(st.label, lang)).join(t('stages.rules.listSep')) })}</strong>}{' '}
      {openStages && (
        <button
          type="button"
          className="btn-sm btn-ghost"
          onClick={() => {
            if (!dirty || confirm(t('settings.leaveUnsaved'))) openStages();
          }}
        >
          {t('settings.openStages')}
        </button>
      )}
    </p>
  );
}
