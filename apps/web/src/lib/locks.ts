import type { EventInput, LogEntry, TournamentState } from '@dto/core';

/**
 * A locked half that undoing or redoing `e` would change, or null. Undo and redo stay allowed on locked
 * halves, but only after staff confirm.
 */
export function lockedHalfTouched(
  e: LogEntry,
  state: TournamentState,
  lookup: (seq: number) => LogEntry | undefined,
): { game: number; half: 0 | 1 } | null {
  let t: EventInput | undefined = e;
  for (let d = 0; t?.type === 'revoke' && d < 32; d++) t = lookup(t.payload.seq);
  if (!t) return null;
  const first = (matchupId: string, game: number, halves: (0 | 1)[]) => {
    const g = state.matchups[matchupId]?.games[game];
    const half = halves.find((h) => g?.halves[h].locked);
    return half === undefined ? null : { game, half };
  };
  switch (t.type) {
    case 'half.setKiller':
      // A side choice also sets the other half.
      return first(t.payload.ref.matchupId, t.payload.ref.game, [t.payload.ref.half, t.payload.ref.half === 0 ? 1 : 0]);
    case 'metric.inc':
    case 'metric.set':
    case 'timer.start':
    case 'timer.stop':
    case 'half.setPenalty':
    case 'half.setLock':
      return first(t.payload.ref.matchupId, t.payload.ref.game, [t.payload.ref.half]);
    case 'game.setPick':
    case 'game.setMap':
      // Picks can move the killer sides of both halves.
      return first(t.payload.matchupId, t.payload.game, [0, 1]);
    default:
      return null;
  }
}
