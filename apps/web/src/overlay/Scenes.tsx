import type { CSSProperties } from 'react';
import {
  adjustedValue,
  creditedSide,
  currentGameHalf,
  defaultLayout,
  formatPenalty,
  gameKillerName,
  gameMapName,
  groupsOfStage,
  groupStandings,
  HOOK_METRIC_ID,
  hookPenalty,
  isTimerRunning,
  matchupContext,
  metricsFor,
  seriesScore,
  sortedMatchups,
  text,
  type AB,
  type CasterState,
  type Game,
  type HookPenalty,
  type Lang,
  type Matchup,
  type MetricDef,
  type OverlayLayout,
  type TournamentState,
} from '@dto/core';
import { translate, type MessageKey } from '../i18n';
import { doubleElimSections, hasDoubleElimLayout, roundColumns } from '../lib/bracket';
import { formatMetric, sideColor, sideName, teamName } from '../lib/format';
import { themeVars } from './theme';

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
  const style = themeVars(state.config.theme);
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
      {state.config.sandbox && <div className="ov-rehearsal">{tr(cs.lang, 'rehearsal.badge')}</div>}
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

/** Event logo (theme.logoUrl) in the top-right corner of full-frame panels. */
function PanelLogo({ state }: { state: TournamentState }) {
  const logo = state.config.theme.logoUrl;
  return logo ? <img className="ov-panel-logo" src={logo} alt="" /> : null;
}

/**
 * Placement of compact scenes on the 1920×1080 stage (caster layout): anchor corner/edge,
 * offsets inward from that edge (centered anchors shift right by offsetX) and a scale around the anchor.
 */
export function layoutStyle(l: OverlayLayout): CSSProperties {
  const [v, h] = l.anchor.split('-') as ['top' | 'bottom', 'left' | 'center' | 'right'];
  const k = Math.min(150, Math.max(50, l.scale)) / 100;
  const st: CSSProperties = { position: 'absolute', transformOrigin: `${v} ${h}` };
  st[v] = l.offsetY;
  if (h === 'center') {
    st.left = '50%';
    st.transform = `translateX(calc(-50% + ${l.offsetX}px)) scale(${k})`;
  } else {
    st[h] = l.offsetX;
    st.transform = `scale(${k})`;
  }
  return st;
}

// ---------------- Scoreboard ----------------

function Scoreboard(props: SceneProps) {
  const { state, cs, viewTs } = props;
  const m = onAirMatchup(props);
  const lang = cs.lang;
  if (!m) return null;
  const sc = seriesScore(m);
  const { game: gi, half: hi } = currentGameHalf(m);
  const g = m.games[gi];
  const half = g?.halves[hi];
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
              <MetricChip key={d.id} def={d} value={adjustedValue(state.config, half, d, viewTs)} penalty={hookPenalty(state.config, half, d)} running={isTimerRunning(half, d.id)} lang={lang} />
            ))}
        </div>
      </div>
    );
  };

  const layout = cs.layout ?? defaultLayout();
  return (
    <div className={`sb sb-${layout.anchor.startsWith('bottom') ? 'bottom' : 'top'}`} style={layoutStyle(layout)}>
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
        {g?.pickedBy && <div className="sb-pick">{killerPickLabel(state, m, g, lang)}</div>}
        <div className="sb-context">{matchupContext(state, m, lang)}</div>
      </div>
      {teamBlock('b')}
    </div>
  );
}

/** Explains an adjusted hook stage number, e.g. "−0.5 penalty". */
function PenaltyNote({ penalty, lang }: { penalty: HookPenalty | null | undefined; lang: Lang }) {
  return penalty ? <span className="ov-penalty">{tr(lang, 'ov.penalty', { v: formatPenalty(penalty) })}</span> : null;
}

