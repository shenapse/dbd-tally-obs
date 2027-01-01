import { useState } from 'react';
import { formatPenalty, groupMetrics, groupsOfStage, groupStandings, HOOK_METRIC_ID, resolveSlot, text, type StageResult } from '@dto/core';
import { useI18n } from '../../i18n';
import { formatMetric, teamName } from '../../lib/format';
import { useStream } from '../../lib/streamContext';
import { useToast } from '../../lib/toast';
import { useDraft } from '../../lib/useDraft';
import { Empty, Swatch } from '../../components/common';
import { StagePicker } from '../../components/StagePicker';

export function Results() {
  const { t, lang } = useI18n();
  const s = useStream();
  const [stageId, setStageId] = useState('');
  const stage = s.state.stages[stageId];
  const groups = stage ? groupsOfStage(s.state, stage.id) : [];

  // Teams appearing in this stage (groups + resolved matchup slots).
  const stageTeams = new Set<string>();
  for (const g of groups) g.teamIds.forEach((x) => stageTeams.add(x));
  for (const m of Object.values(s.state.matchups))
    if (m.stageId === stageId)
      for (const side of ['a', 'b'] as const) {
        const id = resolveSlot(s.state, m, side);
        if (id) stageTeams.add(id);
      }

  return (
    <div className="stack">
      <div className="card">
        <StagePicker state={s.state} value={stageId} onChange={setStageId} />
        <p className="hint">{t('results.note')}</p>
      </div>
      {!stage ? (
        <Empty>{t('stages.empty')}</Empty>
      ) : (
        <>
          {groups.map((g) => (
            <section key={g.id} className="card stack">
              <h3>{text(g.label, lang)}</h3>
              <StandingsTable groupId={g.id} />
              <ResultsEditor stageId={stage.id} groupId={g.id} teamIds={g.teamIds} />
            </section>
          ))}
          <section className="card stack">
            <h3>
              {t('results.stageLevel')} — {text(stage.label, lang)}
            </h3>
            <ResultsEditor stageId={stage.id} teamIds={[...stageTeams]} />
          </section>
        </>
      )}
    </div>
  );
}

function StandingsTable({ groupId }: { groupId: string }) {
  const { t, lang } = useI18n();
  const s = useStream();
  const rows = groupStandings(s.state, groupId);
  const metrics = groupMetrics(s.state, groupId);
  return (
    <table className="table">
      <thead>
        <tr>
          <th>{t('results.rank')}</th>
          <th>{t('common.team')}</th>
          <th>{t('results.played')}</th>
          <th>{t('results.wins')}</th>
          <th>{t('results.losses')}</th>
          {metrics.map((m) => (
            <th key={m.id}>{text(m.label, lang)}</th>
          ))}
          <th>{t('results.advances')}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.teamId}>
            <td>{r.rank ?? ''}</td>
            <td>
              <Swatch color={s.state.teams[r.teamId]?.color ?? '#888'} /> {teamName(s.state, r.teamId, lang)}
            </td>
            <td>{r.played}</td>
            <td>{r.wins}</td>
            <td>{r.losses}</td>
            {metrics.map((m) => (
              <td key={m.id} className="mono">
                {r.totals[m.id] !== undefined && formatMetric(m, r.totals[m.id]!)}
                {m.id === HOOK_METRIC_ID && r.hookPenalty && <div className="penalty-note">{t('ov.penalty', { v: formatPenalty(r.hookPenalty) })}</div>}
              </td>
            ))}
            <td>{r.advances ? '✓' : ''}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

interface Draft {
  ranks: Record<string, string>;
  advancers: string[];
}

function toDraft(r: StageResult | undefined): Draft {
  const ranks: Record<string, string> = {};
  r?.ranks?.forEach((id, i) => (ranks[id] = String(i + 1)));
  return { ranks, advancers: [...(r?.advancers ?? [])] };
}

function ResultsEditor({ stageId, groupId, teamIds }: { stageId: string; groupId?: string; teamIds: string[] }) {
  const { t, lang } = useI18n();
  const s = useStream();
  const toast = useToast();
  const current = s.state.results[groupId ?? stageId];
  const [draft, setDraft, dirty] = useDraft(toDraft(current));

  const save = async () => {
    const ranks = Object.entries(draft.ranks)
      .filter(([id, v]) => v.trim() !== '' && Number.isFinite(Number(v)) && teamIds.includes(id))
      .sort((a, b) => Number(a[1]) - Number(b[1]))
      .map(([id]) => id);
    const ok = await s.append([
      { type: 'stage.declareResults', payload: { stageId, ...(groupId ? { groupId } : {}), ranks, advancers: draft.advancers.filter((x) => teamIds.includes(x)) } },
    ]);
    if (ok) toast.push('success', t('results.saved'));
  };

  if (!teamIds.length) return null;
  return (
    <div className="stack">
      <div className="results-grid">
        {teamIds.map((id) => (
          <div key={id} className="row">
            <input
              className="rank-input"
              type="number"
              min={1}
              placeholder="#"
              aria-label={t('results.rank')}
              value={draft.ranks[id] ?? ''}
              onChange={(e) => setDraft({ ...draft, ranks: { ...draft.ranks, [id]: e.target.value } })}
            />
            <label className="check grow">
              <input
                type="checkbox"
                checked={draft.advancers.includes(id)}
                onChange={(e) =>
                  setDraft({ ...draft, advancers: e.target.checked ? [...draft.advancers, id] : draft.advancers.filter((x) => x !== id) })
                }
              />
              {teamName(s.state, id, lang)}
              <span className="muted small"> {t('results.advances')}</span>
            </label>
          </div>
        ))}
      </div>
      <div>
        <button className="btn-primary" onClick={save} disabled={!dirty}>
          {t('results.declare')}
        </button>
      </div>
    </div>
  );
}
