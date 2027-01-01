import { parseDoubleElimId } from './generators/doubleElim';
import { metricsFor, type MetricsConfig } from './metrics';
import { addPenalties, applyPenalty, HOOK_METRIC_ID, hookPenalty, round2, type HookPenalty } from './penalties';
import { configForMatchup, configForStage } from './stageRules';
import type { AB, EventConfig, Game, Half, I18nText, Lang, Matchup, MetricDef, TournamentState } from './types';

/** Pick a language variant, falling back to primary. */
export function text(t: I18nText | undefined | null, lang: Lang): string {
  if (!t) return '';
  return (t[lang]?.trim() ? t[lang] : t.primary) ?? '';
}

export const otherSide = (s: AB): AB => (s === 'a' ? 'b' : 'a');

/** Team id occupying a matchup slot: override > fixed team > declared winner/loser of the source matchup. */
export function resolveSlot(state: TournamentState, m: Matchup, side: AB, depth = 0): string | null {
  const ov = m.overrides[side];
  if (ov !== undefined && ov !== null) return ov;
  const slot = side === 'a' ? m.slotA : m.slotB;
  if (slot.kind === 'team') return slot.teamId;
  if (depth > 64) return null;
  const src = state.matchups[slot.matchupId];
  if (!src || !src.declaredWinner) return null;
  const pick = slot.take === 'winner' ? src.declaredWinner : otherSide(src.declaredWinner);
  return resolveSlot(state, src, pick, depth + 1);
}

/** Series score: a tally of staff-declared game winners. Never inferred from metrics. */
export function seriesScore(m: Matchup): { a: number; b: number; draws: number; declared: number } {
  let a = 0;
  let b = 0;
  let draws = 0;
  for (const g of m.games) {
    if (g.declaredWinner === 'a') a++;
    else if (g.declaredWinner === 'b') b++;
    else if (g.declaredWinner === 'draw') draws++;
  }
  return { a, b, draws, declared: a + b + draws };
}

/** The declared games settle the series: the lead is out of reach, or every game is declared. Names no winner. */
export function isSeriesSettled(m: Matchup): boolean {
  const { a, b, declared } = seriesScore(m);
  const remaining = m.games.length - declared;
  return remaining === 0 || Math.abs(a - b) > remaining;
}

/** The declared matchup winner has fewer declared game wins than the other side (e.g. a forfeit, or a misclick). */
export function winnerTrailsSeries(m: Matchup): boolean {
  if (!m.declaredWinner) return false;
  const sc = seriesScore(m);
  return sc[m.declaredWinner] < sc[otherSide(m.declaredWinner)];
}

/** Which matchup side is credited with a metric in a half. */
export function creditedSide(half: Half, metric: MetricDef): AB | null {
  if (!half.killer) return null;
  return metric.side === 'killer' ? half.killer : otherSide(half.killer);
}

/** Metric value as entered (without penalties), including a running stopwatch measured at `viewTs` (the viewer's stream time). */
export function metricValue(half: Half, metric: MetricDef, viewTs?: number): number {
  const base = half.values[metric.id] ?? 0;
  const start = half.timers[metric.id];
  if (start === undefined || viewTs === undefined) return base;
  return Math.min(metric.max, base + Math.max(0, viewTs - start));
}

/** The value that counts: hook stages include the penalties of the half, everything else is as entered. */
export const adjustedValue = (config: Pick<EventConfig, 'mode' | 'hookPenalty'>, half: Half, metric: MetricDef, viewTs?: number): number =>
  applyPenalty(metricValue(half, metric, viewTs), hookPenalty(config, half, metric));

export const isTimerRunning = (half: Half, metricId: string) => half.timers[metricId] !== undefined;

export interface ComparedValue {
  /** null = nothing entered yet (or no killer side set), as opposed to an entered 0. */
  value: number | null;
  running: boolean;
  /** Penalties in this half that concern the metric. Already part of `value`. */
  penalty: HookPenalty | null;
}

