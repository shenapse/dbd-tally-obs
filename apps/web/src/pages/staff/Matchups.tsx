import { useState, type FormEvent } from 'react';
import { groupsOfStage, matchupContext, newId, sortedMatchups, sortedStages, text, type MatchupConfig, type Slot } from '@dto/core';
import { useI18n } from '../../i18n';
import { cleanI18n, shortMatchupLabel, sideName } from '../../lib/format';
import { useStream } from '../../lib/streamContext';
import { Empty, Field, I18nTextField } from '../../components/common';
import { FirstKiller, PickerRuleNotice } from '../../components/FirstKiller';
import { GamePicks, usedPicks } from '../../components/GamePicks';
import { GamePickList, OpenInInput, SeriesScore } from '../../components/MatchupBits';
import { StagePicker } from '../../components/StagePicker';

export function Matchups() {
  const { t, lang } = useI18n();
  const s = useStream();
  const [stageId, setStageId] = useState('');
  const [editing, setEditing] = useState<MatchupConfig | null>(null);
  const list = sortedMatchups(s.state, stageId || undefined);
  const used = list.flatMap((m) => m.games.map((g) => usedPicks(s.state.config, g)));
  const showKiller = used.some((u) => u.killer);
  const showMap = used.some((u) => u.map);

  const blank = (): MatchupConfig | null => {
    const st = s.state.stages[stageId] ?? sortedStages(s.state)[0];
    if (!st) return null;
    return { id: newId('m'), stageId: st.id, bestOf: st.bestOf, order: list.length, slotA: { kind: 'team', teamId: null }, slotB: { kind: 'team', teamId: null } };
  };

  const remove = async (id: string, label: string) => {
    if (!confirm(t('common.confirmDelete', { name: label }))) return;
    await s.append([{ type: 'matchup.remove', payload: { id } }]);
  };

  const toConfig = (id: string): MatchupConfig => {
    const { overrides: _o, games: _g, declaredWinner: _d, live: _l, ...cfg } = structuredClone(s.state.matchups[id]!);
    return cfg;
  };

  return (
    <div className="stack">
      <div className="card row between wrap">
        <StagePicker state={s.state} value={stageId} onChange={setStageId} allowAll />
        <button className="btn-primary" onClick={() => setEditing(blank())} disabled={!sortedStages(s.state).length}>
          {t('matchups.add')}
        </button>
      </div>
      {editing && <MatchupForm key={editing.id} initial={editing} onDone={() => setEditing(null)} />}
      {list.length === 0 ? (
        <Empty>{t('matchups.empty')}</Empty>
      ) : (
        <table className="table card">
          <thead>
            <tr>
              <th>{t('matchups.context')}</th>
              <th>{t('matchups.slotA')}</th>
              <th />
              <th>{t('matchups.slotB')}</th>
              {(showKiller || showMap) && <th>{[...(showKiller ? [t('input.killerPick')] : []), ...(showMap ? [t('input.map')] : [])].join(' / ')}</th>}
              <th>{t('common.bestOf')}</th>
              <th>{t('matchups.scheduledAt')}</th>
              <th>{t('common.winner')}</th>
              <th>{t('common.actions')}</th>
            </tr>
          </thead>
          <tbody>
            {list.map((m) => (
              <tr key={m.id}>
                <td>
                  {matchupContext(s.state, m, lang)}
                  <div className="muted small">{shortMatchupLabel(s.state, m, lang)}</div>
                </td>
                <td className={m.declaredWinner === 'a' ? 'winner' : ''}>{sideName(s.state, m, 'a', lang, t('common.tbd'))}</td>
                <td>
                  <SeriesScore m={m} />
                </td>
                <td className={m.declaredWinner === 'b' ? 'winner' : ''}>{sideName(s.state, m, 'b', lang, t('common.tbd'))}</td>
                {(showKiller || showMap) && (
                  <td>
                    <GamePickList m={m} killer={showKiller} map={showMap} />
                  </td>
                )}
                <td>BO{m.bestOf}</td>
                <td className="small">{m.scheduledAt ? m.scheduledAt.replace('T', ' ').slice(0, 16) : ''}</td>
                <td className={m.declaredWinner ? 'winner' : ''}>
                  {m.declaredWinner ? sideName(s.state, m, m.declaredWinner, lang, m.declaredWinner.toUpperCase()) : t('common.none')}
                </td>
                <td>
                  <div className="row">
                    <OpenInInput m={m} />
                    <button className="btn-sm" onClick={() => setEditing(toConfig(m.id))}>
                      {t('common.edit')}
                    </button>
                    <button className="btn-sm btn-danger" onClick={() => remove(m.id, shortMatchupLabel(s.state, m, lang))}>
                      {t('common.delete')}
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

/** Convert ISO string ↔ datetime-local input value (local time). */
function toLocalInput(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function MatchupForm({ initial, onDone }: { initial: MatchupConfig; onDone: () => void }) {
  const { t, lang } = useI18n();
  const s = useStream();
  const [m, setM] = useState<MatchupConfig>(initial);
  const [ctx, setCtx] = useState(initial.context ?? { primary: '' });
  const groups = groupsOfStage(s.state, m.stageId);
  // Picks belong to saved games, so they appear once the matchup exists.
  const saved = s.state.matchups[initial.id];

  const save = async (e: FormEvent) => {
    e.preventDefault();
    const payload: MatchupConfig = { ...m };
    if (ctx.primary.trim()) payload.context = cleanI18n(ctx);
    else delete payload.context;
    if (!payload.groupId) delete payload.groupId;
    if (!payload.scheduledAt) delete payload.scheduledAt;
    if (await s.append([{ type: 'matchup.upsert', payload }])) onDone();
  };

  return (
    <form className="editor card stack" onSubmit={save}>
      <div className="row wrap">
        <Field label={t('common.stage')}>
          <select value={m.stageId} onChange={(e) => setM({ ...m, stageId: e.target.value, groupId: undefined })}>
            {sortedStages(s.state).map((st) => (
              <option key={st.id} value={st.id}>
                {text(st.label, lang)}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('common.group')}>
          <select value={m.groupId ?? ''} onChange={(e) => setM({ ...m, groupId: e.target.value || undefined })}>
            <option value="">{t('common.none')}</option>
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {text(g.label, lang)}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('common.round')}>
          <input type="number" min={0} max={64} value={m.round ?? ''} onChange={(e) => setM({ ...m, round: e.target.value === '' ? undefined : Number(e.target.value) })} />
        </Field>
        <Field label={t('common.order')}>
          <input type="number" value={m.order ?? ''} onChange={(e) => setM({ ...m, order: e.target.value === '' ? undefined : Math.trunc(Number(e.target.value)) })} />
        </Field>
        <Field label={t('common.bestOf')}>
          <input type="number" min={1} max={9} value={m.bestOf} onChange={(e) => setM({ ...m, bestOf: Number(e.target.value) })} />
        </Field>
        <Field label={t('matchups.scheduledAt')}>
          <input
            type="datetime-local"
            value={toLocalInput(m.scheduledAt)}
            onChange={(e) => setM({ ...m, scheduledAt: e.target.value ? new Date(e.target.value).toISOString() : undefined })}
          />
        </Field>
      </div>
      <I18nTextField label={t('matchups.context')} value={ctx} onChange={setCtx} required={false} hint={t('matchups.contextHint')} />
      <div className="row wrap">
        <SlotEditor label={t('matchups.slotA')} slot={m.slotA} selfId={m.id} onChange={(slotA) => setM({ ...m, slotA })} />
        <SlotEditor label={t('matchups.slotB')} slot={m.slotB} selfId={m.id} onChange={(slotB) => setM({ ...m, slotB })} />
      </div>
      {saved && (
        <fieldset className="i18n-field">
          <legend>{t('matchups.picks')}</legend>
          <div className="stack">
            {saved.games.map((_, i) => (
              <div key={i} role="group" aria-label={t('input.game', { n: i + 1 })}>
                <div className="row wrap">
                  <strong className="self-end">{t('input.game', { n: i + 1 })}</strong>
                  <GamePicks m={saved} game={i} />
                  <FirstKiller m={saved} game={i} />
                </div>
                <PickerRuleNotice m={saved} game={i} />
              </div>
            ))}
          </div>
          <div className="hint">{t('matchups.picksHint')}</div>
        </fieldset>
      )}
      <div className="row">
        <button className="btn-primary">{t('common.save')}</button>
        <button type="button" className="btn-ghost" onClick={onDone}>
          {t('common.cancel')}
        </button>
      </div>
    </form>
  );
}

function SlotEditor({ label, slot, selfId, onChange }: { label: string; slot: Slot; selfId: string; onChange: (s: Slot) => void }) {
  const { t, lang } = useI18n();
  const s = useStream();
  const teams = Object.values(s.state.teams).sort((a, b) => text(a.name, lang).localeCompare(text(b.name, lang)));
  const others = sortedMatchups(s.state).filter((x) => x.id !== selfId);
  return (
    <fieldset className="i18n-field slot-editor">
      <legend>{label}</legend>
      <div className="row wrap">
        <select
          aria-label={`${label}: ${t('a11y.slotKind')}`}
          value={slot.kind}
          onChange={(e) =>
            onChange(e.target.value === 'team' ? { kind: 'team', teamId: null } : { kind: 'from', matchupId: others[0]?.id ?? '', take: 'winner' })
          }
        >
          <option value="team">{t('matchups.slotKind.team')}</option>
          <option value="from" disabled={!others.length}>
            {t('matchups.slotKind.from')}
          </option>
        </select>
        {slot.kind === 'team' ? (
          <select aria-label={`${label}: ${t('common.team')}`} value={slot.teamId ?? ''} onChange={(e) => onChange({ kind: 'team', teamId: e.target.value || null })}>
            <option value="">{t('common.tbd')}</option>
            {teams.map((tm) => (
              <option key={tm.id} value={tm.id}>
                {text(tm.name, lang)}
              </option>
            ))}
          </select>
        ) : (
          <>
            <select aria-label={`${label}: ${t('a11y.take')}`} value={slot.take} onChange={(e) => onChange({ ...slot, take: e.target.value as 'winner' | 'loser' })}>
              <option value="winner">{t('matchups.take.winner')}</option>
              <option value="loser">{t('matchups.take.loser')}</option>
            </select>
            <select aria-label={`${label}: ${t('a11y.fromMatchup')}`} value={slot.matchupId} onChange={(e) => onChange({ ...slot, matchupId: e.target.value })}>
              {others.map((x) => (
                <option key={x.id} value={x.id}>
                  {matchupContext(s.state, x, lang)} · {shortMatchupLabel(s.state, x, lang)}
                </option>
              ))}
            </select>
          </>
        )}
      </div>
    </fieldset>
  );
}
