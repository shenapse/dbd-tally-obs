import type { I18nText, MatchupConfig, Slot } from '../types';
import { fitId } from './fitId';
import { nextPow2, seedOrder, type ElimOptions } from './singleElim';

export type DoubleElimOptions = ElimOptions & {
  /** Also generate the bracket-reset match `${prefix}-gf2`. Default false. */
  grandFinalReset?: boolean;
};

export type DoubleElimPart = 'upper' | 'lower' | 'grandFinal' | 'reset';

function label(en: string, ja: string, prefix?: I18nText): I18nText {
  if (!prefix) return { primary: en, en, ja };
  return {
    primary: `${prefix.primary} ${en}`,
    en: `${prefix.en ?? prefix.primary} ${en}`,
    ja: `${prefix.ja ?? prefix.primary} ${ja}`,
  };
}

function upperLabel(fromFinal: number, prefix?: I18nText): I18nText {
  if (fromFinal === 0) return label('Upper Final', 'アッパー決勝', prefix);
  if (fromFinal === 1) return label('Upper Semi-final', 'アッパー準決勝', prefix);
  if (fromFinal === 2) return label('Upper Quarter-final', 'アッパー準々決勝', prefix);
  const size = 2 ** (fromFinal + 1);
  return label(`Upper Round of ${size}`, `アッパーベスト${size}`, prefix);
}

function lowerLabel(k: number, last: boolean, prefix?: I18nText): I18nText {
  return last ? label('Lower Final', 'ロワー決勝', prefix) : label(`Lower Round ${k + 1}`, `ロワー${k + 1}回戦`, prefix);
}

/**
 * Double-elimination bracket. `seeds` are team ids in seed order (index 0 = seed 1); null entries
 * are TBD slots that staff fill later. As in {@link singleElim}, missing seeds (when the count is
 * not a power of two) are byes for the top seeds.
 *
 * Structure (P = bracket size, the next power of two; R = log2(P) upper rounds):
 * - Upper bracket `${prefix}-u${r}-m${i}`, `round: r`: standard seeding. A bye skips upper round 0:
 *   the seeded team is placed directly into the round-1 slot.
 * - Lower bracket `${prefix}-l${k}-m${i}`, `round: k`, 2·(R−1) rounds, fed by upper-bracket losers
 *   (`{kind:'from', take:'loser'}`). Lower round 0 pairs the losers of upper round 0; then each
 *   upper round j ≥ 1 drops its losers into a "drop-down" lower round (survivor in slot A, dropped
 *   team in slot B; the drop order is reversed on odd j to delay rematches), followed by a
 *   lower-only round that halves the field, until the lower final against the upper-final loser.
 * - Grand final `${prefix}-gf`: upper-bracket winner (A) vs lower-bracket winner (B).
 * - Optional bracket reset `${prefix}-gf2` (`grandFinalReset`): A = loser of the grand final,
 *   B = its winner, i.e. the same sides as the grand final when the reset is needed. It is only
 *   meaningful when the lower-bracket team wins the grand final. Staff decide whether it is played
 *   (declare it, or remove it); the tool never infers this.
 *
 * Byes never create references to non-existent matchups: a lower match that would have only one
 * entrant (because the upper match feeding it was a bye) is not generated, and its single entrant's
 * source is wired directly into the next lower round. So every slot of every generated match is
 * eventually filled, and the bracket has 2n−2 matches (2n−1 with the reset) for n ≥ 2 teams.
 *
 * Columns: upper round r and lower round k use `round` r / k; the grand final is one column after
 * the last of both (`max(R, 2R−2)`), the reset one more. `order` is the index within the round
 * (upper and lower matches share round numbers; use {@link parseDoubleElimId} to tell them apart).
 *
 * `bestOfFromFinal` is indexed by rounds before the grand final: 0 = grand final (and reset),
 * 1 = upper final and lower final, 2 = upper semi-final and the lower round before the lower final, …
 *
 * Fewer than two seeds → no matches.
 */
