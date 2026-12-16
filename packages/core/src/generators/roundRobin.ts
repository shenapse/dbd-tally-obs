import type { Group, MatchupConfig } from '../types';
import { fitId } from './fitId';

/**
 * Circle-method round robin for a group. Returns editable matchup configs;
 * ids are stable per pair (`<groupId>--<teamA>--<teamB>`) so regenerating is idempotent.
 */
export function roundRobin(group: Group, bestOf: number): MatchupConfig[] {
  const teams: (string | null)[] = [...group.teamIds];
  if (teams.length < 2) return [];
  if (teams.length % 2 === 1) teams.push(null);
  const n = teams.length;
  const out: MatchupConfig[] = [];
  let order = 0;
  for (let round = 0; round < n - 1; round++) {
    for (let i = 0; i < n / 2; i++) {
      const a = teams[i] ?? null;
      const b = teams[n - 1 - i] ?? null;
      if (a === null || b === null) continue;
      // alternate home side for fairness
      const [x, y] = round % 2 === 0 ? [a, b] : [b, a];
      out.push({
        id: fitId(`${group.id}--${x}--${y}`),
        stageId: group.stageId,
        groupId: group.id,
        round,
        order: order++,
        bestOf,
        slotA: { kind: 'team', teamId: x },
        slotB: { kind: 'team', teamId: y },
      });
    }
    // rotate all but the first
    teams.splice(1, 0, teams.pop()!);
  }
  return out;
}
