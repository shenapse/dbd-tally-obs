// Copy-paste text for people outside the tool, by audience (not by platform):
//  - participants: match calls (who plays, when, where, which side), using private staff notes;
//  - stream audience: half / game / matchup results.
// Winners appear only when staff declared them; the tool never infers a result.

import type { PrivateEventInfo, PrivateMatchupInfo } from './api';
import { formatMs, metricsFor } from './metrics';
import { addPenalties, formatPenalty, hookPenalty, round2, type HookPenalty } from './penalties';
import { gameKillerName, gameMapName } from './pools';
import { adjustedValue, creditedSide, matchupContext, otherSide, resolveSlot, seriesScore, text } from './selectors';
import type { AB, Game, Lang, Matchup, MetricDef, TournamentState } from './types';

export interface GeneratedText {
  /** Full wording. */
  text: string;
  /** Shorter variant for chats with tight limits. */
  compact: string;
}

/** Length in characters as users count them (code points). */
export const charCount = (s: string) => [...s].length;

/** Pick `text` if it fits in `maxChars`, else `compact` (which may still exceed it). */
export function fitText(g: GeneratedText, maxChars?: number): string {
  if (!maxChars || charCount(g.text) <= maxChars) return g.text;
  return g.compact;
}

const W = {
  en: {
    tbd: 'TBD',
    game: (n: number) => `Set ${n}`,
    gameHalfSep: ' ',
    gameShort: (n: number) => `S${n}`,
    half: (h: 0 | 1) => (h === 0 ? '1st half' : '2nd half'),
    halfShort: (h: 0 | 1) => (h === 0 ? 'H1' : 'H2'),
    killer: 'Killer',
    survivors: 'Survivors',
    k: 'K',
    s: 'S',
    sep: ': ',
    join: ' / ',
    bar: ' | ',
    ctx: (c: string) => (c ? `[${c}] ` : ''),
    halfResult: 'result',
    gameResult: (n: number) => `Set ${n} result`,
    wins: (t: string) => `${t} wins`,
    winsGame: (t: string) => `${t} wins the set`,
    winsMatch: (t: string) => `${t} wins the matchup!`,
    draw: 'Draw',
    series: (a: number, b: number) => `Series ${a}–${b}`,
    call: 'Match call',
    start: 'Start',
    lobby: 'Lobby',
    pick: 'Killer pick',
    pickedBy: (t: string) => ` (picked by ${t})`,
    pickedByOnly: 'Killer picked by',
    killerFirst: (t: string) => `${t} plays killer first`,
    map: 'Map',
    penalty: (p: string) => ` [${p} penalty]`,
    penaltyShort: (p: string) => `[${p} pen.]`,
    vs: 'vs',
  },
  ja: {
    tbd: '未定',
    // Same terms as the UI: 第Nセット (game) / 第N試合 (half).
    game: (n: number) => `第${n}セット`,
    gameHalfSep: '・',
    gameShort: (n: number) => `第${n}セット`,
    half: (h: 0 | 1) => `第${h + 1}試合`,
    halfShort: (h: 0 | 1) => `第${h + 1}試合`,
    killer: 'キラー側',
    survivors: 'サバイバー側',
    k: 'K',
    s: 'S',
    sep: '：',
    join: '／',
    bar: '｜',
    ctx: (c: string) => (c ? `【${c}】` : ''),
    halfResult: 'の結果',
    gameResult: (n: number) => `第${n}セットの結果`,
    wins: (t: string) => `${t}の勝利`,
    winsGame: (t: string) => `${t}の勝利`,
    winsMatch: (t: string) => `${t}の勝利！`,
    draw: '引き分け',
    series: (a: number, b: number, teams: Record<AB, string>) => `通算 ${teams.a} ${a}-${b} ${teams.b}`,
    call: '対戦案内',
    start: '開始予定',
    lobby: 'ロビー',
    pick: '使用キラー',
    pickedBy: (t: string) => `（${t}が選択）`,
    pickedByOnly: 'キラーを選んだチーム',
    killerFirst: (t: string) => `${t}が第1試合のキラー側を担当します`,
    map: 'マップ',
    penalty: (p: string) => `［ペナルティ${p}］`,
    penaltyShort: (p: string) => `[ペナ${p}]`,
    vs: 'vs',
  },
} as const;

function teamName(state: TournamentState, m: Matchup, side: AB, lang: Lang): string {
  const id = resolveSlot(state, m, side);
  const t = id ? state.teams[id] : undefined;
  return t ? text(t.name, lang).replace(/\s+/g, ' ').trim() : W[lang].tbd;
}

const fmtValue = (def: MetricDef, v: number, lang: Lang) =>
  def.kind === 'time' ? formatMs(v) : v.toLocaleString(lang === 'ja' ? 'ja-JP' : 'en-US').replace('-', '−');

