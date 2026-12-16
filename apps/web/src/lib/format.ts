import {
  formatMs,
  metricById,
  resolveSlot,
  text,
  type AB,
  type I18nText,
  type Lang,
  type Matchup,
  type MetricDef,
  type Slot,
  type TournamentState,
} from '@dto/core';

/** Drop empty optional language variants before sending. */
export function cleanI18n(t: I18nText): I18nText {
  const out: I18nText = { primary: t.primary.trim() };
  if (t.en?.trim()) out.en = t.en.trim();
  if (t.ja?.trim()) out.ja = t.ja.trim();
  return out;
}

export const emptyI18n = (): I18nText => ({ primary: '' });

export function teamName(state: TournamentState, teamId: string | null | undefined, lang: Lang, fallback = 'TBD'): string {
  if (!teamId) return fallback;
  const t = state.teams[teamId];
  return t ? text(t.name, lang) : teamId;
}

export function sideTeamId(state: TournamentState, m: Matchup, side: AB): string | null {
  return resolveSlot(state, m, side);
}

export function sideName(state: TournamentState, m: Matchup, side: AB, lang: Lang, tbd = 'TBD'): string {
  const id = resolveSlot(state, m, side);
  if (id) return teamName(state, id, lang);
  const slot: Slot = side === 'a' ? m.slotA : m.slotB;
  if (slot.kind === 'from') {
    const src = state.matchups[slot.matchupId];
    const label = src ? shortMatchupLabel(state, src, lang) : slot.matchupId;
    return `${slot.take === 'winner' ? 'W' : 'L'}: ${label}`;
  }
  return tbd;
}

export function sideColor(state: TournamentState, m: Matchup, side: AB, fallback: string): string {
  const id = resolveSlot(state, m, side);
  return (id && state.teams[id]?.color) || fallback;
}

/** "Context · A vs B" style label. */
export function shortMatchupLabel(state: TournamentState, m: Matchup, lang: Lang): string {
  const ctx = m.context ? text(m.context, lang) : '';
  const r = m.round !== undefined ? `R${m.round + 1}` : '';
  const ord = m.order !== undefined ? `#${m.order + 1}` : '';
  return [ctx, r && !ctx ? r : '', ord].filter(Boolean).join(' ') || m.id;
}

export function matchupTitle(state: TournamentState, m: Matchup, lang: Lang, tbd = 'TBD'): string {
  return `${sideName(state, m, 'a', lang, tbd)} vs ${sideName(state, m, 'b', lang, tbd)}`;
}

export function formatMetric(def: MetricDef | undefined, v: number): string {
  if (!def) return String(v);
  return def.kind === 'time' ? formatMs(v) : String(v);
}

export function metricLabel(state: TournamentState, id: string, lang: Lang): string {
  const d = metricById(state.config, id);
  return d ? text(d.label, lang) : id;
}

/** Current game index: the first game without a declared winner, else the last game. */
export function currentGameIndex(m: Matchup): number {
  const i = m.games.findIndex((g) => g.declaredWinner === null);
  return i >= 0 ? i : Math.max(0, m.games.length - 1);
}

/** Current half of a game: the second half once it has any data, else the first. */
export function currentHalfIndex(m: Matchup, game: number): 0 | 1 {
  const h = m.games[game]?.halves[1];
  if (!h) return 0;
  return Object.keys(h.values).length > 0 || Object.keys(h.timers).length > 0 ? 1 : 0;
}

export function fmtTime(ts: number, lang: Lang): string {
  return new Date(ts).toLocaleTimeString(lang === 'ja' ? 'ja-JP' : 'en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function fmtDateTime(ts: number | string, lang: Lang): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return String(ts);
  return d.toLocaleString(lang === 'ja' ? 'ja-JP' : 'en-GB', { dateStyle: 'short', timeStyle: 'short' });
}

/** Parse "primary | en | ja" lines into I18nText players. */
export function parsePlayers(src: string): I18nText[] {
  return src
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const [p, e, j] = l.split('|').map((x) => x.trim());
      return cleanI18n({ primary: p ?? '', en: e, ja: j });
    })
    .filter((p) => p.primary);
}

export function formatPlayers(players: I18nText[] | undefined): string {
  return (players ?? []).map((p) => [p.primary, p.en ?? '', p.ja ?? ''].join(' | ').replace(/( \| )+$/, '')).join('\n');
}

/** Split into chunks of at most n. */
export function chunk<T>(arr: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}
