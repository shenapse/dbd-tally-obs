// Copy-paste text for people outside the tool, by audience (not by platform):
//  - participants: matchup calls (who plays, when, where, which side), using private staff notes;
//  - stream audience: half / set / matchup results (sets are `games` in code).
// Staff define each text's exact wording as a template (see textTemplate.ts); the built-in
// defaults below are used until they do. Winners appear only when staff declared them.

import type { PrivateEventInfo, PrivateMatchupInfo } from './api';
import { formatMs, metricsFor } from './metrics';
import { addPenalties, formatPenalty, hookPenalty, round2, type HookPenalty } from './penalties';
import { gameKillerName, gameMapName } from './pools';
import { adjustedValue, creditedSide, matchupContext, resolveSlot, seriesScore, text } from './selectors';
import { allMetrics, configForMatchup } from './stageRules';
import { renderItem, renderTemplate, type TemplateVars } from './textTemplate';
import type { AB, Lang, Matchup, MetricDef, TextFormat, TextFormatLang, TextLevel, TournamentState } from './types';

export interface GeneratedText {
  /** Full wording. */
  text: string;
  /** Shorter variant for chats with tight limits (same as `text` if the format has none). */
  compact: string;
}

/** Length in characters as users count them (code points). */
export const charCount = (s: string) => [...s].length;

/** Pick `text` if it fits in `maxChars`, else `compact` (which may still exceed it). */
export function fitText(g: GeneratedText, maxChars?: number): string {
  if (!maxChars || charCount(g.text) <= maxChars) return g.text;
  return g.compact;
}

export type TextAudience = 'participant' | 'audience';

// ---------------- placeholders ----------------

export interface PlaceholderInfo {
  name: string;
  /** Smallest scope at which it has a value. */
  level: TextLevel;
  /** Flags print nothing; they keep or drop their [[ ]] part. */
  flag?: boolean;
  /** Set for per-metric placeholders. */
  metric?: MetricDef;
  /** The metric is off for the event but on in some stage; empty in matchups of the other stages. */
  stageOnly?: boolean;
  /** Participant texts only (private notes). */
  participantOnly?: boolean;
}

const P = (name: string, level: TextLevel, extra: Partial<PlaceholderInfo> = {}): PlaceholderInfo => ({ name, level, ...extra });

const FIXED_PLACEHOLDERS: PlaceholderInfo[] = [
  P('event', 'matchup'),
  P('context', 'matchup'),
  P('teamA', 'matchup'),
  P('teamB', 'matchup'),
  P('shortA', 'matchup'),
  P('shortB', 'matchup'),
  P('scoreA', 'matchup'),
  P('scoreB', 'matchup'),
  P('bestOf', 'matchup'),
  P('matchupWinner', 'matchup'),
  P('ifNoMatchupWinner', 'matchup', { flag: true }),
  P('rosterA', 'matchup'),
  P('rosterB', 'matchup'),
  P('games', 'matchup'),
  P('ifNoGame', 'matchup', { flag: true }),
  P('ifNoHalf', 'matchup', { flag: true }),
  P('startTime', 'matchup', { participantOnly: true }),
  P('lobby', 'matchup', { participantOnly: true }),
  P('note', 'matchup', { participantOnly: true }),
  P('footer', 'matchup', { participantOnly: true }),
  P('game', 'game'),
  P('killer', 'game'),
  P('map', 'game'),
  P('pickedBy', 'game'),
  P('killerFirst', 'game'),
  P('killerSecond', 'game'),
  P('gameWinner', 'game'),
  P('ifDraw', 'game', { flag: true }),
  P('ifNoWinner', 'game', { flag: true }),
  P('ifNoKiller', 'game', { flag: true }),
  P('statsA', 'game'),
  P('statsB', 'game'),
  P('half', 'half'),
  P('halfOrdinal', 'half'),
  P('killerTeam', 'half'),
  P('survivorTeam', 'half'),
  P('killerStats', 'half'),
  P('survivorStats', 'half'),
];

/** Placeholders inside a stat item ({statItem}) and a game item ({gameItem}). */
export const STAT_ITEM_PLACEHOLDERS = ['label', 'value', 'penalty'] as const;
export const GAME_ITEM_PLACEHOLDERS = ['game', 'killerFirst', 'killerSecond', 'killer', 'map', 'pickedBy', 'gameWinner', 'ifDraw', 'ifNoWinner', 'ifNoKiller'] as const;

