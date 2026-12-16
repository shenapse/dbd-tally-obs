import { parseDoubleElimId, type Matchup } from '@dto/core';

/** Matchups grouped into bracket columns by `round` (single elimination / custom). */
export function roundColumns(matchups: Matchup[]): Matchup[][] {
  const rounds = new Map<number, Matchup[]>();
  for (const m of matchups) {
    const r = m.round ?? 0;
    rounds.set(r, [...(rounds.get(r) ?? []), m]);
  }
  return [...rounds.keys()].sort((a, b) => a - b).map((r) => rounds.get(r)!);
}

export interface DoubleElimSections {
  /** Upper-bracket columns, by round. */
  upper: Matchup[][];
  /** Lower-bracket columns, by round. */
  lower: Matchup[][];
  /** Grand final, then the optional reset. */
  final: Matchup[];
  /** Matchups whose ids were not produced by the double-elimination generator. */
  other: Matchup[];
}

/** Split a double-elimination stage into upper / lower / grand final using the generator's id scheme. */
export function doubleElimSections(matchups: Matchup[]): DoubleElimSections {
  const upper = new Map<number, { m: Matchup; i: number }[]>();
  const lower = new Map<number, { m: Matchup; i: number }[]>();
  const final: { m: Matchup; i: number }[] = [];
  const other: Matchup[] = [];
  for (const m of matchups) {
    const p = parseDoubleElimId(m.id);
    if (!p) other.push(m);
    else if (p.part === 'grandFinal' || p.part === 'reset') final.push({ m, i: p.part === 'reset' ? 1 : 0 });
    else {
      const map = p.part === 'upper' ? upper : lower;
      map.set(p.round, [...(map.get(p.round) ?? []), { m, i: p.index }]);
    }
  }
  const cols = (map: Map<number, { m: Matchup; i: number }[]>) =>
    [...map.keys()].sort((a, b) => a - b).map((r) => map.get(r)!.sort((x, y) => x.i - y.i).map((x) => x.m));
  return { upper: cols(upper), lower: cols(lower), final: final.sort((x, y) => x.i - y.i).map((x) => x.m), other };
}

export const hasDoubleElimLayout = (s: DoubleElimSections) => s.upper.length + s.lower.length + s.final.length > 0;
