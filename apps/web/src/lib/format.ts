import {
  formatMs,
  matchupNumber,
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
import { translate } from '../i18n';

/** Drop empty optional language variants before sending. */
export function cleanI18n(t: I18nText): I18nText {
  const out: I18nText = { primary: t.primary.trim() };
  if (t.en?.trim()) out.en = t.en.trim();
  if (t.ja?.trim()) out.ja = t.ja.trim();
  return out;
}

/** Sort comparator by display name in `lang`. */
export const byName = (lang: Lang) => (a: { name: I18nText }, b: { name: I18nText }) =>
  text(a.name, lang).localeCompare(text(b.name, lang), lang, { numeric: true });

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
    const label = src ? feedLabel(state, src, lang) : slot.matchupId;
    return translate(lang, slot.take === 'winner' ? 'slot.winnerShort' : 'slot.loserShort', { m: label });
  }
  return tbd;
}

/** Abbreviations for the round names the bracket generators produce (English label, optional prefix). */
const ROUND_ABBR: [RegExp, (m: RegExpExecArray) => string][] = [
  [/grand final \(reset\)$/i, () => 'GF2'],
  [/grand final$/i, () => 'GF'],
  [/(upper|lower)?\s*semi-?final$/i, (m) => `${side(m[1])}SF`],
  [/(upper|lower)?\s*quarter-?final$/i, (m) => `${side(m[1])}QF`],
  [/(upper|lower)?\s*final$/i, (m) => `${side(m[1])}F`],
  [/(upper|lower)?\s*round of (\d+)$/i, (m) => `${side(m[1])}R${m[2]}`],
  [/(upper|lower)?\s*round (\d+)$/i, (m) => `${side(m[1])}R${m[2]}`],
];
const side = (s: string | undefined) => (s ? s[0]!.toUpperCase() : '');

/**
 * Compact name of a matchup that feeds a slot, e.g. "UQF1", "LR2-3", "GF" — short enough that the
 * match number survives on a 1920×1080 bracket. Falls back to "#n context" (number first, so
 * truncation never hides it).
 */
export function feedLabel(state: TournamentState, m: Matchup, lang: Lang): string {
  const en = m.context ? (m.context.en ?? m.context.primary).trim() : '';
  // Matchups sharing the same context in this stage: the number disambiguates them.
  const siblings = Object.values(state.matchups).filter(
    (x) => x.stageId === m.stageId && (x.context ? (x.context.en ?? x.context.primary).trim() : '') === en && (x.round ?? 0) === (m.round ?? 0),
  ).length;
  const n = m.order !== undefined ? m.order + 1 : undefined;
  for (const [re, f] of ROUND_ABBR) {
    const hit = re.exec(en);
    if (hit) {
      const abbr = f(hit);
      if (siblings <= 1 || n === undefined) return abbr;
      // Keep digits apart: "LR2-3" rather than "LR23".
      return /\d$/.test(abbr) ? `${abbr}-${n}` : `${abbr}${n}`;
    }
  }
  const ctx = m.context ? text(m.context, lang) : m.round !== undefined ? `R${m.round + 1}` : '';
  return [n !== undefined ? `#${n}` : '', ctx].filter(Boolean).join(' ') || m.id;
}

export function sideColor(state: TournamentState, m: Matchup, side: AB, fallback: string): string {
  const id = resolveSlot(state, m, side);
  return (id && state.teams[id]?.color) || fallback;
}

/**
 * Staff label of a matchup within its stage or group, spelled out: "Round 1 · Matchup 2" (round robin,
 * numbered within the round), "Semi-final · Matchup 1" (explicit context), or the id.
 */
export function shortMatchupLabel(state: TournamentState, m: Matchup, lang: Lang): string {
  const ctx = m.context ? text(m.context, lang) : '';
  const r = !ctx && m.round !== undefined ? translate(lang, 'label.round', { n: m.round + 1 }) : '';
  const n = matchupNumber(state, m);
  const no = n !== undefined ? translate(lang, 'label.matchup', { n }) : '';
  return [ctx, r, no].filter(Boolean).join(' · ') || m.id;
}

/** Where a matchup sits, for staff: "Group A · Round 1 · Matchup 2" (group, else stage, then {@link shortMatchupLabel}). */
export function matchupPlace(state: TournamentState, m: Matchup, lang: Lang): string {
  const g = m.groupId ? state.groups[m.groupId] : undefined;
  const where = g ? text(g.label, lang) : text(state.stages[m.stageId]?.label, lang);
  return [where, shortMatchupLabel(state, m, lang)].filter(Boolean).join(' · ');
}

export function matchupTitle(state: TournamentState, m: Matchup, lang: Lang, tbd = 'TBD'): string {
  return `${sideName(state, m, 'a', lang, tbd)} vs ${sideName(state, m, 'b', lang, tbd)}`;
}

export function formatMetric(def: MetricDef | undefined, v: number): string {
  if (!def) return String(v);
  return def.kind === 'time' ? formatMs(v) : String(v).replace('-', '−');
}

export function metricLabel(state: TournamentState, id: string, lang: Lang): string {
  const d = metricById(state.config, id);
  return d ? text(d.label, lang) : id;
}

export function fmtTime(ts: number, lang: Lang): string {
  return new Date(ts).toLocaleTimeString(lang === 'ja' ? 'ja-JP' : 'en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function fmtDateTime(ts: number | string, lang: Lang): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return String(ts);
  return d.toLocaleString(lang === 'ja' ? 'ja-JP' : 'en-GB', { dateStyle: 'short', timeStyle: 'short' });
}

/** Time left until `until` as "2 days, 3 h" / "2日3時間" (minutes under an hour). */
export function fmtRemaining(until: number, now: number, lang: Lang): string {
  const ms = Math.max(0, until - now);
  const min = Math.floor(ms / 60_000);
  const d = Math.floor(min / 1440);
  const h = Math.floor((min % 1440) / 60);
  const m = min % 60;
  if (d === 1) return translate(lang, h > 0 ? 'time.dayHours' : 'time.day', { d, h });
  if (d > 0) return translate(lang, h > 0 ? 'time.daysHours' : 'time.days', { d, h });
  if (h > 0) return translate(lang, m > 0 ? 'time.hoursMinutes' : 'time.hours', { h, m });
  return translate(lang, 'time.minutes', { m: Math.max(1, m) });
}

/** File-system-safe name part (keeps Unicode letters, drops reserved characters). */
export function safeFilePart(s: string, fallback: string, max = 60): string {
  return (
    s
      .trim()
      .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '')
      .replace(/\s+/g, '-')
      .replace(/-+/g, '-')
      .slice(0, max)
      .replace(/^-|-$/g, '') || fallback
  );
}

/** Local timestamp "yyyymmdd-hhmm". */
export function stamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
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