/** Every placeholder a template may use, with per-metric ones for the metrics of the event and all its stages (A./B. per game, K./S. per half). */
export function placeholderCatalog(state: Pick<TournamentState, 'config' | 'stages'>, audience: TextAudience): PlaceholderInfo[] {
  const eventIds = new Set(metricsFor(state.config).map((m) => m.id));
  const metrics = allMetrics(state).map((metric) => ({ id: metric.id, extra: { metric, ...(!eventIds.has(metric.id) && { stageOnly: true }) } }));
  return [
    ...FIXED_PLACEHOLDERS.filter((p) => audience === 'participant' || !p.participantOnly),
    ...metrics.flatMap((m) => [P(`A.${m.id}`, 'game', m.extra), P(`B.${m.id}`, 'game', m.extra)]),
    ...metrics.flatMap((m) => [P(`K.${m.id}`, 'half', m.extra), P(`S.${m.id}`, 'half', m.extra)]),
  ];
}

// ---------------- built-in defaults ----------------

const EN_LISTS = { statItem: '{label}: {value}[[ [{penalty} penalty]]]', statSep: ' / ', shortStatItem: '{value}[[[{penalty} pen.]]]', shortStatSep: '/', playerSep: ', ' };
const JA_LISTS = { statItem: '{label}：{value}[[［ペナルティ{penalty}］]]', statSep: '／', shortStatItem: '{value}[[[ペナ{penalty}]]]', shortStatSep: '/', playerSep: '、' };
const EN_GAMES = { gameItem: '[[{ifNoWinner}Set {game}: {killerFirst} plays killer in the 1st half]]', gameSep: '\n' };
const JA_GAMES = { gameItem: '[[{ifNoWinner}第{game}セット：{killerFirst}が第1試合のキラー側を担当します]]', gameSep: '\n' };

export const DEFAULT_AUDIENCE_FORMATS: readonly TextFormat[] = [
  {
    id: 'half',
    name: { primary: 'Half result', ja: '試合の結果' },
    level: 'half',
    en: {
      full:
        '[[[{context}] ]]Set {game} · {halfOrdinal} half result | [[Killer pick: {killer}[[ (picked by {pickedBy})]] | ]][[{ifNoKiller}Killer picked by: {pickedBy} | ]]' +
        'Killer: {killerTeam}[[ ({killerStats})]] | Survivors: {survivorTeam}[[ ({survivorStats})]]',
      short: '[[[{context}] ]]S{game} H{half} | {killerTeam}(K) {killerStats} | {survivorTeam}(S) {survivorStats}',
      ...EN_LISTS,
      ...EN_GAMES,
    },
    ja: {
      full:
        '[[【{context}】]]第{game}セット・第{half}試合の結果｜[[使用キラー：{killer}[[（{pickedBy}が選択）]]｜]][[{ifNoKiller}キラーを選んだチーム：{pickedBy}｜]]' +
        'キラー側：{killerTeam}[[（{killerStats}）]]｜サバイバー側：{survivorTeam}[[（{survivorStats}）]]',
      short: '[[【{context}】]]第{game}セット・第{half}試合｜{killerTeam}(K) {killerStats}｜{survivorTeam}(S) {survivorStats}',
      ...JA_LISTS,
      ...JA_GAMES,
    },
  },
  {
    id: 'game',
    name: { primary: 'Set result', ja: 'セットの結果' },
    level: 'game',
    en: {
      full:
        '[[[{context}] ]]Set {game} result | [[Killer pick: {killer}[[ (picked by {pickedBy})]] | ]][[{ifNoKiller}Killer picked by: {pickedBy} | ]]' +
        '{teamA}[[: {statsA}]] | {teamB}[[: {statsB}]] | [[{gameWinner} wins the set | ]][[{ifDraw}Draw | ]]Matchup {scoreA}–{scoreB}',
      short: '[[[{context}] ]]S{game} | {teamA}[[={statsA}]] | {teamB}[[={statsB}]][[ | {gameWinner} wins]][[ | {ifDraw}Draw]]',
      ...EN_LISTS,
      ...EN_GAMES,
    },
    ja: {
      full:
        '[[【{context}】]]第{game}セットの結果｜[[使用キラー：{killer}[[（{pickedBy}が選択）]]｜]][[{ifNoKiller}キラーを選んだチーム：{pickedBy}｜]]' +
        '{teamA}[[（{statsA}）]]｜{teamB}[[（{statsB}）]]｜[[{gameWinner}の勝利｜]][[{ifDraw}引き分け｜]]通算 {teamA} {scoreA}-{scoreB} {teamB}',
      short: '[[【{context}】]]第{game}セット｜{teamA}[[={statsA}]]｜{teamB}[[={statsB}]][[｜{gameWinner}の勝利]][[｜{ifDraw}引き分け]]',
      ...JA_LISTS,
      ...JA_GAMES,
    },
  },
  {
    id: 'matchup',
    name: { primary: 'Matchup result', ja: '対戦結果' },
    level: 'matchup',
    en: {
      full: '[[[{context}] ]]{teamA} {scoreA}–{scoreB} {teamB}[[ | {matchupWinner} wins the matchup!]]',
      short: '[[[{context}] ]]{teamA} {scoreA}–{scoreB} {teamB}[[ | {matchupWinner} wins]]',
      ...EN_LISTS,
      ...EN_GAMES,
    },
    ja: {
      full: '[[【{context}】]]{teamA} {scoreA}-{scoreB} {teamB}[[｜{matchupWinner}の勝利！]]',
      ...JA_LISTS,
      ...JA_GAMES,
    },
  },
];

