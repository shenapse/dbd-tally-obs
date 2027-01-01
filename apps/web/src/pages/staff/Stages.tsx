import { useState, type FormEvent } from 'react';
import { newId, sortedStages, text, type Stage, type StageKind } from '@dto/core';
import { useI18n } from '../../i18n';
import { cleanI18n } from '../../lib/format';
import { useRole, useStream } from '../../lib/streamContext';
import { ruleChips } from '../../lib/stageRules';
import { Empty, Field, I18nTextField } from '../../components/common';
import { StageRulesForm, StageRulesView } from './StageRulesForm';

export const STAGE_KINDS: StageKind[] = ['groups', 'single_elim', 'double_elim', 'custom'];

export function Stages() {
  const { t, lang } = useI18n();
  const s = useStream();
  const isOrganizer = useRole() === 'organizer';
  const [editing, setEditing] = useState<Stage | null>(null);
  const [rulesId, setRulesId] = useState<string | null>(null);
  /** The settings stages can override exist in 1v4 only. */
  const withRules = s.state.config.mode === '1v4';
  const rulesStage = withRules && isOrganizer && rulesId ? s.state.stages[rulesId] : undefined;
  // One editor at a time: both open in the same place.
  const edit = (st: Stage) => {
    setRulesId(null);
    setEditing(st);
  };
  const editRules = (st: Stage) => {
    setEditing(null);
    setRulesId(st.id);
  };
  const stages = sortedStages(s.state);

  const blank = (): Stage => ({
    id: newId('s'),
    kind: 'groups',
    label: { primary: '' },
    order: (stages[stages.length - 1]?.order ?? -1) + 1,
    bestOf: s.state.config.defaultBestOf,
  });

  const remove = async (st: Stage) => {
    if (!confirm(`${t('common.confirmDelete', { name: text(st.label, lang) })}\n${t('stages.removeWarn')}`)) return;
    await s.append([{ type: 'stage.remove', payload: { id: st.id } }]);
  };

  return (
    <section className="card">
      <div className="row between">
        <h2>{t('stages.title')}</h2>
        <button className="btn-primary" onClick={() => edit(blank())}>
          {t('stages.add')}
        </button>
      </div>
      {editing && <StageForm key={editing.id} initial={editing} onDone={() => setEditing(null)} />}
      {rulesStage && <StageRulesForm key={rulesStage.id} stage={rulesStage} onDone={() => setRulesId(null)} />}
      {stages.length === 0 ? (
        <Empty>{t('stages.empty')}</Empty>
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th>{t('common.order')}</th>
              <th>{t('common.label')}</th>
              <th>{t('stages.kind')}</th>
              <th>{t('common.bestOf')}</th>
              <th>{t('tab.matchups')}</th>
              {withRules && <th>{t('stages.rules')}</th>}
              <th>{t('common.actions')}</th>
            </tr>
          </thead>
          <tbody>
            {stages.map((st) => (
              <tr key={st.id}>
                <td>{st.order}</td>
                <td>{text(st.label, lang)}</td>
                <td>{t(`stages.kind.${st.kind}`)}</td>
                <td>BO{st.bestOf}</td>
                <td>{Object.values(s.state.matchups).filter((m) => m.stageId === st.id).length}</td>
                {withRules && (
                  <td>
                    <RuleChips stage={st} />
                    {!isOrganizer && <StageRulesView stage={st} />}
                  </td>
                )}
                <td>
                  <div className="row">
                    <button className="btn-sm" onClick={() => edit(structuredClone(st))}>
                      {t('common.edit')}
                    </button>
                    {withRules && isOrganizer && (
                      <button className="btn-sm" onClick={() => editRules(st)}>
                        {t('stages.rules.edit')}
                      </button>
                    )}
                    <button className="btn-sm btn-danger" onClick={() => remove(st)}>
                      {t('common.delete')}
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

/** What a stage changes from the event settings. */
function RuleChips({ stage }: { stage: Stage }) {
  const { t, lang } = useI18n();
  const chips = ruleChips(useStream().state.config, stage.rules, lang);
  if (!chips.length) return <span className="muted">{t('stages.rules.defaults')}</span>;
  return (
    <ul className="chips">
      {chips.map((c) => (
        <li key={c} className="chip">
          {c}
        </li>
      ))}
    </ul>
  );
}

function StageForm({ initial, onDone }: { initial: Stage; onDone: () => void }) {
  const { t } = useI18n();
  const s = useStream();
  const [st, setSt] = useState(initial);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    // The rules are saved on their own (organizer only).
    const { rules: _, ...rest } = st;
    if (await s.append([{ type: 'stage.upsert', payload: { ...rest, label: cleanI18n(st.label) } }])) onDone();
  };
  return (
    <form className="editor stack" onSubmit={save}>
      <I18nTextField label={t('common.label')} value={st.label} onChange={(label) => setSt({ ...st, label })} />
      <div className="row wrap">
        <Field label={t('stages.kind')}>
          <select value={st.kind} onChange={(e) => setSt({ ...st, kind: e.target.value as StageKind })}>
            {STAGE_KINDS.map((k) => (
              <option key={k} value={k}>
                {t(`stages.kind.${k}`)}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('common.order')}>
          <input type="number" value={st.order} onChange={(e) => setSt({ ...st, order: Math.trunc(Number(e.target.value)) })} />
        </Field>
        <Field label={t('common.bestOf')}>
          <input type="number" min={1} max={9} value={st.bestOf} onChange={(e) => setSt({ ...st, bestOf: Number(e.target.value) })} />
        </Field>
      </div>
      <div className="row">
        <button className="btn-primary">{t('common.save')}</button>
        <button type="button" className="btn-ghost" onClick={onDone}>
          {t('common.cancel')}
        </button>
      </div>
    </form>
  );
}
