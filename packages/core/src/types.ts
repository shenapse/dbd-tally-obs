// Domain model shared by the worker, the web app and external API consumers.
// The tool stores facts and staff declarations; it never decides winners.

export type Lang = 'en' | 'ja';
export const LANGS: readonly Lang[] = ['en', 'ja'];

/** Display text with optional per-language variants. */
export interface I18nText {
  primary: string;
  en?: string;
  ja?: string;
}

export type Mode = '1v4' | '1v1';
export type Side = 'killer' | 'survivor';
/** Matchup side. Slot A / slot B. */
export type AB = 'a' | 'b';

export interface MetricDef {
  id: string;
  label: I18nText;
  /** count: integer tally; time: milliseconds, has a stopwatch. */
  kind: 'count' | 'time';
  /** Which team in a half is credited with this metric. */
  side: Side;
  min: number;
  max: number;
  builtin?: boolean;
}

/** A map in the organizer's optional map pool. */
export interface MapDef {
  id: string;
  name: I18nText;
}

/** A killer (character) in the organizer's optional killer pool. */
export interface KillerDef {
  id: string;
  name: I18nText;
  /** Maps this killer may be played on. Omitted = any map in the pool. */
  mapIds?: string[];
}

export interface Theme {
  primary: string;
  accent: string;
  logoUrl?: string;
}

/** Hook stage penalties for rule violations (1v4 only). */
export interface HookPenaltyConfig {
  enabled: boolean;
  /** Step of the − / + buttons. Staff may still type another amount; changing it keeps penalties already entered. */
  unit: number;
}

export interface EventConfig {
  name: I18nText;
  mode: Mode;
  customMetrics: MetricDef[];
  /** Killer pool; empty = not configured. */
  killers: KillerDef[];
  /** Map pool; empty = not configured. */
  maps: MapDef[];
  /** Event rule: the team that picks the killer of a game plays killer in its first half. */
  pickerPlaysKillerFirst: boolean;
  hookPenalty: HookPenaltyConfig;
  /**
   * 1v4: check that hook stages and fresh hooks can happen together when a set winner is declared:
   * ceil(hookStages / 3) <= freshHooks. Off for rules that give hook stages without a hook (mori,
   * bleed-out, disconnect). freshHooks <= hookStages is checked either way.
   */
  hookStatsCheck: boolean;
  defaultBestOf: number;
  theme: Theme;
  sandbox: boolean;
}

export interface Team {
  id: string;
  name: I18nText;
  short: string;
  color: string;
  logoUrl?: string;
  players?: I18nText[];
}

export type StageKind = 'groups' | 'single_elim' | 'double_elim' | 'custom';

export interface Stage {
  id: string;
  kind: StageKind;
  label: I18nText;
  order: number;
  bestOf: number;
}

export interface Group {
  id: string;
  stageId: string;
  label: I18nText;
  order: number;
  teamIds: string[];
}

export type Slot =
  | { kind: 'team'; teamId: string | null }
  | { kind: 'from'; matchupId: string; take: 'winner' | 'loser' };

/** Matchup fields set by operators (no results). */
export interface MatchupConfig {
  id: string;
  stageId: string;
  groupId?: string;
  /** "Where": context label, e.g. "Semi-final". Defaults from stage/group. */
  context?: I18nText;
  /** Bracket round index (0-based) for bracket layout; optional. */
  round?: number;
  order?: number;
  /** ISO 8601 date-time, optional. */
  scheduledAt?: string;
  bestOf: number;
  slotA: Slot;
  slotB: Slot;
}

export interface Half {
  /** Which matchup side plays killer in this half. Usually planned before the game, so it is not a sign of play. */
  killer: AB | null;
  values: Record<string, number>;
  /** Running stopwatches: metric id → server ts (ms) the timer started. */
  timers: Record<string, number>;
  /** Hook stage penalty per side that broke a rule, as a positive amount. Not included in `values`; absent = none. */
  penalties?: Partial<Record<Side, number>>;
  /** Locked by staff: stats, killer side and penalties can't change until unlocked. Absent = unlocked. */
  locked?: boolean;
}

export type GameWinner = AB | 'draw' | null;

/** A pool entry picked by staff. The name follows renames, and is kept if the entry later leaves the pool. */
export interface PoolPick {
  id: string;
  name: I18nText;
}

export interface Game {
  /** Map name: the primary name of `mapPick`, or free text from logs older than map pools. */
  map: string;
  /** Killer character both sides play in this game (not to be confused with `Half.killer`, the side). */
  killerPick: PoolPick | null;
  mapPick: PoolPick | null;
  /** Side whose team picked the killer character; null = not set. */
  pickedBy: AB | null;
  halves: [Half, Half];
  declaredWinner: GameWinner;
}

export interface Matchup extends MatchupConfig {
  overrides: { a?: string | null; b?: string | null };
  games: Game[];
  declaredWinner: AB | null;
  /** The half being played now, as marked by input staff (null = not marked). */
  live: { game: number; half: 0 | 1 } | null;
}

export interface StageResult {
  ranks?: string[];
  advancers?: string[];
}

/** The smallest scope a generated text needs: a half, a game, or the matchup as a whole. */
export type TextLevel = 'half' | 'game' | 'matchup';
export const TEXT_LEVELS: readonly TextLevel[] = ['matchup', 'game', 'half'];

/** One language of a text format: templates with {placeholders} plus how lists are written. */
export interface TextFormatLang {
  /** Template; literal newlines and separators, [[optional parts]]. */
  full: string;
  /** Used instead of `full` when that is over the max-characters limit. */
  short?: string;
  /** One stat in {killerStats} etc.: placeholders {label}, {value}, {penalty}. */
  statItem: string;
  statSep: string;
  /** Stat item / separator in the short template; fall back to statItem / statSep. */
  shortStatItem?: string;
  shortStatSep?: string;
  /** Between players in {rosterA} / {rosterB}. */
  playerSep: string;
  /** One game in {games}; an item that comes out empty is left out. */
  gameItem: string;
  gameSep: string;
}

/** A staff-defined copy-paste text. A missing language falls back to the other one. */
export interface TextFormat {
  id: string;
  name: I18nText;
  level: TextLevel;
  en?: TextFormatLang;
  ja?: TextFormatLang;
}

export interface TournamentState {
  config: EventConfig;
  /** Stream-audience text formats; null = the built-in defaults. */
  audienceFormats: TextFormat[] | null;
  teams: Record<string, Team>;
  stages: Record<string, Stage>;
  groups: Record<string, Group>;
  matchups: Record<string, Matchup>;
  /** Keyed by groupId if declared for a group, else stageId. */
  results: Record<string, StageResult>;
  /** seq of the last applied (visible) log entry. */
  cursor: number;
  /** ts of the last applied log entry (ms). */
  cursorTs: number;
}

export interface HalfRef {
  matchupId: string;
  game: number;
  half: 0 | 1;
}

export type Role = 'organizer' | 'operator' | 'inputter' | 'caster' | 'api';
export const ROLES: readonly Role[] = ['organizer', 'operator', 'inputter', 'caster', 'api'];
export const STAFF_ROLES: readonly Role[] = ['organizer', 'operator', 'inputter'];
export const isStaff = (r: Role) => STAFF_ROLES.includes(r);