export const DEFAULT_PARTICIPANT_FORMATS: readonly TextFormat[] = [
  {
    id: 'call',
    name: { primary: 'Matchup call', ja: '対戦案内' },
    level: 'matchup',
    en: {
      full: [
        '[{event} | Matchup call][[ {context}]]',
        '{teamA} vs {teamB}',
        '[[Set {game}[[ · {halfOrdinal} half]]',
        ']][[Killer: {killer}',
        ']][[Map: {map}',
        ']][[{ifNoHalf}{killerFirst} plays killer in the 1st half',
        ']][[Killer: {killerTeam} / Survivors: {survivorTeam}',
        ']][[{ifNoGame}{games}',
        ']][[Start: {startTime}',
        ']][[Lobby: {lobby}',
        ']][[',
        '{note}',
        ']][[',
        '{footer}]]',
      ].join('\n'),
      ...EN_LISTS,
      ...EN_GAMES,
    },
    ja: {
      full: [
        '【{event}｜対戦案内】{context}',
        '{teamA} vs {teamB}',
        '[[第{game}セット[[・第{half}試合]]',
        ']][[{ifNoHalf}{killerFirst}が第1試合のキラー側を担当します',
        ']][[キラー側：{killerTeam}／サバイバー側：{survivorTeam}',
        ']][[使用キラー：{killer}',
        ']][[マップ：{map}',
        ']][[{ifNoGame}{games}',
        ']][[開始予定：{startTime}',
        ']][[ロビー：{lobby}',
        ']][[{teamA}：{rosterA}',
        ']][[{teamB}：{rosterB}',
        ']][[',
        '{note}',
        ']][[',
        '{footer}]]',
      ].join('\n'),
      ...JA_LISTS,
      ...JA_GAMES,
    },
  },
];

export const defaultFormats = (audience: TextAudience): readonly TextFormat[] =>
  audience === 'audience' ? DEFAULT_AUDIENCE_FORMATS : DEFAULT_PARTICIPANT_FORMATS;

/** The formats in effect: the event's own, else the built-in defaults. */
export function audienceFormats(state: TournamentState): readonly TextFormat[] {
  return state.audienceFormats ?? DEFAULT_AUDIENCE_FORMATS;
}
export function participantFormats(privateEvent: PrivateEventInfo | undefined | null): readonly TextFormat[] {
  return privateEvent?.participantFormats ?? DEFAULT_PARTICIPANT_FORMATS;
}

/** The format's wording for `lang`, falling back to the other language. */
export const formatLang = (f: TextFormat, lang: Lang): TextFormatLang | undefined => f[lang] ?? f[lang === 'en' ? 'ja' : 'en'];

// ---------------- values ----------------

const TBD = { en: 'TBD', ja: '未定' } as const;
/** `{halfOrdinal}`: the half in English ordinal form, for wording such as "1st half". */
const HALF_ORDINAL = ['1st', '2nd'] as const;

function teamName(state: TournamentState, m: Matchup, side: AB, lang: Lang): string {
  const id = resolveSlot(state, m, side);
  const t = id ? state.teams[id] : undefined;
  return t ? text(t.name, lang).replace(/\s+/g, ' ').trim() : TBD[lang];
}