/** A metric, its value (penalties included) and the penalties in it. */
type Credit = [MetricDef, number, HookPenalty | null];

/** Metrics credited to `side` in the given halves. */
function credited(state: TournamentState, m: Matchup, side: AB, halves: { game: number; half: 0 | 1 }[], viewTs?: number) {
  const out: Credit[] = [];
  for (const def of metricsFor(state.config)) {
    let sum = 0;
    let any = false;
    let penalty: HookPenalty | null = null;
    for (const { game, half } of halves) {
      const h = m.games[game]?.halves[half];
      if (h && creditedSide(h, def) === side) {
        sum += adjustedValue(state.config, h, def, viewTs);
        penalty = addPenalties(penalty, hookPenalty(state.config, h, def));
        any = true;
      }
    }
    if (any) out.push([def, penalty ? round2(sum) : sum, penalty]);
  }
  return out;
}

const detail = (pairs: Credit[], lang: Lang) =>
  pairs.map(([d, v, p]) => `${text(d.label, lang)}${W[lang].sep}${fmtValue(d, v, lang)}${p ? W[lang].penalty(formatPenalty(p)) : ''}`).join(W[lang].join);
const compactValues = (pairs: Credit[], lang: Lang) =>
  pairs.map(([d, v, p]) => fmtValue(d, v, lang) + (p ? W[lang].penaltyShort(formatPenalty(p)) : '')).join('/');
const compactHeader = (pairs: Credit[], lang: Lang) => pairs.map(([d]) => text(d.label, lang)).join('/');

/** Which team picked the killer (and which killer), with a trailing bar; '' if not set. */
function pickerPart(state: TournamentState, m: Matchup, g: Game, lang: Lang): string {
  if (!g.pickedBy) return '';
  const w = W[lang];
  const team = teamName(state, m, g.pickedBy, lang);
  const killer = gameKillerName(g, lang);
  return (killer ? `${w.pick}${w.sep}${killer}${w.pickedBy(team)}` : `${w.pickedByOnly}${w.sep}${team}`) + w.bar;
}

/** Result of one half. Null if the matchup/half doesn't exist or the killer side isn't set. `viewTs` evaluates running timers. */
export function halfResultText(state: TournamentState, matchupId: string, game: number, half: 0 | 1, lang: Lang, viewTs?: number): GeneratedText | null {
  const m = state.matchups[matchupId];
  const h = m?.games[game]?.halves[half];
  if (!m || !h?.killer) return null;
  const w = W[lang];
  const ks = h.killer;
  const ss = otherSide(ks);
  const kName = teamName(state, m, ks, lang);
  const sName = teamName(state, m, ss, lang);
  const kv = credited(state, m, ks, [{ game, half }], viewTs);
  const sv = credited(state, m, ss, [{ game, half }], viewTs);
  const ctx = w.ctx(matchupContext(state, m, lang));
  const paren = (s: string) => (lang === 'ja' ? `（${s}）` : ` (${s})`);
  const full =
    `${ctx}${w.game(game + 1)}${w.gameHalfSep}${w.half(half)}${lang === 'ja' ? w.halfResult : ' ' + w.halfResult}${w.bar}${pickerPart(state, m, m.games[game]!, lang)}` +
    `${w.killer}${w.sep}${kName}${kv.length ? paren(detail(kv, lang)) : ''}${w.bar}` +
    `${w.survivors}${w.sep}${sName}${sv.length ? paren(detail(sv, lang)) : ''}`;
  const compact =
    `${ctx}${w.gameShort(game + 1)}${w.gameHalfSep}${w.halfShort(half)}${w.bar}` +
    `${kName}(${w.k}) ${compactValues(kv, lang)}${w.bar}${sName}(${w.s}) ${compactValues(sv, lang)}`;
  return { text: full, compact };
}

/** Result of one game: metrics per team over both halves, the declared winner (if any) and the series score. */
export function gameResultText(state: TournamentState, matchupId: string, game: number, lang: Lang): GeneratedText | null {
  const m = state.matchups[matchupId];
  const g = m?.games[game];
  if (!m || !g) return null;
  const w = W[lang];
  const halves = [
    { game, half: 0 as const },
    { game, half: 1 as const },
  ];
  const names = { a: teamName(state, m, 'a', lang), b: teamName(state, m, 'b', lang) };
  const vals = { a: credited(state, m, 'a', halves), b: credited(state, m, 'b', halves) };
  const sc = seriesScore(m);
  const ctx = w.ctx(matchupContext(state, m, lang));
  const outcome =
    g.declaredWinner === 'draw' ? w.draw : g.declaredWinner ? w.winsGame(names[g.declaredWinner]) : null;
  const series = w.series(sc.a, sc.b, names);
  const team = (s: AB) => {
    const stats = detail(vals[s], lang) || '—';
    return lang === 'ja' ? `${names[s]}（${stats}）` : `${names[s]}${w.sep}${stats}`;
  };
  const full = [`${ctx}${w.gameResult(game + 1)}`, pickerPart(state, m, g, lang) + team('a'), team('b'), outcome ? `${outcome}${lang === 'ja' ? `（${series}）` : ` (${series})`}` : series].join(w.bar);
  const header = compactHeader(vals.a.length >= vals.b.length ? vals.a : vals.b, lang);
  const cteam = (s: AB) => `${names[s]}=${compactValues(vals[s], lang) || '—'}`;
  const compact = [`${ctx}${w.gameShort(game + 1)} ${header}`, cteam('a'), cteam('b'), outcome ?? series].join(w.bar);
  return { text: full, compact };
}

