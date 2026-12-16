import type { CSSProperties } from 'react';
import {
  creditedSide,
  groupsOfStage,
  groupStandings,
  isTimerRunning,
  matchupContext,
  metricsFor,
  metricValue,
  seriesScore,
  sortedMatchups,
  text,
  type AB,
  type CasterState,
  type Game,
  type Lang,
  type Matchup,
  type MetricDef,
  type TournamentState,
} from '@dto/core';
import { translate, type MessageKey } from '../i18n';
import { currentGameIndex, currentHalfIndex, formatMetric, sideColor, sideName, teamName } from '../lib/format';

export interface SceneProps {
  state: TournamentState;
  cs: CasterState;
  /** Stream time used for running stopwatches. */
  viewTs: number;
}

const tr = (lang: Lang, k: MessageKey, v?: Record<string, string | number>) => translate(lang, k, v);

/** Whether any stopwatch is running in the on-air matchup (drives the overlay tick rate). */
export function hasRunningTimer(state: TournamentState, cs: CasterState): boolean {
  const m = cs.matchupId ? state.matchups[cs.matchupId] : undefined;
  return !!m?.games.some((g) => g.halves.some((h) => Object.keys(h.timers).length > 0));
}

export function SceneView(props: SceneProps) {
  const { state, cs } = props;
  const theme = state.config.theme;
  const style = { '--ov-primary': theme.primary, '--ov-accent': theme.accent } as CSSProperties;
  let body;
  switch (cs.scene) {
    case 'scoreboard':
      body = <Scoreboard {...props} />;
      break;
    case 'gameResult':
      body = <GameResult {...props} />;
      break;
    case 'matchupFinal':
      body = <MatchupFinal {...props} />;
      break;
    case 'groupTable':
      body = <GroupTable {...props} />;
      break;
    case 'bracket':
      body = <BracketScene {...props} />;
      break;
  }
  return (
    <div className="ov-root" style={style} lang={cs.lang}>
      {state.config.sandbox && <div className="ov-rehearsal">{tr(cs.lang, 'auth.rehearsal')}</div>}
      {body}
    </div>
  );
}

function onAirMatchup({ state, cs }: SceneProps): Matchup | undefined {
  return cs.matchupId ? state.matchups[cs.matchupId] : undefined;
}

function NoMatchup({ lang }: { lang: Lang }) {
  return <div className="ov-empty">{tr(lang, 'ov.noMatchup')}</div>;
}

// ---------------- Scoreboard ----------------

function Scoreboard(props: SceneProps) {
  const { state, cs, viewTs } = props;
  const m = onAirMatchup(props);
  const lang = cs.lang;
  if (!m) return null;
  const sc = seriesScore(m);
  const gi = currentGameIndex(m);
  const hi = currentHalfIndex(m, gi);
  const half = m.games[gi]?.halves[hi];
  const metrics = metricsFor(state.config);
  const logo = state.config.theme.logoUrl;

  const teamBlock = (side: AB) => {
    const role = half?.killer ? (half.killer === side ? 'killer' : 'survivor') : null;
    const defs = half ? metrics.filter((d) => creditedSide(half, d) === side) : [];
    return (
      <div className={`sb-team sb-${side}`} style={{ '--team': sideColor(state, m, side, '#666') } as CSSProperties}>
        <div className="sb-name-row">
          <div className="sb-name">{sideName(state, m, side, lang, tr(lang, 'common.tbd'))}</div>
          {role && <div className={`sb-role sb-role-${role}`}>{tr(lang, role === 'killer' ? 'ov.killer' : 'ov.survivor')}</div>}
        </div>
        <div className="sb-metrics">
          {half &&
            defs.map((d) => (
              <MetricChip key={d.id} def={d} value={metricValue(half, d, viewTs)} running={isTimerRunning(half, d.id)} lang={lang} />
            ))}
        </div>
      </div>
    );
  };

  return (
    <div className="sb">
      {teamBlock('a')}
      <div className="sb-center">
        {logo && <img className="sb-logo" src={logo} alt="" />}
        <div className="sb-score">
          <span>{sc.a}</span>
          <span className="sb-dash">–</span>
          <span>{sc.b}</span>
        </div>
        <div className="sb-game">
          {tr(lang, 'ov.game', { n: gi + 1 })} · {tr(lang, 'ov.half', { n: hi + 1 })} · BO{m.bestOf}
        </div>
        <div className="sb-context">{matchupContext(state, m, lang)}</div>
      </div>
      {teamBlock('b')}
    </div>
  );
}

