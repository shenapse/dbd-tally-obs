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
  /** Placement of compact scenes (scoreboard) on the 1920×1080 overlay. */
  layout: OverlayLayout;
}

export const OVERLAY_ANCHORS = ['top-left', 'top-center', 'top-right', 'bottom-left', 'bottom-center', 'bottom-right'] as const;
export type OverlayAnchor = (typeof OVERLAY_ANCHORS)[number];
export interface OverlayLayout {
  anchor: OverlayAnchor;
  /** px on the 1920×1080 stage, 0–400. */
  offsetX: number;
  offsetY: number;
  /** percent, 50–150. */
  scale: number;
}
export const defaultLayout = (): OverlayLayout => ({ anchor: 'top-center', offsetX: 0, offsetY: 32, scale: 100 });

export const defaultCasterState = (delayMs = DEFAULT_CASTER_DELAY_MS): CasterState => ({
  matchupId: null,
  focusId: null,
  scene: 'scoreboard',
  lang: 'en',
  visible: true,
  delayMs,
  mode: 'follow',
  holdCursor: 0,
  layout: defaultLayout(),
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

/** Minimal log-entry shape needed to compute undo hints. */
interface HintEntry extends SeqTs {
  type: string;
  payload: unknown;
}

/**
 * Index of revokes by target seq, for `annotateUndone`. Build once per log version.
 */
export function revokeIndex(entries: readonly HintEntry[]): Map<number, HintEntry[]> {
  const idx = new Map<number, HintEntry[]>();
  for (const e of entries) {
    if (e.type !== 'revoke') continue;
    const target = (e.payload as { seq: number }).seq;
    const list = idx.get(target);
    if (list) list.push(e);
    else idx.set(target, [e]);
  }
  return idx;
}

/**
 * For a reader with `delayMs`, mark entries that were already undone by the time they were due
 * to be released (`ts + delayMs`). Only the log as it stood at that moment is considered, so the
 * result for an entry never changes afterwards. Returns copies with `undoneBy` = the highest seq
 * among the revokes that had undone it; entries without such a revoke are returned unchanged.
 */
export function annotateUndone<T extends HintEntry>(
  slice: readonly T[],
  delayMs: number,
  index: Map<number, HintEntry[]>,
): (T & { undoneBy?: number })[] {
  if (delayMs <= 0 || index.size === 0) return slice as T[];
  return slice.map((e) => {
    const revokes = index.get(e.seq);
    if (!revokes) return e;
    const limit = e.ts + delayMs;
    const memo = new Map<number, boolean>();
    // Is `seq` undone, considering only entries with ts ≤ limit?
    const undone = (seq: number, depth: number): boolean => {
      if (depth > 64) return false;
      const m = memo.get(seq);
      if (m !== undefined) return m;
      const r = (index.get(seq) ?? []).some((rv) => rv.ts <= limit && !undone(rv.seq, depth + 1));
      memo.set(seq, r);
      return r;
    };
    let by = 0;
    for (const rv of revokes) if (rv.ts <= limit && !undone(rv.seq, 1)) by = Math.max(by, rv.seq);
    return by > 0 ? { ...e, undoneBy: by } : e;
  });
}