export interface ComparedMetric {
  def: MetricDef;
  a: ComparedValue;
  b: ComparedValue;
  /** The side with the larger number and by how much; null while a value is missing or running, or when equal. */
  diff: { side: AB; amount: number } | null;
}

/**
 * Both teams' metrics in one game, side by side. Sides swap killer between halves, so each team is
 * credited with every metric in exactly one half. Larger is not "better": this names no winner.
 */
export function compareGame(config: MetricsConfig & Pick<EventConfig, 'hookPenalty'>, game: Game, viewTs?: number): ComparedMetric[] {
  return metricsFor(config).map((def) => {
    const valueOf = (side: AB): ComparedValue => {
      const half = game.halves.find((h) => creditedSide(h, def) === side);
      const running = !!half && isTimerRunning(half, def.id);
      const penalty = half ? hookPenalty(config, half, def) : null;
      if (!half || (half.values[def.id] === undefined && !running)) return { value: null, running, penalty };
      return { value: adjustedValue(config, half, def, viewTs), running, penalty };
    };
    const a = valueOf('a');
    const b = valueOf('b');
    let diff: ComparedMetric['diff'] = null;
    if (a.value !== null && b.value !== null && !a.running && !b.running) {
      // Times are shown in centiseconds; subtract what is shown so the numbers always add up.
      const shown = (v: number) => (def.kind === 'time' ? Math.floor(v / 10) * 10 : v);
      const d = round2(shown(a.value) - shown(b.value));
      if (d !== 0) diff = { side: d > 0 ? 'a' : 'b', amount: Math.abs(d) };
    }
    return { def, a, b, diff };
  });
}

/** Sum of each metric credited to a side across all games of a matchup, penalties included. */
export function sideTotals(state: TournamentState, m: Matchup, side: AB, viewTs?: number): Record<string, number> {
  const config = configForMatchup(state, m);
  const out: Record<string, number> = {};
  for (const def of metricsFor(config)) {
    let sum = 0;
    for (const g of m.games) for (const h of g.halves) if (creditedSide(h, def) === side) sum += adjustedValue(config, h, def, viewTs);
    out[def.id] = def.id === HOOK_METRIC_ID ? round2(sum) : sum;
  }
  return out;
}

/** Penalties contained in a side's hook stage total of a matchup, or null if there are none. */
export function sideHookPenalty(state: TournamentState, m: Matchup, side: AB): HookPenalty | null {
  const config = configForMatchup(state, m);
  let out: HookPenalty | null = null;
  for (const g of m.games) for (const h of g.halves) if (h.killer === side) out = addPenalties(out, hookPenalty(config, h, { id: HOOK_METRIC_ID }));
  return out;
}

/** "Where" label for a matchup: explicit context, else group label, else stage label. */
export function matchupContext(state: TournamentState, m: Matchup, lang: Lang): string {
  if (m.context) return text(m.context, lang);
  if (m.groupId && state.groups[m.groupId]) return text(state.groups[m.groupId]!.label, lang);
  return text(state.stages[m.stageId]?.label, lang);
}

const DE_PART_ORDER = { upper: 0, lower: 1, grandFinal: 2, reset: 3 } as const;
/** Within a double-elim stage: upper bracket, then lower, then grand final(s). 0 for other matchups. */
const bracketPart = (m: Matchup) => {
  const p = parseDoubleElimId(m.id);
  return p ? DE_PART_ORDER[p.part] : 0;
};

export function sortedMatchups(state: TournamentState, stageId?: string): Matchup[] {
  const stageOrder = (id: string) => state.stages[id]?.order ?? 0;
  return Object.values(state.matchups)
    .filter((m) => !stageId || m.stageId === stageId)
    .sort(
      (x, y) =>
        stageOrder(x.stageId) - stageOrder(y.stageId) ||
        bracketPart(x) - bracketPart(y) ||
        (x.round ?? 0) - (y.round ?? 0) ||
        (x.order ?? 0) - (y.order ?? 0) ||
        x.id.localeCompare(y.id),
    );
}

