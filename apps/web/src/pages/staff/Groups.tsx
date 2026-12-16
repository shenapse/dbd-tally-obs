import { useState } from 'react';
import { BATCH_MAX, groupsOfStage, newId, roundRobin, text, type EventInput, type Group } from '@dto/core';
import { useI18n } from '../../i18n';
import { chunk, cleanI18n } from '../../lib/format';
import { useStream } from '../../lib/streamContext';
import { useToast } from '../../lib/toast';
import { useDraft } from '../../lib/useDraft';
import { Empty, Field, I18nTextField, Swatch } from '../../components/common';
import { StagePicker, stagesOf } from '../../components/StagePicker';

export function Groups() {
  const { t } = useI18n();
  const s = useStream();
  const [stageId, setStageId] = useState('');
  const stage = s.state.stages[stageId];
  const groups = stage ? groupsOfStage(s.state, stage.id) : [];

  if (!stagesOf(s.state, ['groups']).length) return <Empty>{t('groups.noStages')}</Empty>;

  const add = async () => {
    if (!stage) return;
    const n = groups.length;
    const letter = String.fromCharCode(65 + (n % 26));
    await s.append([
      {
        type: 'group.upsert',
        payload: { id: newId('g'), stageId: stage.id, label: { primary: `Group ${letter}`, en: `Group ${letter}`, ja: `グループ${letter}` }, order: n, teamIds: [] },
      },
    ]);
  };

  return (
    <div className="stack">
      <div className="row between card">
        <StagePicker state={s.state} kinds={['groups']} value={stageId} onChange={setStageId} />
        <button className="btn-primary" onClick={add} disabled={!stage}>
          {t('groups.add')}
        </button>
      </div>
      {groups.length === 0 ? (
        <Empty>{t('groups.empty')}</Empty>
      ) : (
        <div className="grid-cards">
          {groups.map((g) => (
            <GroupCard key={g.id} group={g} />
          ))}
        </div>
      )}
    </div>
  );
}

function GroupCard({ group }: { group: Group }) {
  const { t, lang } = useI18n();
  const s = useStream();
  const toast = useToast();
  const [draft, setDraft, dirty] = useDraft(group);
  const teams = Object.values(s.state.teams).sort((a, b) => text(a.name, lang).localeCompare(text(b.name, lang)));
  const stage = s.state.stages[group.stageId];

  const toggle = (id: string) =>
    setDraft((d) => ({ ...d, teamIds: d.teamIds.includes(id) ? d.teamIds.filter((x) => x !== id) : [...d.teamIds, id] }));

  const save = () => s.append([{ type: 'group.upsert', payload: { ...draft, label: cleanI18n(draft.label) } }]);

  const remove = async () => {
    if (!confirm(t('common.confirmDelete', { name: text(group.label, lang) }))) return;
    await s.append([{ type: 'group.remove', payload: { id: group.id } }]);
  };

  const generate = async () => {
    if (!stage) return;
    const all = roundRobin(group, stage.bestOf);
    const fresh = all.filter((m) => !s.state.matchups[m.id]);
    const events: EventInput[] = fresh.map((m) => ({ type: 'matchup.upsert', payload: m }));
    for (const batch of chunk(events, BATCH_MAX)) if (!(await s.append(batch))) return;
    toast.push('success', t('groups.generated', { n: fresh.length, skipped: all.length - fresh.length }));
  };

  const matchupCount = Object.values(s.state.matchups).filter((m) => m.groupId === group.id).length;

  return (
    <section className="card stack">
      <I18nTextField label={t('common.label')} value={draft.label} onChange={(label) => setDraft({ ...draft, label })} />
      <Field label={t('common.order')}>
        <input type="number" value={draft.order} onChange={(e) => setDraft({ ...draft, order: Math.trunc(Number(e.target.value)) })} />
      </Field>
      <div>
        <div className="field-label">{t('groups.assign')}</div>
        <div className="checks">
          {teams.map((tm) => (
            <label key={tm.id} className="check">
              <input type="checkbox" checked={draft.teamIds.includes(tm.id)} onChange={() => toggle(tm.id)} />
              <Swatch color={tm.color} /> {text(tm.name, lang)}
            </label>
          ))}
        </div>
      </div>
      <div className="row wrap">
        <button className="btn-primary" disabled={!dirty || !draft.label.primary.trim()} onClick={save}>
          {t('common.save')}
        </button>
        <button onClick={generate} disabled={dirty || group.teamIds.length < 2}>
          {t('groups.generateRR')}
        </button>
        <span className="muted small">
          {t('tab.matchups')}: {matchupCount}
        </span>
        <span className="grow" />
        <button className="btn-danger btn-sm" onClick={remove}>
          {t('common.delete')}
        </button>
      </div>
    </section>
  );
}
