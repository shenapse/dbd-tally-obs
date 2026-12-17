import { useState, type FormEvent } from 'react';
import { newId, sortedStages, text, type Stage, type StageKind } from '@dto/core';
import { useI18n } from '../../i18n';
import { cleanI18n } from '../../lib/format';
import { useStream } from '../../lib/streamContext';
import { Empty, Field, I18nTextField } from '../../components/common';

export const STAGE_KINDS: StageKind[] = ['groups', 'single_elim', 'double_elim', 'custom'];

export function Stages() {
  const { t, lang } = useI18n();
  const s = useStream();
  const [editing, setEditing] = useState<Stage | null>(null);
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
        <button className="btn-primary" onClick={() => setEditing(blank())}>
          {t('stages.add')}
        </button>
      </div>
      {editing && <StageForm key={editing.id} initial={editing} onDone={() => setEditing(null)} />}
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
                <td>
                  <div className="row">
                    <button className="btn-sm" onClick={() => setEditing(structuredClone(st))}>
                      {t('common.edit')}
                    </button>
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

function StageForm({ initial, onDone }: { initial: Stage; onDone: () => void }) {
  const { t } = useI18n();
  const s = useStream();
  const [st, setSt] = useState(initial);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (await s.append([{ type: 'stage.upsert', payload: { ...st, label: cleanI18n(st.label) } }])) onDone();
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