export const sortedStages = (state: TournamentState) => Object.values(state.stages).sort((a, b) => a.order - b.order);
export const groupsOfStage = (state: TournamentState, stageId: string) =>
  Object.values(state.groups)
    .filter((g) => g.stageId === stageId)
    .sort((a, b) => a.order - b.order);

export interface StandingRow {
  teamId: string;
  played: number;
  wins: number;
  losses: number;
  /**
   * By metric id, for the metrics of {@link groupMetrics}. A missing one is off in the stages of all the
   * team's matchups: show it blank, not as 0.
   */
  totals: Record<string, number>;
  /** Penalties contained in the hook stage total; absent = none. */
  hookPenalty?: HookPenalty;
  rank?: number;
  advances: boolean;
}

/**
 * Group table: counts of declared matchup results and metric sums.
 * Order is the staff-declared rank if any, otherwise the group's team order. The tool does not rank teams.
 */
export function groupStandings(state: TournamentState, groupId: string): StandingRow[] {
  const g = state.groups[groupId];
  if (!g) return [];
  const result = state.results[groupId];
  const zero = Object.fromEntries(metricsFor(configForStage(state, g.stageId)).map((d) => [d.id, 0]));
  const inGroup = new Set<string>();
  const rows = new Map<string, StandingRow>(
    g.teamIds.map((t) => [t, { teamId: t, played: 0, wins: 0, losses: 0, totals: {}, advances: !!result?.advancers?.includes(t) }]),
  );
  for (const m of Object.values(state.matchups)) {
    if (m.groupId !== groupId) continue;
    for (const side of ['a', 'b'] as const) {
      const tid = resolveSlot(state, m, side);
      const row = tid ? rows.get(tid) : undefined;
      if (!row) continue;
      inGroup.add(row.teamId);
      const totals = sideTotals(state, m, side);
      for (const [k, v] of Object.entries(totals)) row.totals[k] = k === HOOK_METRIC_ID ? round2((row.totals[k] ?? 0) + v) : (row.totals[k] ?? 0) + v;
      const penalty = addPenalties(row.hookPenalty ?? null, sideHookPenalty(state, m, side));
      if (penalty) row.hookPenalty = penalty;
      if (m.declaredWinner) {
        row.played++;
        if (m.declaredWinner === side) row.wins++;
        else row.losses++;
      }
    }
  }
  // Teams without a matchup yet start at 0.
  for (const r of rows.values()) if (!inGroup.has(r.teamId)) r.totals = { ...zero };
  const list = [...rows.values()];
  if (result?.ranks?.length) {
    const rank = new Map(result.ranks.map((t, i) => [t, i + 1]));
    for (const r of list) r.rank = rank.get(r.teamId);
    list.sort((x, y) => (x.rank ?? 1e9) - (y.rank ?? 1e9));
  }
  return list;
}

/**
 * The game and half to show as "now": the live marker set by input staff if present; otherwise the
 * first game without a declared winner (else the last game), and its second half once that has data.
 */
export function currentGameHalf(m: Matchup): { game: number; half: 0 | 1; marked: boolean } {
  if (m.live && m.games[m.live.game]) return { ...m.live, marked: true };
  const i = m.games.findIndex((g) => g.declaredWinner === null);
  const game = i >= 0 ? i : Math.max(0, m.games.length - 1);
  const h = m.games[game]?.halves[1];
  const half: 0 | 1 = h && (Object.keys(h.values).length > 0 || Object.keys(h.timers).length > 0) ? 1 : 0;
  return { game, half, marked: false };
}

/** Why {@link suggestedGameHalf} picked its game and half. */
export type GameHalfReason = 'onAir' | 'notStarted' | 'firstOpen' | 'allDecided';

/**
 * {@link currentGameHalf} with the reason it was picked, for screens that pre-select it as a
 * suggestion staff can see and change: the on-air marker; else nothing recorded yet (game 1, half 1);
 * else every game has a declared winner (the last game); else the first game without a winner.
 */
