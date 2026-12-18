import { describe, expect, it } from 'vitest';
import { authorize, isGameLocked, Projector, validateAgainstState, type EventInput, type GamePickChange } from '../src';
import { LogBuilder, basicSetup, ref } from './helpers';

const pool: EventInput = { type: 'config.set', payload: { killers: [{ id: 'nurse', name: { primary: 'Nurse' } }, { id: 'hag', name: { primary: 'Hag' } }] } };
const rule: EventInput = { type: 'config.set', payload: { pickerPlaysKillerFirst: true } };
const lock = (half: 0 | 1 = 0, locked = true, game = 0): EventInput => ({ type: 'half.setLock', payload: { ref: ref('m1', game, half), locked } });
const killer = (k: 'a' | 'b' | null, half: 0 | 1 = 0): EventInput => ({ type: 'half.setKiller', payload: { ref: ref('m1', 0, half), killer: k } });
const inc = (half: 0 | 1 = 0): EventInput => ({ type: 'metric.inc', payload: { ref: ref('m1', 0, half), metric: 'gens', delta: 1 } });
const setPick = (change: GamePickChange): EventInput => ({ type: 'game.setPick', payload: { matchupId: 'm1', game: 0, ...change } });
const timer = (type: 'timer.start' | 'timer.stop'): EventInput => ({ type, payload: { ref: ref('m1'), metric: 'chase' } });
const penalty: EventInput = { type: 'half.setPenalty', payload: { ref: ref('m1'), killer: 0.5 } };
const penaltiesOn: EventInput = {
  type: 'config.set',
  payload: {
    hookPenalty: { enabled: true, unit: 0.5 },
    customMetrics: [{ id: 'chase', label: { primary: 'Chase' }, kind: 'time', side: 'survivor', min: 0, max: 60_000 }],
  },
};

function proj(...extra: EventInput[]): Projector {
  const log = new LogBuilder();
  log.addAll([...basicSetup(), pool, penaltiesOn, ...extra]);
  return new Projector(log.entries);
}
const v = (p: Projector, ev: EventInput) => validateAgainstState(p, ev);
const half = (p: Projector, h: 0 | 1 = 0) => p.state.matchups.m1!.games[0]!.halves[h];

describe('half.setLock', () => {
  it('locks and unlocks one half, and undo takes it back', () => {
    const log = new LogBuilder();
    log.addAll([...basicSetup(), lock(1)]);
    const p = new Projector(log.entries);
    expect(half(p, 1).locked).toBe(true);
    expect(half(p, 0).locked).toBeUndefined();
    p.append([log.add(lock(1, false))]);
    expect(half(p, 1).locked).toBeUndefined();
    const undo = log.add({ type: 'revoke', payload: { seq: log.seq } });
    p.append([undo]);
    expect(half(p, 1).locked).toBe(true);
  });

  it('rejects no-op locks and locking with a running timer', () => {
    expect(v(proj(), lock())).toBeNull();
    expect(v(proj(), lock(0, false))).toBe('half_not_locked');
    expect(v(proj(lock()), lock())).toBe('half_locked');
    expect(v(proj(lock()), lock(0, false))).toBeNull();
    expect(v(proj(), lock(0, true, 7))).toBe('unknown_half');
    expect(v(proj(killer('a'), timer('timer.start')), lock())).toBe('timer_running');
  });

  it('an inputter needs the claim, like other input', () => {
    const p = proj();
    const ctx = (claims: [string, string][]) => ({ role: 'inputter' as const, linkId: 'me', claims: new Map(claims), lookup: (s: number) => p.bySeq(s) });
    expect(authorize(lock(), ctx([['m1', 'me']]))).toBeNull();
    expect(authorize(lock(), ctx([]))).toBe('claim_required');
  });
});

describe('a locked half', () => {
  it('refuses stats, penalties and its killer side', () => {
    const p = proj(killer('a'), lock());
    expect(v(p, inc())).toBe('half_locked');
    expect(v(p, { type: 'metric.set', payload: { ref: ref('m1'), metric: 'gens', value: 2 } })).toBe('half_locked');
    expect(v(p, timer('timer.start'))).toBe('half_locked');
    expect(v(p, penalty)).toBe('half_locked');
    expect(v(p, killer('b'))).toBe('half_locked');
    expect(v(p, killer(null))).toBe('half_locked');
    // The other half is still open.
    expect(v(p, inc(1))).toBeNull();
  });

  it('still lets a running timer be stopped', () => {
    // Only reachable through undo/redo, since locking needs stopped timers.
    const log = new LogBuilder();
    log.addAll([...basicSetup(), penaltiesOn, killer('a'), timer('timer.start'), timer('timer.stop'), lock()]);
    log.add({ type: 'revoke', payload: { seq: log.seq - 1 } });
    const p = new Projector(log.entries);
    expect(half(p).timers.chase).toBeDefined();
    expect(v(p, timer('timer.stop'))).toBeNull();
  });

  it("blocks the other half's side change only when it would move the locked side", () => {
    const p = proj(killer('a'), lock(0));
    // Half 2 already has b as killer, so choosing b there changes nothing in half 1.
    expect(v(p, killer('b', 1))).toBeNull();
    expect(v(p, killer('a', 1))).toBe('half_locked');
    // Clearing half 2's side leaves half 1 as is.
    expect(v(p, killer(null, 1))).toBeNull();
  });
});

describe('the set pick', () => {
  it('is locked once both halves are locked', () => {
    const one = proj(lock(0));
    expect(isGameLocked(one.state.matchups.m1!.games[0]!)).toBe(false);
    expect(v(one, setPick({ killerId: 'nurse' }))).toBeNull();
    const both = proj(lock(0), lock(1));
    expect(isGameLocked(both.state.matchups.m1!.games[0]!)).toBe(true);
    expect(v(both, setPick({ killerId: 'nurse' }))).toBe('game_locked');
    expect(v(both, { type: 'game.setMap', payload: { matchupId: 'm1', game: 0, map: '' } })).toBe('game_locked');
    // Other sets are unaffected.
    expect(v(both, { type: 'game.setPick', payload: { matchupId: 'm1', game: 1, killerId: 'nurse' } })).toBeNull();
  });

  it('cannot move the killer sides of a locked half under the picker rule', () => {
    const p = proj(rule, lock(0));
    // With no game data yet, a new picking team would set the sides; half 1 is locked.
    expect(v(p, setPick({ pickedBy: 'a' }))).toBe('half_locked');
    expect(v(p, setPick({ killerId: 'hag' }))).toBeNull();
  });
});