const fmtValue = (def: MetricDef, v: number, lang: Lang) =>
  def.kind === 'time' ? formatMs(v) : v.toLocaleString(lang === 'ja' ? 'ja-JP' : 'en-US').replace('-', '−');

/** A metric, its value (penalties included) and the penalties in it. */
type Credit = [MetricDef, number, HookPenalty | null];

/** Metrics credited to `side` in the given halves. */
function credited(state: TournamentState, m: Matchup, side: AB, halves: { game: number; half: 0 | 1 }[], viewTs?: number) {
  const config = configForMatchup(state, m);
  const out: Credit[] = [];
  for (const def of metricsFor(config)) {
    let sum = 0;
    let any = false;
    let penalty: HookPenalty | null = null;
    for (const { game, half } of halves) {
      const h = m.games[game]?.halves[half];
      if (h && creditedSide(h, def) === side) {
        sum += adjustedValue(config, h, def, viewTs);
        penalty = addPenalties(penalty, hookPenalty(config, h, def));
        any = true;
      }
    }
    if (any) out.push([def, penalty ? round2(sum) : sum, penalty]);
  }
  return out;
}

export interface TextScopeRef {
  matchupId: string;
  /** 0-based; omitted/null = the matchup as a whole. */
  game?: number | null;
  /** Omitted/null = the game as a whole. */
  half?: 0 | 1 | null;
}

export interface TextValueOptions {
  /** Evaluates running timers. */
  viewTs?: number;
  /** Participant texts only. */
  privateEvent?: PrivateEventInfo;
  privateMatchup?: PrivateMatchupInfo;
}

const trimmed = (s: string | undefined) => s?.trim() ?? '';