function MetricChip({ def, value, running, lang }: { def: MetricDef; value: number; running: boolean; lang: Lang }) {
  return (
    <div className={`sb-metric ${running ? 'running' : ''}`}>
      <span className="sb-metric-label">{text(def.label, lang)}</span>
      <span className="sb-metric-value">
        {formatMetric(def, value)}
        {def.kind === 'count' && <span className="sb-metric-max">/{def.max}</span>}
      </span>
    </div>
  );
}

// ---------------- Game result ----------------

function resultGameIndex(m: Matchup): number {
  for (let i = m.games.length - 1; i >= 0; i--) if (m.games[i]!.declaredWinner !== null) return i;
  return currentGameIndex(m);
}

function GameResult(props: SceneProps) {
  const { state, cs, viewTs } = props;
  const m = onAirMatchup(props);
  const lang = cs.lang;
  if (!m) return <NoMatchup lang={lang} />;
  const gi = resultGameIndex(m);
  const g: Game | undefined = m.games[gi];
  if (!g) return <NoMatchup lang={lang} />;
  const metrics = metricsFor(state.config);
  const rows = ([0, 1] as const).flatMap((hi) => (['a', 'b'] as const).map((side) => ({ hi, side })));
  return (
    <div className="ov-panel">
      <div className="ov-panel-title">
        {tr(lang, 'ov.game', { n: gi + 1 })}
        {g.map && <span className="ov-sub"> · {g.map}</span>}
      </div>
      <div className="ov-panel-sub">{matchupContext(state, m, lang)}</div>
      <table className="ov-table">
        <thead>
          <tr>
            <th />
            <th />
            <th />
            {metrics.map((d) => (
              <th key={d.id}>{text(d.label, lang)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(({ hi, side }) => {
            const h = g.halves[hi];
            const role = h.killer ? (h.killer === side ? 'killer' : 'survivor') : null;
            return (
              <tr key={`${hi}${side}`} className={hi === 1 && side === 'a' ? 'sep' : ''}>
                <td className="muted">{side === 'a' ? tr(lang, 'ov.half', { n: hi + 1 }) : ''}</td>
                <td>
                  <span className="ov-dot" style={{ background: sideColor(state, m, side, '#666') }} />
                  {sideName(state, m, side, lang, tr(lang, 'common.tbd'))}
                </td>
                <td className="muted">{role ? tr(lang, role === 'killer' ? 'ov.killer' : 'ov.survivor') : ''}</td>
                {metrics.map((d) => (
                  <td key={d.id} className="num">
                    {creditedSide(h, d) === side ? formatMetric(d, metricValue(h, d, viewTs)) : ''}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
      {g.declaredWinner && (
        <div className="ov-winner">
          {g.declaredWinner === 'draw'
            ? tr(lang, 'ov.draw')
            : `${tr(lang, 'ov.winner')}: ${sideName(state, m, g.declaredWinner, lang)}`}
        </div>
      )}
    </div>
  );
}

// ---------------- Matchup final ----------------

function MatchupFinal(props: SceneProps) {
  const { state, cs } = props;
  const m = onAirMatchup(props);
  const lang = cs.lang;
  if (!m) return <NoMatchup lang={lang} />;
  const sc = seriesScore(m);
  const side = (s: AB) => (
    <div className={`mf-team ${m.declaredWinner === s ? 'win' : m.declaredWinner ? 'lose' : ''}`} style={{ '--team': sideColor(state, m, s, '#666') } as CSSProperties}>
      <div className="mf-name">{sideName(state, m, s, lang, tr(lang, 'common.tbd'))}</div>
      {m.declaredWinner === s && <div className="mf-badge">{tr(lang, 'ov.winner')}</div>}
    </div>
  );
  return (
    <div className="ov-panel mf">
      <div className="ov-panel-title">{matchupContext(state, m, lang)}</div>
      <div className="ov-panel-sub">{tr(lang, 'ov.final')}</div>
      <div className="mf-row">
        {side('a')}
        <div className="mf-score">
          {sc.a}
          <span className="sb-dash">–</span>
          {sc.b}
        </div>
        {side('b')}
      </div>
      <div className="mf-games">
        {m.games.map((g, i) => (
          <div key={i} className="mf-game">
            <span className="muted">{tr(lang, 'ov.game', { n: i + 1 })}</span>{' '}
            {g.declaredWinner === null ? '—' : g.declaredWinner === 'draw' ? tr(lang, 'ov.draw') : sideName(state, m, g.declaredWinner, lang)}
          </div>
        ))}
      </div>
    </div>
  );
}

// ---------------- Group table ----------------

function focusGroupIds(state: TournamentState, cs: CasterState): string[] {
  const f = cs.focusId;
  if (f && state.groups[f]) return [f];
  if (f && state.stages[f]) return groupsOfStage(state, f).map((g) => g.id);
  const m = cs.matchupId ? state.matchups[cs.matchupId] : undefined;
  if (m?.groupId && state.groups[m.groupId]) return [m.groupId];
  return [];
}

function GroupTable({ state, cs }: SceneProps) {
  const lang = cs.lang;
  const ids = focusGroupIds(state, cs).slice(0, 4);
  if (!ids.length) return <NoMatchup lang={lang} />;
  const metrics = metricsFor(state.config);
  return (
    <div className={`ov-panel gt gt-${ids.length}`}>
      {ids.map((gid) => {
        const rows = groupStandings(state, gid);
        return (
          <div key={gid} className="gt-group">
            <div className="ov-panel-title">{text(state.groups[gid]!.label, lang)}</div>
            <table className="ov-table">
              <thead>
                <tr>
                  <th>#</th>
                  <th />
                  <th>W</th>
                  <th>L</th>
                  {metrics.map((d) => (
                    <th key={d.id}>{text(d.label, lang)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.teamId} className={r.advances ? 'adv' : ''}>
                    <td className="num">{r.rank ?? ''}</td>
                    <td>
                      <span className="ov-dot" style={{ background: state.teams[r.teamId]?.color ?? '#666' }} />
                      {teamName(state, r.teamId, lang)}
                    </td>
                    <td className="num">{r.wins}</td>
                    <td className="num">{r.losses}</td>
                    {metrics.map((d) => (
                      <td key={d.id} className="num">
                        {formatMetric(d, r.totals[d.id] ?? 0)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      })}
    </div>
  );
}

// ---------------- Bracket ----------------

function focusStageId(state: TournamentState, cs: CasterState): string | null {
  const f = cs.focusId;
  if (f && state.stages[f]) return f;
  if (f && state.groups[f]) return state.groups[f]!.stageId;
  const m = cs.matchupId ? state.matchups[cs.matchupId] : undefined;
  return m?.stageId ?? null;
}

function BracketScene({ state, cs }: SceneProps) {
  const lang = cs.lang;
  const sid = focusStageId(state, cs);
  if (!sid) return <NoMatchup lang={lang} />;
  const ms = sortedMatchups(state, sid);
  const rounds = new Map<number, Matchup[]>();
  for (const m of ms) rounds.set(m.round ?? 0, [...(rounds.get(m.round ?? 0) ?? []), m]);
  const keys = [...rounds.keys()].sort((a, b) => a - b);
  return (
    <div className="ov-panel br">
      <div className="ov-panel-title">{text(state.stages[sid]?.label, lang)}</div>
      <div className="br-cols">
        {keys.map((r) => (
          <div key={r} className="br-col">
            <div className="br-round">{rounds.get(r)![0] ? matchupContext(state, rounds.get(r)![0]!, lang) : ''}</div>
            <div className="br-col-items">
              {rounds.get(r)!.map((m) => {
                const sc = seriesScore(m);
                return (
                  <div key={m.id} className={`br-card ${m.id === cs.matchupId ? 'live' : ''}`}>
                    {(['a', 'b'] as const).map((s) => (
                      <div key={s} className={`br-slot ${m.declaredWinner === s ? 'win' : m.declaredWinner ? 'lose' : ''}`}>
                        <span className="ov-dot" style={{ background: sideColor(state, m, s, '#555') }} />
                        <span className="br-name">{sideName(state, m, s, lang, tr(lang, 'common.tbd'))}</span>
                        <span className="br-score">{s === 'a' ? sc.a : sc.b}</span>
                      </div>
                    ))}
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
