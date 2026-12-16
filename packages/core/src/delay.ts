import type { Lang } from './types';

/**
 * Delay-safety model.
 * The log is ordered by seq and ts is monotonic in seq, so the set of entries a
 * delayed viewer may see is always a prefix of the log. A viewer's position is a
 * single number, its cursor (the last visible seq).
 */

export interface SeqTs {
  seq: number;
  ts: number;
}

/** Highest seq whose ts ≤ now − delay (0 if none). `entries` ascending by seq. */
export function horizonSeq(entries: readonly SeqTs[], nowMs: number, delayMs: number): number {
  const limit = nowMs - delayMs;
  let lo = 0;
  let hi = entries.length - 1;
  let best = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const e = entries[mid]!;
    if (e.ts <= limit) {
      best = e.seq;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return best;
}

/** When the first entry after `cursor` becomes visible for `delayMs`, or null if none pending. */
export function nextReleaseAt(entries: readonly SeqTs[], cursor: number, delayMs: number): number | null {
  // first entry with seq > cursor
  let lo = 0;
  let hi = entries.length - 1;
  let idx = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (entries[mid]!.seq > cursor) {
      idx = mid;
      hi = mid - 1;
    } else lo = mid + 1;
  }
  return idx < 0 ? null : entries[idx]!.ts + delayMs;
}

export const SCENES = ['scoreboard', 'gameResult', 'matchupFinal', 'groupTable', 'bracket'] as const;
export type SceneId = (typeof SCENES)[number];

export const DEFAULT_CASTER_DELAY_MS = 60_000;
export const MAX_DELAY_MS = 30 * 60_000;

/** Per caster link, stored server-side, changed immediately (never delayed). */
export interface CasterState {
  matchupId: string | null;
  /** Stage or group id for table/bracket scenes. */
  focusId: string | null;
  scene: SceneId;
  lang: Lang;
  visible: boolean;
  delayMs: number;
  /** follow: cursor tracks the delay horizon. hold: cursor frozen at holdCursor (step to advance). */
  mode: 'follow' | 'hold';
  holdCursor: number;
}

export const defaultCasterState = (delayMs = DEFAULT_CASTER_DELAY_MS): CasterState => ({
  matchupId: null,
  focusId: null,
  scene: 'scoreboard',
  lang: 'en',
  visible: true,
  delayMs,
  mode: 'follow',
  holdCursor: 0,
});

export interface CursorInfo {
  /** Seq the viewer currently sees up to. */
  cursor: number;
  /** Seq the delay alone would allow. */
  horizon: number;
  /** True when the viewer sees beyond its delay horizon (spoiler risk). */
  ahead: boolean;
}

export function effectiveCursor(cs: Pick<CasterState, 'mode' | 'holdCursor' | 'delayMs'>, entries: readonly SeqTs[], nowMs: number): CursorInfo {
  const horizon = horizonSeq(entries, nowMs, cs.delayMs);
  const cursor = cs.mode === 'hold' ? cs.holdCursor : horizon;
  return { cursor, horizon, ahead: cursor > horizon };
}