export function doubleElim(seeds: (string | null)[], opts: DoubleElimOptions): MatchupConfig[] {
  if (seeds.length < 2) return [];
  const size = nextPow2(seeds.length);
  const R = Math.log2(size);
  const L = 2 * (R - 1);
  const prefix = opts.idPrefix ?? opts.stageId;
  const slotSeed = seedOrder(size).map((s) => (s <= seeds.length ? s : 0));
  const bo = (fromGrandFinal: number) => opts.bestOfFromFinal?.[fromGrandFinal] ?? opts.bestOf;
  const out: MatchupConfig[] = [];
  const base = (id: string, round: number, order: number, context: I18nText, fromGF: number, slotA: Slot, slotB: Slot): MatchupConfig => ({
    id,
    stageId: opts.stageId,
    round,
    order,
    context,
    bestOf: bo(fromGF),
    slotA,
    slotB,
  });

  // ---- upper bracket ----
  const uid = (r: number, i: number) => fitId(prefix, `-u${r}-m${i}`);
  const r0Exists: boolean[] = [];
  for (let i = 0; i < size / 2; i++) {
    const sa = slotSeed[2 * i]!;
    const sb = slotSeed[2 * i + 1]!;
    const exists = sa !== 0 && sb !== 0;
    r0Exists.push(exists);
    if (exists)
      out.push(
        base(uid(0, i), 0, i, upperLabel(R - 1, opts.labelPrefix), R, { kind: 'team', teamId: seeds[sa - 1] ?? null }, { kind: 'team', teamId: seeds[sb - 1] ?? null }),
      );
  }
  const upperWinner = (r: number, i: number): Slot => {
    if (r === 0 && !r0Exists[i]) {
      const seed = slotSeed[2 * i]! || slotSeed[2 * i + 1]!;
      return { kind: 'team', teamId: seeds[seed - 1] ?? null };
    }
    return { kind: 'from', matchupId: uid(r, i), take: 'winner' };
  };
  /** Loser of an upper match, or null for a bye (no loser). */
  const upperLoser = (r: number, i: number): Slot | null =>
    r === 0 && !r0Exists[i] ? null : { kind: 'from', matchupId: uid(r, i), take: 'loser' };
  for (let r = 1; r < R; r++) {
    for (let i = 0; i < size / 2 ** (r + 1); i++) {
      out.push(base(uid(r, i), r, i, upperLabel(R - 1 - r, opts.labelPrefix), R - r, upperWinner(r - 1, 2 * i), upperWinner(r - 1, 2 * i + 1)));
    }
  }

  // ---- lower bracket ----
  const lid = (k: number, i: number) => fitId(prefix, `-l${k}-m${i}`);
  /** Create a lower match if both feeds exist; return the feed that advances (winner, or the lone entrant). */
  const lower = (k: number, i: number, a: Slot | null, b: Slot | null): Slot | null => {
    if (!a || !b) return a ?? b;
    const id = lid(k, i);
    out.push(base(id, k, i, lowerLabel(k, k === L - 1, opts.labelPrefix), L - k, a, b));
    return { kind: 'from', matchupId: id, take: 'winner' };
  };
  let lowerOut: (Slot | null)[];
  if (R === 1) {
    lowerOut = [upperLoser(0, 0)];
  } else {
    lowerOut = [];
    for (let i = 0; i < size / 4; i++) lowerOut.push(lower(0, i, upperLoser(0, 2 * i), upperLoser(0, 2 * i + 1)));
    for (let j = 1; j < R; j++) {
      const k = 2 * j - 1;
      const count = lowerOut.length; // = number of matches in upper round j
      lowerOut = lowerOut.map((survivor, i) => lower(k, i, survivor, upperLoser(j, j % 2 === 1 ? count - 1 - i : i)));
      if (j < R - 1) {
        const next: (Slot | null)[] = [];
        for (let i = 0; i < lowerOut.length / 2; i++) next.push(lower(k + 1, i, lowerOut[2 * i]!, lowerOut[2 * i + 1]!));
        lowerOut = next;
      }
    }
  }

  // ---- grand final (+ reset) ----
  const gfRound = Math.max(R, L);
  const gfId = fitId(prefix, '-gf');
  out.push(base(gfId, gfRound, 0, label('Grand Final', 'グランドファイナル', opts.labelPrefix), 0, upperWinner(R - 1, 0), lowerOut[0]!));
  if (opts.grandFinalReset) {
    out.push(
      base(
        fitId(prefix, '-gf2'),
        gfRound + 1,
        0,
        label('Grand Final (Reset)', 'グランドファイナル（リセット）', opts.labelPrefix),
        0,
        { kind: 'from', matchupId: gfId, take: 'loser' },
        { kind: 'from', matchupId: gfId, take: 'winner' },
      ),
    );
  }
  return out;
}

/**
 * Where a {@link doubleElim} matchup sits, from its id: bracket part, round (column within the
 * part; 0 for the grand final and reset) and index within the round. Null for ids not produced
 * by doubleElim.
 */
export function parseDoubleElimId(id: string): { part: DoubleElimPart; round: number; index: number } | null {
  const m = /-(?:(u|l)(\d+)-m(\d+)|(gf2?))$/.exec(id);
  if (!m) return null;
  if (m[4]) return { part: m[4] === 'gf' ? 'grandFinal' : 'reset', round: 0, index: 0 };
  return { part: m[1] === 'u' ? 'upper' : 'lower', round: Number(m[2]), index: Number(m[3]) };
}
