import { useState } from 'react';
import { BATCH_MAX, matchupContext, seriesScore, singleElim, sortedMatchups, text, type AB, type EventInput, type Matchup } from '@dto/core';
import { useI18n } from '../../i18n';
import { chunk, sideColor, sideName } from '../../lib/format';
import { useStream } from '../../lib/streamContext';
import { useToast } from '../../lib/toast';
import { Empty, Field, Swatch } from '../../components/common';
import { DeclareMatchupWinner } from '../../components/MatchupBits';
import { StagePicker, stagesOf } from '../../components/StagePicker';

const BRACKET_KINDS = ['single_elim', 'double_elim', 'custom'] as const;

export function Bracket() {
  const { t } = useI18n();
  const s = useStream();
  const [stageId, setStageId] = useState('');
  const stage = s.state.stages[stageId];

  if (!stagesOf(s.state, [...BRACKET_KINDS]).length) return <Empty>{t('bracket.noStages')}</Empty>;

  const matchups = stage ? sortedMatchups(s.state, stage.id) : [];
  return (
    <div className="stack">
      <div className="card">
        <StagePicker state={s.state} kinds={[...BRACKET_KINDS]} value={stageId} onChange={setStageId} />
      </div>
      {stage?.kind === 'single_elim' && <Generator stageId={stage.id} bestOf={stage.bestOf} />}
      {matchups.length === 0 ? <Empty>{t('bracket.empty')}</Empty> : <BracketView matchups={matchups} />}
    </div>
  );
}

function Generator({ stageId, bestOf }: { stageId: string; bestOf: number }) {
  const { t, lang } = useI18n();
  const s = useStream();
  const toast = useToast();
  const teams = Object.values(s.state.teams).sort((a, b) => text(a.name, lang).localeCompare(text(b.name, lang)));
  const [source, setSource] = useState<'teams' | 'tbd'>('teams');
  const [seeds, setSeeds] = useState<string[]>(() => teams.map((x) => x.id));
  const [slots, setSlots] = useState(8);
  const [open, setOpen] = useState(false);

  const move = (i: number, d: -1 | 1) =>
    setSeeds((xs) => {
      const j = i + d;
      if (j < 0 || j >= xs.length) return xs;
      const out = [...xs];
      [out[i], out[j]] = [out[j]!, out[i]!];
      return out;
    });

  const generate = async () => {
    const input: (string | null)[] = source === 'teams' ? seeds : Array.from({ length: Math.max(2, slots) }, () => null);
    const all = singleElim(input, { stageId, bestOf });
    const fresh = all.filter((m) => !s.state.matchups[m.id]);
    const events: EventInput[] = fresh.map((m) => ({ type: 'matchup.upsert', payload: m }));
    for (const b of chunk(events, BATCH_MAX)) if (!(await s.append(b))) return;
    toast.push('success', t('groups.generated', { n: fresh.length, skipped: all.length - fresh.length }));
    setOpen(false);
  };

  if (!open)
    return (
      <div>
        <button onClick={() => setOpen(true)}>{t('bracket.generate')}…</button>
      </div>
    );

  const unused = teams.filter((x) => !seeds.includes(x.id));
  return (
    <section className="card stack">
      <h3>{t('bracket.generate')}</h3>
      <div className="seg">
        <button type="button" className={source === 'teams' ? 'on' : ''} onClick={() => setSource('teams')}>
          {t('bracket.fromTeams')}
        </button>
        <button type="button" className={source === 'tbd' ? 'on' : ''} onClick={() => setSource('tbd')}>
          {t('bracket.tbdSlots')}
        </button>
      </div>
      {source === 'teams' ? (
        <ol className="seed-list">
          {seeds.map((id, i) => (
            <li key={id} className="row">
              <span className="muted seed-no">{t('bracket.seed', { n: i + 1 })}</span>
              <Swatch color={s.state.teams[id]?.color ?? '#888'} />
              <span className="grow">{text(s.state.teams[id]?.name, lang)}</span>
              <button type="button" className="btn-sm" onClick={() => move(i, -1)} aria-label="up">
                ↑
              </button>
              <button type="button" className="btn-sm" onClick={() => move(i, 1)} aria-label="down">
                ↓
              </button>
              <button type="button" className="btn-sm btn-danger" onClick={() => setSeeds(seeds.filter((x) => x !== id))}>
                ×
              </button>
            </li>
          ))}
          {unused.length > 0 && (
            <li>
              <select value="" onChange={(e) => e.target.value && setSeeds([...seeds, e.target.value])}>
                <option value="">+ {t('common.add')}</option>
                {unused.map((x) => (
                  <option key={x.id} value={x.id}>
                    {text(x.name, lang)}
                  </option>
                ))}
              </select>
            </li>
          )}
        </ol>
      ) : (
        <Field label={t('bracket.slots')}>
          <input type="number" min={2} max={64} value={slots} onChange={(e) => setSlots(Number(e.target.value))} />
        </Field>
      )}
      <div className="row">
        <button className="btn-primary" onClick={generate} disabled={source === 'teams' && seeds.length < 2}>
          {t('bracket.generate')}
        </button>
        <button className="btn-ghost" onClick={() => setOpen(false)}>
          {t('common.cancel')}
        </button>
      </div>
    </section>
  );
}

function BracketView({ matchups }: { matchups: Matchup[] }) {
  const rounds = new Map<number, Matchup[]>();
  for (const m of matchups) {
    const r = m.round ?? 0;
    rounds.set(r, [...(rounds.get(r) ?? []), m]);
  }
  const keys = [...rounds.keys()].sort((a, b) => a - b);
  return (
    <div className="bracket">
      {keys.map((r) => (
        <div key={r} className="bracket-col">
          {rounds.get(r)!.map((m) => (
            <BracketCard key={m.id} m={m} />
          ))}
        </div>
      ))}
    </div>
  );
}

function BracketCard({ m }: { m: Matchup }) {
  const { t, lang } = useI18n();
  const s = useStream();
  const sc = seriesScore(m);
  const teams = Object.values(s.state.teams).sort((a, b) => text(a.name, lang).localeCompare(text(b.name, lang)));
  const override = (side: AB, teamId: string | null) => s.append([{ type: 'slot.override', payload: { matchupId: m.id, side, teamId } }]);
  return (
    <div className="bracket-card">
      <div className="bracket-ctx">{matchupContext(s.state, m, lang)} · BO{m.bestOf}</div>
      {(['a', 'b'] as const).map((side) => (
        <div key={side} className={`bracket-slot ${m.declaredWinner === side ? 'winner' : ''}`}>
          <Swatch color={sideColor(s.state, m, side, '#555')} />
          <span className="grow">{sideName(s.state, m, side, lang, t('common.tbd'))}</span>
          <span className="mono">{side === 'a' ? sc.a : sc.b}</span>
          <select
            className="slot-override"
            title={t('bracket.override')}
            value={m.overrides[side] ?? ''}
            onChange={(e) => override(side, e.target.value || null)}
          >
            <option value="">{t('bracket.auto')}</option>
            {teams.map((tm) => (
              <option key={tm.id} value={tm.id}>
                {text(tm.name, lang)}
              </option>
            ))}
          </select>
        </div>
      ))}
      <DeclareMatchupWinner m={m} compact />
    </div>
  );
}