export function suggestedGameHalf(m: Matchup): { game: number; half: 0 | 1; reason: GameHalfReason } {
  const { game, half, marked } = currentGameHalf(m);
  const reason: GameHalfReason = marked
    ? 'onAir'
    : !hasMatchData(m)
      ? 'notStarted'
      : m.games.length > 0 && m.games.every((g) => g.declaredWinner !== null)
        ? 'allDecided'
        : 'firstOpen';
  return { game, half, reason };
}

/**
 * The matchup's number for staff labels ("Matchup N"), 1-based. A matchup with a round and no explicit
 * context (round robin, whose `order` counts across the whole group) is numbered within its round of
 * its stage and group; any other uses `order + 1`, the number bracket labels use. Undefined when the
 * matchup has neither.
 */
export function matchupNumber(state: TournamentState, m: Matchup): number | undefined {
  if (m.round === undefined || m.context) return m.order !== undefined ? m.order + 1 : undefined;
  const same = Object.values(state.matchups)
    .filter((x) => x.stageId === m.stageId && (x.groupId ?? '') === (m.groupId ?? '') && x.round === m.round && !x.context)
    .sort((x, y) => (x.order ?? 0) - (y.order ?? 0) || x.id.localeCompare(y.id));
  const i = same.findIndex((x) => x.id === m.id);
  return i >= 0 ? i + 1 : undefined;
}

/** Metrics, timers or penalties of a half. The killer side doesn't count: it is usually planned before the game. */
const hasHalfData = (h: Half) => Object.keys(h.values).length > 0 || Object.keys(h.timers).length > 0 || !!h.penalties;

/** Matchups that look in progress: some data entered and no declared winner. */
export function isInProgress(m: Matchup): boolean {
  if (m.declaredWinner) return false;
  return m.games.some((g) => g.halves.some(hasHalfData));
}

/** Anything recorded from play in one game: metrics, timers, penalties or a declared winner. Planned picks and killer sides don't count. */
/** Both halves of a game are locked, so its killer/map pick is locked too. */
export const isGameLocked = (g: Game): boolean => g.halves.every((h) => h.locked);

export function hasGameData(g: Game): boolean {
  return g.declaredWinner !== null || g.halves.some(hasHalfData);
}

/** Anything recorded from play: metrics, timers, penalties, a live marker or declared winners. Planned picks and killer sides don't count. */
export function hasMatchData(m: Matchup): boolean {
  return m.declaredWinner !== null || !!m.live || m.games.some(hasGameData);
}

/**
 * Matchups with recorded data whose known teams differ between two states, e.g. before and after
 * changing the winner of a matchup that feeds them. Filling a TBD slot is not a change.
 */
export function retargetedMatchups(before: TournamentState, after: TournamentState): Matchup[] {
  return sortedMatchups(before).filter((m) => {
    const next = after.matchups[m.id];
    if (!next || !hasMatchData(m)) return false;
    return (['a', 'b'] as const).some((side) => {
      const was = resolveSlot(before, m, side);
      return was !== null && was !== resolveSlot(after, next, side);
    });
  });
}

/** What a table or bracket scene is about: an explicit stage or group, else those of the matchup. */
export interface SceneFocus {
  matchupId: string | null;
  focusId: string | null;
}

export function focusGroupIds(state: TournamentState, { matchupId, focusId: f }: SceneFocus): string[] {
  if (f && state.groups[f]) return [f];
  if (f && state.stages[f]) return groupsOfStage(state, f).map((g) => g.id);
  const m = matchupId ? state.matchups[matchupId] : undefined;
  if (m?.groupId && state.groups[m.groupId]) return [m.groupId];
  return [];
}

export function focusStageId(state: TournamentState, { matchupId, focusId: f }: SceneFocus): string | null {
  if (f && state.stages[f]) return f;
  if (f && state.groups[f]) return state.groups[f]!.stageId;
  const m = matchupId ? state.matchups[matchupId] : undefined;
  return m?.stageId ?? null;
}