/** Matchup summary: declared game tally and, if declared, the matchup winner. */
export function matchupResultText(state: TournamentState, matchupId: string, lang: Lang): GeneratedText | null {
  const m = state.matchups[matchupId];
  if (!m) return null;
  const w = W[lang];
  const sc = seriesScore(m);
  const a = teamName(state, m, 'a', lang);
  const b = teamName(state, m, 'b', lang);
  const ctx = w.ctx(matchupContext(state, m, lang));
  const score = `${a} ${sc.a}${lang === 'ja' ? '-' : '–'}${sc.b} ${b}`;
  const winner = m.declaredWinner ? (m.declaredWinner === 'a' ? a : b) : null;
  const full = `${ctx}${score}${winner ? `${w.bar}${w.winsMatch(winner)}` : ''}`;
  const compact = `${ctx}${score}${winner ? `${w.bar}${w.wins(winner)}` : ''}`;
  return { text: full, compact };
}

export interface ParticipantCallOptions {
  /** 0-based game index; omitted = the matchup as a whole. */
  game?: number;
  half?: 0 | 1;
  event?: PrivateEventInfo;
  matchup?: PrivateMatchupInfo;
  /** Include team rosters if present. Default true. */
  rosters?: boolean;
}

/** Multi-line match call for participants (lobby details come from private staff notes). */
export function participantCallText(state: TournamentState, matchupId: string, lang: Lang, opts: ParticipantCallOptions = {}): string | null {
  const m = state.matchups[matchupId];
  if (!m) return null;
  const w = W[lang];
  const lines: string[] = [];
  const ev = text(state.config.name, lang);
  const ctx = matchupContext(state, m, lang);
  lines.push(lang === 'ja' ? `【${ev}｜${w.call}】${ctx}` : `[${ev} | ${w.call}] ${ctx}`.trim());
  const a = teamName(state, m, 'a', lang);
  const b = teamName(state, m, 'b', lang);
  lines.push(`${a} ${w.vs} ${b}`);
  if (opts.game !== undefined && m.games[opts.game]) {
    const g = m.games[opts.game]!;
    lines.push(opts.half !== undefined ? `${w.game(opts.game + 1)}${w.gameHalfSep}${w.half(opts.half)}` : w.game(opts.game + 1));
    const h = g.halves[opts.half ?? 0];
    if (h.killer && opts.half === undefined) lines.push(w.killerFirst(h.killer === 'a' ? a : b));
    else if (h.killer) {
      const k = h.killer === 'a' ? a : b;
      const s = h.killer === 'a' ? b : a;
      lines.push(`${w.killer}${w.sep}${k}${w.join}${w.survivors}${w.sep}${s}`);
    }
    const pick = gameKillerName(g, lang);
    if (pick) lines.push(`${w.pick}${w.sep}${pick}`);
    const map = gameMapName(g, lang);
    if (map) lines.push(`${w.map}${w.sep}${map}`);
  } else {
    // The matchup as a whole: who starts as killer in each game still to be decided, where known.
    m.games.forEach((g, i) => {
      const first = g.halves[0].killer;
      if (first && g.declaredWinner === null) lines.push(`${w.game(i + 1)}${w.sep}${w.killerFirst(first === 'a' ? a : b)}`);
    });
  }
  const pm = opts.matchup ?? {};
  if (pm.startTime?.trim()) lines.push(`${w.start}${w.sep}${pm.startTime.trim()}`);
  if (pm.lobby?.trim()) lines.push(`${w.lobby}${w.sep}${pm.lobby.trim()}`);
  if (opts.rosters !== false) {
    for (const side of ['a', 'b'] as const) {
      const id = resolveSlot(state, m, side);
      const players = id ? state.teams[id]?.players : undefined;
      if (players?.length) lines.push(`${side === 'a' ? a : b}${w.sep}${players.map((p) => text(p, lang)).join(lang === 'ja' ? '、' : ', ')}`);
    }
  }
  if (pm.note?.trim()) lines.push('', pm.note.trim());
  const footer = opts.event?.participantFooter ? text(opts.event.participantFooter, lang).trim() : '';
  if (footer) lines.push('', footer);
  return lines.join('\n');
}