/** Placeholder values for one scope; `short` picks the short stat item / separator. */
export function textVars(
  state: TournamentState,
  scope: TextScopeRef,
  lang: Lang,
  lists: TextFormatLang,
  audience: TextAudience,
  opts: TextValueOptions = {},
  short = false,
): Record<string, string | boolean> | null {
  const m = state.matchups[scope.matchupId];
  if (!m) return null;
  const v: Record<string, string | boolean> = {};
  const names = { a: teamName(state, m, 'a', lang), b: teamName(state, m, 'b', lang) };
  const side = (s: AB | null | undefined) => (s ? names[s] : '');
  const statItem = short ? (lists.shortStatItem ?? lists.statItem) : lists.statItem;
  const statSep = short ? (lists.shortStatSep ?? lists.statSep) : lists.statSep;
  const stats = (cs: Credit[]) =>
    cs
      .map(([d, val, p]) => renderItem(statItem, { label: text(d.label, lang), value: fmtValue(d, val, lang), penalty: p ? formatPenalty(p) : '' }))
      .filter(Boolean)
      .join(statSep);
  // Also metrics that are off in this matchup's stage, as empty values: [[ ]] parts with them drop out.
  const metrics = allMetrics(state);
  const single = (cs: Credit[], prefix: string) => {
    for (const def of metrics) {
      const c = cs.find(([d]) => d.id === def.id);
      v[`${prefix}.${def.id}`] = c ? fmtValue(def, c[1], lang) : '';
    }
  };
  const gameVars = (gi: number): Record<string, string | boolean> => {
    const g = m.games[gi]!;
    return {
      game: String(gi + 1),
      killer: gameKillerName(g, lang),
      map: gameMapName(g, lang),
      pickedBy: side(g.pickedBy),
      killerFirst: side(g.halves[0].killer),
      killerSecond: side(g.halves[1].killer),
      gameWinner: g.declaredWinner === 'a' || g.declaredWinner === 'b' ? names[g.declaredWinner] : '',
      ifDraw: g.declaredWinner === 'draw',
      ifNoWinner: g.declaredWinner === null,
      ifNoKiller: !g.killerPick,
    };
  };

  // Matchup
  const sc = seriesScore(m);
  const roster = (s: AB) => {
    const id = resolveSlot(state, m, s);
    return (id ? state.teams[id]?.players : undefined)?.map((p) => text(p, lang)).join(lists.playerSep) ?? '';
  };
  const gameOk = scope.game !== undefined && scope.game !== null && !!m.games[scope.game];
  const halfOk = gameOk && scope.half !== undefined && scope.half !== null;
  Object.assign(v, {
    event: text(state.config.name, lang),
    context: matchupContext(state, m, lang),
    teamA: names.a,
    teamB: names.b,
    shortA: state.teams[resolveSlot(state, m, 'a') ?? '']?.short ?? '',
    shortB: state.teams[resolveSlot(state, m, 'b') ?? '']?.short ?? '',
    scoreA: String(sc.a),
    scoreB: String(sc.b),
    bestOf: String(m.bestOf),
    matchupWinner: side(m.declaredWinner),
    ifNoMatchupWinner: !m.declaredWinner,
    rosterA: roster('a'),
    rosterB: roster('b'),
    games: m.games
      .map((_, i) => renderItem(lists.gameItem, gameVars(i)))
      .filter(Boolean)
      .join(lists.gameSep),
    ifNoGame: !gameOk,
    ifNoHalf: !halfOk,
  });
  if (audience === 'participant') {
    const pm = opts.privateMatchup ?? {};
    v.startTime = trimmed(pm.startTime);
    v.lobby = trimmed(pm.lobby);
    v.note = trimmed(pm.note);
    v.footer = opts.privateEvent?.participantFooter ? text(opts.privateEvent.participantFooter, lang).trim() : '';
  }

  // Game (empty when the scope has none)
  Object.assign(v, { game: '', killer: '', map: '', pickedBy: '', killerFirst: '', killerSecond: '', gameWinner: '', ifDraw: false, ifNoWinner: false, ifNoKiller: false });
  v.statsA = v.statsB = '';
  if (gameOk) {
    const gi = scope.game!;
    Object.assign(v, gameVars(gi));
    const halves = [
      { game: gi, half: 0 as const },
      { game: gi, half: 1 as const },
    ];
    const a = credited(state, m, 'a', halves, opts.viewTs);
    const b = credited(state, m, 'b', halves, opts.viewTs);
    v.statsA = stats(a);
    v.statsB = stats(b);
    single(a, 'A');
    single(b, 'B');
  } else {
    single([], 'A');
    single([], 'B');
  }

  // Half
  Object.assign(v, { half: '', halfOrdinal: '', killerTeam: '', survivorTeam: '', killerStats: '', survivorStats: '' });
  const h = halfOk ? m.games[scope.game!]!.halves[scope.half!] : undefined;
  if (h?.killer) {
    const ks = h.killer;
    const ss: AB = ks === 'a' ? 'b' : 'a';
    const ref = [{ game: scope.game!, half: scope.half! }];
    const kc = credited(state, m, ks, ref, opts.viewTs);
    const sc2 = credited(state, m, ss, ref, opts.viewTs);
    Object.assign(v, { half: String(scope.half! + 1), halfOrdinal: HALF_ORDINAL[scope.half!], killerTeam: names[ks], survivorTeam: names[ss], killerStats: stats(kc), survivorStats: stats(sc2) });
    single(kc, 'K');
    single(sc2, 'S');
  } else {
    if (halfOk) Object.assign(v, { half: String(scope.half! + 1), halfOrdinal: HALF_ORDINAL[scope.half!] });
    single([], 'K');
    single([], 'S');
  }
  return v;
}

/**
 * Render one format for a scope. Null if the matchup does not exist, the scope does not reach the
 * format's level (no game / half picked), or, for a half-level format, the half has no killer side yet.
 */
export function renderTextFormat(
  state: TournamentState,
  format: TextFormat,
  scope: TextScopeRef,
  lang: Lang,
  audience: TextAudience,
  opts: TextValueOptions = {},
): GeneratedText | null {
  const m = state.matchups[scope.matchupId];
  const lists = formatLang(format, lang);
  if (!m || !lists) return null;
  const hasGame = scope.game !== undefined && scope.game !== null && !!m.games[scope.game];
  const hasHalf = hasGame && scope.half !== undefined && scope.half !== null;
  if (format.level !== 'matchup' && !hasGame) return null;
  if (format.level === 'half' && (!hasHalf || !m.games[scope.game!]!.halves[scope.half!].killer)) return null;
  const full = renderTemplate(lists.full, textVars(state, scope, lang, lists, audience, opts)!);
  const compact = lists.short?.trim() ? renderTemplate(lists.short, textVars(state, scope, lang, lists, audience, opts, true)!) : full;
  return { text: full, compact };
}

/** A blank format for the editor's "Add text". */
export function blankFormat(id: string, level: TextLevel): TextFormat {
  return {
    id,
    name: { primary: 'New text', ja: '新しいテキスト' },
    level,
    en: { full: '', ...EN_LISTS, ...EN_GAMES },
    ja: { full: '', ...JA_LISTS, ...JA_GAMES },
  };
}
