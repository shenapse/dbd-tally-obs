// Ready-to-show data for custom overlays (GET /overlay and the WebSocket view 'overlay').
// Everything is computed from the state the reader may see, so it is as delay-safe as /snapshot.

import { z } from 'zod';
import type { CasterState, OverlayLayout, SceneId } from './delay';
import { metricsFor } from './metrics';
import { formatPenalty, HOOK_METRIC_ID, hookPenalty } from './penalties';
import { gameKillerName, gameMapName } from './pools';
import { IdSchema } from './schema';
import {
  adjustedValue,
  creditedSide,
  currentGameHalf,
  focusGroupIds,
  focusStageId,
  groupStandings,
  isTimerRunning,
  matchupContext,
  metricValue,
  resolveSlot,
  seriesScore,
  sortedMatchups,
  text,
} from './selectors';
import type { AB, GameWinner, Half, Lang, Matchup, MetricDef, Mode, Side, StageKind, TournamentState } from './types';

/** What an overlay asks for (query parameters of GET /overlay, or fields of the WebSocket auth message). */
export const OverlaySelectionSchema = z.object({
  /** Language of all names and labels. Default: the caster's, else `en`. */
  lang: z.enum(['en', 'ja']).optional(),
  /** Matchup to show. Default: the one the caster selected. */
  matchup: IdSchema.optional(),
  /** Stage or group for `groups` and `stage`. Default: the caster's, else those of the matchup. */
  focus: IdSchema.optional(),
});
export type OverlaySelection = z.infer<typeof OverlaySelectionSchema>;

export interface OverlayMetric {
  id: string;
  label: string;
  /** count: a number; time: milliseconds. */
  kind: MetricDef['kind'];
  /** The value to show, hook stage penalties included. */
  value: number;
  max: number;
  /** A stopwatch that is running for the viewer: add the time since this message arrived (up to `max`). */
  ticking: boolean;
  /** Penalty contained in `value`, e.g. "−0.5"; null = none. */
  penalty: string | null;
}

export interface OverlayTeam {
  /** null while the slot is undecided; `name` is then null too. */
  id: string | null;
  name: string | null;
  short: string | null;
  color: string | null;
  logoUrl: string | null;
}

export interface OverlaySide extends OverlayTeam {
  players: string[];
  /** Sets won, from staff declarations. */
  score: number;
  /** In the current half; null = killer side not set. */
  role: Side | null;
  /** The team's metrics in the current half. */
  metrics: OverlayMetric[];
}

export interface OverlayHalf {
  number: 1 | 2;
  killer: AB | null;
  /** Per side; empty while the killer side is not set. */
  a: OverlayMetric[];
  b: OverlayMetric[];
}

export interface OverlayGame {
  number: number;
  /** Names, or null if not set. */
  killer: string | null;
  map: string | null;
  pickedBy: AB | null;
  winner: GameWinner;
  halves: [OverlayHalf, OverlayHalf];
}

export interface OverlayMatchup {
  id: string;
  /** e.g. "Semi-final" or the group name. */
  context: string;
  bestOf: number;
  a: OverlaySide;
  b: OverlaySide;
  winner: AB | null;
  /** The set (1-based) and half being played; `marked` = staff marked it on air, otherwise derived. */
  current: { game: number; half: 1 | 2; marked: boolean };
  games: OverlayGame[];
}

/** One line of the matchup list: for brackets, schedules, and finding matchup ids. */
export interface OverlayMatchupSummary {
  id: string;
  stageId: string;
  groupId: string | null;
  round: number | null;
  context: string;
  a: OverlayTeam & { score: number };
  b: OverlayTeam & { score: number };
  winner: AB | null;
}

export interface OverlayGroupRow extends OverlayTeam {
  /** Declared by staff; null = not declared. */
  rank: number | null;
  advances: boolean;
  played: number;
  wins: number;
  losses: number;
  totals: OverlayMetric[];
}

export interface OverlayData {
  /** Last log entry contained in this data. */
  cursor: number;
  /** Stream time (server ms) the values are computed for. */
  viewTs: number;
  delayMs: number;
  lang: Lang;
  /** What the caster selected; null for readers that are not a caster's (API keys). */
  caster: { scene: SceneId; visible: boolean; hold: boolean; layout: OverlayLayout } | null;
  event: { name: string; mode: Mode; rehearsal: boolean; primary: string; accent: string; logoUrl: string | null };
  matchup: OverlayMatchup | null;
  /** The stage in focus (for a bracket: the entries of `matchups` with its id). */
  stage: { id: string; kind: StageKind; label: string } | null;
  /** Tables of the groups in focus. */
  groups: { id: string; label: string; rows: OverlayGroupRow[] }[];
  /** All matchups of the event, in order. */
  matchups: OverlayMatchupSummary[];
}

export interface OverlayViewer {
  cursor: number;
  delayMs: number;
  /** Server clock (ms). */
  now: number;
  caster?: CasterState | null;
}