function MetricChip({ def, value, penalty, running, lang }: { def: MetricDef; value: number; penalty: HookPenalty | null; running: boolean; lang: Lang }) {
  return (
    <div className={`sb-metric ${running ? 'running' : ''} ${penalty ? 'penalized' : ''}`}>
      <span className="sb-metric-label">
        {text(def.label, lang)}
        <PenaltyNote penalty={penalty} lang={lang} />
      </span>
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
  return currentGameHalf(m).game;
}

/** Killer of a game and the team that picked it, as far as they are set. */
function killerPickLabel(state: TournamentState, m: Matchup, g: Game, lang: Lang): string {
  const killer = gameKillerName(g, lang);
  if (!g.pickedBy) return killer;
  const team = sideName(state, m, g.pickedBy, lang, tr(lang, 'common.tbd'));
  return killer ? tr(lang, 'ov.killerPickedBy', { killer, team }) : tr(lang, 'ov.pickedBy', { team });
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
      <PanelLogo state={state} />
      <div className="ov-panel-title">
        {tr(lang, 'ov.game', { n: gi + 1 })}
        {[killerPickLabel(state, m, g, lang), gameMapName(g, lang)].filter(Boolean).map((x, i) => (
          <span key={i} className="ov-sub"> · {x}</span>
        ))}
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
                    {creditedSide(h, d) === side && (
                      <>
                        {formatMetric(d, adjustedValue(state.config, h, d, viewTs))}
                        <PenaltyNote penalty={hookPenalty(state.config, h, d)} lang={lang} />
                      </>
                    )}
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
      <PanelLogo state={state} />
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
      <PanelLogo state={state} />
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
                        {d.id === HOOK_METRIC_ID && <PenaltyNote penalty={r.hookPenalty} lang={lang} />}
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
  const title = text(state.stages[sid]?.label, lang);
  if (state.stages[sid]?.kind === 'double_elim') {
    const sec = doubleElimSections(ms);
    if (hasDoubleElimLayout(sec)) return <DoubleElimBracket state={state} cs={cs} title={title} sec={sec} />;
  }
  return (
    <div className="ov-panel br">
      <PanelLogo state={state} />
      <div className="ov-panel-title">{title}</div>
      <div className="br-cols">
        {roundColumns(ms).map((col, i) => (
          <div key={i} className="br-col">
            <div className="br-round">{matchupContext(state, col[0]!, lang)}</div>
            <div className="br-col-items">
              {col.map((m) => (
                <BracketCard key={m.id} state={state} cs={cs} m={m} />
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function BracketCard({ state, cs, m }: { state: TournamentState; cs: CasterState; m: Matchup }) {
  const lang = cs.lang;
  const sc = seriesScore(m);
  return (
    <div className={`br-card ${m.id === cs.matchupId ? 'live' : ''}`}>
      {(['a', 'b'] as const).map((s) => (
        <div key={s} className={`br-slot ${m.declaredWinner === s ? 'win' : m.declaredWinner ? 'lose' : ''}`}>
          <span className="ov-dot" style={{ background: sideColor(state, m, s, '#555') }} />
          <span className="br-name">{sideName(state, m, s, lang, tr(lang, 'common.tbd'))}</span>
          <span className="br-score">{s === 'a' ? sc.a : sc.b}</span>
        </div>
      ))}
    </div>
  );
}

/** Content height (px) shared by the upper and lower sections of a double-elimination overlay. */
const DE_HEIGHT = 870;
/** Per-section chrome: section title + round labels. */
const DE_SECTION_CHROME = 64;

/**
 * Double elimination on one 1920×1080 frame: upper bracket above the lower bracket (same column
 * width), grand final (+ reset) and any other matchups in a column on the right. Card height is
 * shared by both sections and scales with the busiest column, so 8–16 teams stay legible.
 */
function DoubleElimBracket({ state, cs, title, sec }: { state: TournamentState; cs: CasterState; title: string; sec: ReturnType<typeof doubleElimSections> }) {
  const lang = cs.lang;
  const maxCol = (cols: Matchup[][]) => cols.reduce((n, c) => Math.max(n, c.length), 0);
  const u = maxCol(sec.upper);
  const l = maxCol(sec.lower);
  const sections = (u ? 1 : 0) + (l ? 1 : 0);
  const unit = (DE_HEIGHT - sections * DE_SECTION_CHROME) / Math.max(1, u + l);
  const slotH = Math.max(14, Math.min(46, (unit - 10) / 2));
  const style = {
    '--slot-h': `${slotH}px`,
    '--slot-fs': `${Math.round(Math.max(13, Math.min(26, slotH * 0.6)))}px`,
    '--cols': Math.max(sec.upper.length, sec.lower.length, 1),
  } as CSSProperties;
  const part = (label: string, cols: Matchup[][], count: number) =>
    cols.length > 0 && (
      <div className="brde-section" style={{ height: DE_SECTION_CHROME + unit * count }}>
        <div className="brde-title">{label}</div>
        <div className="brde-cols">
          {cols.map((col, i) => (
            <div key={i} className="br-col">
              <div className="br-round">{matchupContext(state, col[0]!, lang)}</div>
              <div className="br-col-items">
                {col.map((m) => (
                  <BracketCard key={m.id} state={state} cs={cs} m={m} />
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  return (
    <div className="ov-panel br brde" style={style}>
      <PanelLogo state={state} />
      <div className="ov-panel-title">{title}</div>
      <div className="brde-body">
        <div className="brde-main">
          {part(tr(lang, 'bracket.upper'), sec.upper, u)}
          {part(tr(lang, 'bracket.lower'), sec.lower, l)}
        </div>
        <div className="brde-side">
          {sec.final.length > 0 && (
            <div className="brde-final">
              <div className="brde-title">{tr(lang, 'bracket.grandFinal')}</div>
              {sec.final.map((m) => (
                <div key={m.id}>
                  <div className="br-round">{matchupContext(state, m, lang)}</div>
                  <BracketCard state={state} cs={cs} m={m} />
                </div>
              ))}
            </div>
          )}
          {sec.other.length > 0 && (
            <div className="brde-other">
              <div className="brde-title">{tr(lang, 'bracket.other')}</div>
              {sec.other.slice(0, 4).map((m) => (
                <BracketCard key={m.id} state={state} cs={cs} m={m} />
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
