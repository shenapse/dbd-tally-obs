import { describe, expect, it } from 'vitest';
import { DEFAULT_CASTER_DELAY_MS, MAX_DELAY_MS, SCENES, defaultCasterState, effectiveCursor, horizonSeq, nextReleaseAt, type SeqTs } from '../src';

// seq 1..5 at ts 1000, 2000, 2000, 5000, 9000 (ts is non-decreasing; equal ts allowed)
const log: SeqTs[] = [
  { seq: 1, ts: 1000 },
  { seq: 2, ts: 2000 },
  { seq: 3, ts: 2000 },
  { seq: 4, ts: 5000 },
  { seq: 5, ts: 9000 },
];

describe('horizonSeq', () => {
  it('returns the highest seq with ts ≤ now − delay', () => {
    expect(horizonSeq(log, 0, 0)).toBe(0);
    expect(horizonSeq(log, 999, 0)).toBe(0);
    expect(horizonSeq(log, 1000, 0)).toBe(1);
    expect(horizonSeq(log, 1999, 0)).toBe(1);
    expect(horizonSeq(log, 2000, 0)).toBe(3); // both entries at the same ts
    expect(horizonSeq(log, 8999, 0)).toBe(4);
    expect(horizonSeq(log, 100_000, 0)).toBe(5);
  });

  it('subtracts the delay; boundary is inclusive', () => {
    expect(horizonSeq(log, 11_000, 10_000)).toBe(1);
    expect(horizonSeq(log, 10_999, 10_000)).toBe(0);
    expect(horizonSeq(log, 19_000, 10_000)).toBe(5);
    expect(horizonSeq(log, 18_999, 10_000)).toBe(4);
  });

  it('empty log and seq gaps', () => {
    expect(horizonSeq([], 1e12, 0)).toBe(0);
    const gappy: SeqTs[] = [
      { seq: 3, ts: 10 },
      { seq: 10, ts: 20 },
      { seq: 11, ts: 30 },
    ];
    expect(horizonSeq(gappy, 25, 0)).toBe(10);
    expect(horizonSeq(gappy, 5, 0)).toBe(0);
  });

  it('matches a linear scan on a larger log', () => {
    const big: SeqTs[] = [];
    let ts = 0;
    for (let i = 1; i <= 500; i++) big.push({ seq: i, ts: (ts += (i * 7919) % 5) });
    for (let now = -10; now <= ts + 10; now += 3) {
      const linear = big.filter((e) => e.ts <= now - 100).at(-1)?.seq ?? 0;
      expect(horizonSeq(big, now, 100)).toBe(linear);
    }
  });
});

describe('nextReleaseAt', () => {
  it('returns ts of the first entry after the cursor plus delay', () => {
    expect(nextReleaseAt(log, 0, 0)).toBe(1000);
    expect(nextReleaseAt(log, 1, 10_000)).toBe(12_000);
    expect(nextReleaseAt(log, 3, 10_000)).toBe(15_000);
    expect(nextReleaseAt(log, 4, 500)).toBe(9500);
  });

  it('null when nothing is pending', () => {
    expect(nextReleaseAt(log, 5, 10_000)).toBeNull();
    expect(nextReleaseAt(log, 99, 0)).toBeNull();
    expect(nextReleaseAt([], 0, 0)).toBeNull();
  });

  it('handles cursors between gapped seqs', () => {
    const gappy: SeqTs[] = [
      { seq: 3, ts: 10 },
      { seq: 10, ts: 20 },
    ];
    expect(nextReleaseAt(gappy, 5, 1)).toBe(21);
  });

  it('after the release time the horizon covers that entry', () => {
    for (const delay of [0, 1000, 60_000]) {
      for (let cursor = 0; cursor < 5; cursor++) {
        const at = nextReleaseAt(log, cursor, delay)!;
        expect(horizonSeq(log, at, delay)).toBeGreaterThan(cursor);
        expect(horizonSeq(log, at - 1, delay)).toBeLessThanOrEqual(cursor);
      }
    }
  });
});

describe('effectiveCursor', () => {
  it('follow: cursor = horizon, never ahead', () => {
    expect(effectiveCursor({ mode: 'follow', holdCursor: 0, delayMs: 10_000 }, log, 11_500)).toEqual({ cursor: 1, horizon: 1, ahead: false });
    // holdCursor is ignored while following
    expect(effectiveCursor({ mode: 'follow', holdCursor: 5, delayMs: 10_000 }, log, 11_500)).toEqual({ cursor: 1, horizon: 1, ahead: false });
  });

  it('hold behind the horizon: cursor frozen, not ahead', () => {
    expect(effectiveCursor({ mode: 'hold', holdCursor: 2, delayMs: 0 }, log, 100_000)).toEqual({ cursor: 2, horizon: 5, ahead: false });
    expect(effectiveCursor({ mode: 'hold', holdCursor: 5, delayMs: 0 }, log, 100_000)).toEqual({ cursor: 5, horizon: 5, ahead: false });
  });

  it('hold past the horizon: ahead flag', () => {
    expect(effectiveCursor({ mode: 'hold', holdCursor: 4, delayMs: 10_000 }, log, 11_500)).toEqual({ cursor: 4, horizon: 1, ahead: true });
    expect(effectiveCursor({ mode: 'hold', holdCursor: 1, delayMs: 10_000 }, log, 0)).toEqual({ cursor: 1, horizon: 0, ahead: true });
  });

  it('ahead clears once the delay catches up', () => {
    const cs = { mode: 'hold' as const, holdCursor: 4, delayMs: 10_000 };
    expect(effectiveCursor(cs, log, 14_999).ahead).toBe(true);
    expect(effectiveCursor(cs, log, 15_000).ahead).toBe(false);
  });
});

describe('caster defaults', () => {
  it('defaultCasterState', () => {
    expect(defaultCasterState()).toEqual({
      matchupId: null,
      focusId: null,
      scene: 'scoreboard',
      lang: 'en',
      visible: true,
      delayMs: DEFAULT_CASTER_DELAY_MS,
      mode: 'follow',
      holdCursor: 0,
      layout: { anchor: 'top-center', offsetX: 0, offsetY: 32, scale: 100 },
    });
    expect(defaultCasterState(5000).delayMs).toBe(5000);
    expect(SCENES).toContain('bracket');
    expect(MAX_DELAY_MS).toBeGreaterThan(DEFAULT_CASTER_DELAY_MS);
  });
});
