import type { EventInput, HalfRef, TournamentState } from '@dto/core';

export const setLiveEvent = (matchupId: string, live: { game: number; half: 0 | 1 } | null): EventInput => ({
  type: 'matchup.setLive',
  payload: { matchupId, live },
});

/**
 * Prepend `matchup.setLive` when acting on a half that is not the current live marker, so the
 * overlay follows the half being played. Used for forward actions only (+ taps, timer start,
 * choosing a killer side); corrections (−, typed values, timer stop, clearing) never move it.
 */
export function withLive(state: TournamentState, ref: HalfRef, events: EventInput[]): EventInput[] {
  const live = state.matchups[ref.matchupId]?.live;
  if (live && live.game === ref.game && live.half === ref.half) return events;
  return [setLiveEvent(ref.matchupId, { game: ref.game, half: ref.half }), ...events];
}