export function overlayData(state: TournamentState, viewer: OverlayViewer, sel: OverlaySelection = {}): OverlayData {
  const cs = viewer.caster ?? null;
  const lang = sel.lang ?? cs?.lang ?? 'en';
  const hold = cs?.mode === 'hold';
  // On hold the view is frozen at the last visible entry, like the built-in overlay.
  const viewTs = hold ? state.cursorTs : Math.max(state.cursorTs, viewer.now - viewer.delayMs);
  const matchupId = sel.matchup ?? cs?.matchupId ?? null;
  const focus = { matchupId, focusId: sel.focus ?? cs?.focusId ?? null };
  const defs = metricsFor(state.config);
  const { theme } = state.config;

  const team = (id: string | null): OverlayTeam => {
    const t = id ? state.teams[id] : undefined;
    return { id: id ?? null, name: t ? text(t.name, lang) : id, short: t?.short ?? id, color: t?.color ?? null, logoUrl: t?.logoUrl ?? null };
  };
  const base = (def: MetricDef) => ({ id: def.id, label: text(def.label, lang), kind: def.kind, max: def.max });
  const sideMetrics = (half: Half, side: AB): OverlayMetric[] =>
    defs
      .filter((d) => creditedSide(half, d) === side)
      .map((d) => {
        const penalty = hookPenalty(state.config, half, d);
        return {
          ...base(d),
          value: adjustedValue(state.config, half, d, viewTs),
          ticking: !hold && isTimerRunning(half, d.id) && metricValue(half, d, viewTs) < d.max,
          penalty: penalty ? formatPenalty(penalty) : null,
        };
      });

  const detail = (m: Matchup): OverlayMatchup => {
    const score = seriesScore(m);
    const cur = currentGameHalf(m);
    const half = m.games[cur.game]?.halves[cur.half];
    const side = (s: AB): OverlaySide => {
      const id = resolveSlot(state, m, s);
      return {
        ...team(id),
        players: (id ? (state.teams[id]?.players ?? []) : []).map((p) => text(p, lang)),
        score: score[s],
        role: half?.killer ? (half.killer === s ? 'killer' : 'survivor') : null,
        metrics: half ? sideMetrics(half, s) : [],
      };
    };
    const halfOf = (h: Half, i: 0 | 1): OverlayHalf => ({ number: i === 0 ? 1 : 2, killer: h.killer, a: sideMetrics(h, 'a'), b: sideMetrics(h, 'b') });
    return {
      id: m.id,
      context: matchupContext(state, m, lang),
      bestOf: m.bestOf,
      a: side('a'),
      b: side('b'),
      winner: m.declaredWinner,
      current: { game: cur.game + 1, half: cur.half === 0 ? 1 : 2, marked: cur.marked },
      games: m.games.map((g, i) => ({
        number: i + 1,
        killer: gameKillerName(g, lang) || null,
        map: gameMapName(g, lang) || null,
        pickedBy: g.pickedBy,
        winner: g.declaredWinner,
        halves: [halfOf(g.halves[0], 0), halfOf(g.halves[1], 1)],
      })),
    };
  };

  const matchup = matchupId ? state.matchups[matchupId] : undefined;
  const stageId = focusStageId(state, focus);
  const stage = stageId ? state.stages[stageId] : undefined;
  return {
    cursor: viewer.cursor,
    viewTs,
    delayMs: viewer.delayMs,
    lang,
    caster: cs ? { scene: cs.scene, visible: cs.visible, hold, layout: cs.layout } : null,
    event: {
      name: text(state.config.name, lang),
      mode: state.config.mode,
      rehearsal: !!state.config.sandbox,
      primary: theme.primary,
      accent: theme.accent,
      logoUrl: theme.logoUrl ?? null,
    },
    matchup: matchup ? detail(matchup) : null,
    stage: stage ? { id: stage.id, kind: stage.kind, label: text(stage.label, lang) } : null,
    groups: focusGroupIds(state, focus).map((id) => ({
      id,
      label: text(state.groups[id]!.label, lang),
      rows: groupStandings(state, id).map((r) => ({
        ...team(r.teamId),
        rank: r.rank ?? null,
        advances: r.advances,
        played: r.played,
        wins: r.wins,
        losses: r.losses,
        totals: defs.map((d) => ({
          ...base(d),
          value: r.totals[d.id] ?? 0,
          ticking: false,
          penalty: d.id === HOOK_METRIC_ID && r.hookPenalty ? formatPenalty(r.hookPenalty) : null,
        })),
      })),
    })),
    matchups: sortedMatchups(state).map((m) => {
      const score = seriesScore(m);
      const side = (s: AB) => ({ ...team(resolveSlot(state, m, s)), score: score[s] });
      return {
        id: m.id,
        stageId: m.stageId,
        groupId: m.groupId ?? null,
        round: m.round ?? null,
        context: matchupContext(state, m, lang),
        a: side('a'),
        b: side('b'),
        winner: m.declaredWinner,
      };
    }),
  };
}
