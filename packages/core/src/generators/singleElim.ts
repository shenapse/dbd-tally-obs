import type { I18nText, MatchupConfig } from '../types';
import { fitId } from './fitId';

/** Standard bracket seed order for a power-of-two size, e.g. 8 → [1,8,4,5,2,7,3,6]. */
export function seedOrder(size: number): number[] {
  let order = [1];
  while (order.length < size) {
    const n = order.length * 2;
    order = order.flatMap((s) => [s, n + 1 - s]);
  }
  return order;
}

export const nextPow2 = (n: number) => {
  let p = 1;
  while (p < n) p *= 2;
  return p;
};

/** Label for a bracket round counted from the final (0 = final). */
export function roundLabel(fromFinal: number, prefix?: I18nText): I18nText {
  const base: I18nText =
    fromFinal === 0
      ? { primary: 'Final', en: 'Final', ja: '決勝' }
      : fromFinal === 1
        ? { primary: 'Semi-final', en: 'Semi-final', ja: '準決勝' }
        : fromFinal === 2
          ? { primary: 'Quarter-final', en: 'Quarter-final', ja: '準々決勝' }
          : (() => {
              const size = 2 ** (fromFinal + 1);
              return { primary: `Round of ${size}`, en: `Round of ${size}`, ja: `ベスト${size}` };
            })();
  if (!prefix) return base;
  return {
    primary: `${prefix.primary} ${base.primary}`,
    en: `${prefix.en ?? prefix.primary} ${base.en}`,
    ja: `${prefix.ja ?? prefix.primary} ${base.ja}`,
  };
}

export interface ElimOptions {
  stageId: string;
  bestOf: number;
  /** Id prefix; defaults to stageId. */
  idPrefix?: string;
  /** Optional per-round bestOf override, indexed from the final (0 = final). */
  bestOfFromFinal?: Record<number, number>;
  labelPrefix?: I18nText;
}

/**
 * Single-elimination bracket. `seeds` are team ids in seed order (index 0 = seed 1);
 * null entries are TBD slots that staff fill later (e.g. group advancers).
 * Byes (when seeds is not a power of two) skip round 0: the seeded team is placed directly
 * into the round-1 slot.
 */
export function singleElim(seeds: (string | null)[], opts: ElimOptions): MatchupConfig[] {
  const size = nextPow2(Math.max(2, seeds.length));
  const rounds = Math.log2(size);
  const prefix = opts.idPrefix ?? opts.stageId;
  const order = seedOrder(size);
  // seed numbers beyond seeds.length are byes
  const slotSeed = order.map((s) => (s <= seeds.length ? s : 0));
  const out: MatchupConfig[] = [];
  const mid = (r: number, i: number) => fitId(prefix, `-r${r}-m${i}`);
  const bo = (r: number) => opts.bestOfFromFinal?.[rounds - 1 - r] ?? opts.bestOf;

  // round 0
  const r0Exists: boolean[] = [];
  for (let i = 0; i < size / 2; i++) {
    const sa = slotSeed[2 * i]!;
    const sb = slotSeed[2 * i + 1]!;
    const exists = sa !== 0 && sb !== 0;
    r0Exists.push(exists);
    if (!exists) continue;
    out.push({
      id: mid(0, i),
      stageId: opts.stageId,
      round: 0,
      order: i,
      context: roundLabel(rounds - 1, opts.labelPrefix),
      bestOf: bo(0),
      slotA: { kind: 'team', teamId: seeds[sa - 1] ?? null },
      slotB: { kind: 'team', teamId: seeds[sb - 1] ?? null },
    });
  }
  for (let r = 1; r < rounds; r++) {
    const count = size / 2 ** (r + 1);
    for (let i = 0; i < count; i++) {
      const feed = (child: number) => {
        if (r === 1 && !r0Exists[child]) {
          const sa = slotSeed[2 * child]!;
          const sb = slotSeed[2 * child + 1]!;
          const seed = sa || sb;
          return { kind: 'team' as const, teamId: seed ? (seeds[seed - 1] ?? null) : null };
        }
        return { kind: 'from' as const, matchupId: mid(r - 1, child), take: 'winner' as const };
      };
      out.push({
        id: mid(r, i),
        stageId: opts.stageId,
        round: r,
        order: i,
        context: roundLabel(rounds - 1 - r, opts.labelPrefix),
        bestOf: bo(r),
        slotA: feed(2 * i),
        slotB: feed(2 * i + 1),
      });
    }
  }
  return out;
}
