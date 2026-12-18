import { describe, expect, it } from 'vitest';
import {
  EventInputSchema,
  Projector,
  breaksPickerRule,
  configSeedEvents,
  firstKillerAfter,
  hasMatchData,
  reduce,
  resolvePickChange,
  validateAgainstState,
  type AB,
  type EventInput,
  type GamePickChange,
} from '../src';
import { LogBuilder, basicSetup, ref, halfResultText, gameResultText, participantCallText } from './helpers';

const rule = (on: boolean): EventInput => ({ type: 'config.set', payload: { pickerPlaysKillerFirst: on } });
const pool: EventInput = { type: 'config.set', payload: { killers: [{ id: 'nurse', name: { primary: 'Nurse', ja: 'ナース' } }] } };
const setPick = (change: GamePickChange, game = 0): EventInput => ({ type: 'game.setPick', payload: { matchupId: 'm1', game, ...change } });
const picks = (pickedBy: AB | null, game = 0) => setPick({ pickedBy }, game);
const side = (killer: AB | null, half: 0 | 1 = 0): EventInput => ({ type: 'half.setKiller', payload: { ref: ref('m1', 0, half), killer } });
const gen: EventInput = { type: 'metric.inc', payload: { ref: ref('m1'), metric: 'gens', delta: 1 } };

function proj(...extra: EventInput[]) {
  const log = new LogBuilder();
  log.addAll([...basicSetup(), pool, ...extra]);
  const p = new Projector(log.entries);
  const step = new Projector();
  for (const e of log.entries) step.append([e]);
  expect(step.state).toEqual(p.state);
  return p;
}
const game = (p: Projector, i = 0) => p.state.matchups.m1!.games[i]!;
const sides = (...evs: EventInput[]) => game(proj(...evs)).halves.map((h) => h.killer);

describe('picking team', () => {
  it('is optional, set with or without a killer, and cleared with null', () => {
    expect(EventInputSchema.safeParse(picks('a')).success).toBe(true);
    expect(EventInputSchema.safeParse(picks(null)).success).toBe(true);
    expect(EventInputSchema.safeParse(setPick({ pickedBy: 'draw' as AB })).success).toBe(false);
    expect(validateAgainstState(proj(), picks('a'))).toBeNull();
    expect(validateAgainstState(proj(), picks('a', 5))).toBe('unknown_game');
    expect(game(proj()).pickedBy).toBeNull();
    const p = proj(setPick({ killerId: 'nurse', pickedBy: 'b' }), setPick({ killerId: null }));
    expect(game(p)).toMatchObject({ killerPick: null, pickedBy: 'b' });
    expect(game(proj(picks('b'), picks(null))).pickedBy).toBeNull();
  });
  it('resolvePickChange leaves out a team that is already set', () => {
    const p = proj(picks('a'));
    const r = (chosen: GamePickChange) => resolvePickChange(p.state.config, game(p), chosen);
    expect(r({ pickedBy: 'a' })).toEqual({});
    expect(r({ pickedBy: 'b' })).toEqual({ pickedBy: 'b' });
    expect(r({ pickedBy: null, killerId: 'nurse' })).toEqual({ pickedBy: null, killerId: 'nurse' });
  });
  it('says nothing about the sides while the rule is off', () => {
    expect(sides(picks('a'))).toEqual([null, null]);
    expect(sides(side('b'), picks('a'))).toEqual(['b', 'a']);
  });
});

describe('rule: the picking team plays killer first', () => {
  it('fills in the sides and follows the picking team until play data exists', () => {
    expect(sides(rule(true), picks('a'))).toEqual(['a', 'b']);
    expect(sides(rule(true), picks('a'), picks('b'))).toEqual(['b', 'a']);
    expect(sides(rule(true), picks('a'), picks(null))).toEqual([null, null]);
    expect(sides(rule(true), picks('a'), gen, picks('b'))).toEqual(['a', 'b']);
    expect(sides(rule(true), picks('a', 1))).toEqual([null, null]); // another game
  });
  it('keeps a flipped order when other picks change', () => {
    const flipped = [rule(true), picks('a'), side('a', 1)];
    expect(sides(...flipped)).toEqual(['b', 'a']);
    expect(sides(...flipped, setPick({ killerId: 'nurse' }))).toEqual(['b', 'a']);
    expect(sides(...flipped, setPick({ killerId: 'nurse', pickedBy: 'a' }))).toEqual(['b', 'a']);
    expect(sides(...flipped, picks(null))).toEqual(['b', 'a']);
    const p = proj(...flipped);
    expect(breaksPickerRule(p.state.config, game(p))).toBe(true);
    expect(breaksPickerRule(proj(picks('a'), side('b')).state.config, game(p))).toBe(false);
  });
  it('switching it on fills only games without sides and play data; off and unrelated saves change nothing', () => {
    expect(sides(picks('a'), rule(true))).toEqual(['a', 'b']);
    expect(sides(picks('a'), side('b'), rule(true))).toEqual(['b', 'a']);
    expect(sides(picks('a'), gen, rule(true))).toEqual([null, null]);
    expect(sides(rule(true), picks('a'), rule(false))).toEqual(['a', 'b']);
    expect(sides(rule(true), picks('a'), side('b'), rule(true), pool)).toEqual(['b', 'a']);
  });
  it('one undo takes back the pick and the sides', () => {
    const log = new LogBuilder();
    log.addAll([...basicSetup(), rule(true), picks('a'), picks('b')]);
    log.add({ type: 'revoke', payload: { seq: log.seq } });
    const g = reduce(log.entries).matchups.m1!.games[0]!;
    expect([g.pickedBy, ...g.halves.map((h) => h.killer)]).toEqual(['a', 'a', 'b']);
  });
  it('firstKillerAfter previews what is applied', () => {
    const starts: EventInput[][] = [[], [picks('a')], [picks('b'), side('a')], [side('b')], [picks('a'), gen], [side('a'), side(null, 1)]];
    for (const on of [true, false])
      for (const start of starts)
        for (const pickedBy of ['a', 'b', null] as const) {
          const before = proj(rule(on), ...start);
          const after = game(proj(rule(on), ...start, picks(pickedBy)));
          expect(firstKillerAfter(before.state.config, game(before), { pickedBy })).toBe(after.halves[0].killer);
        }
  });
  it('planned sides are not play data, and the rule is copied into rehearsals', () => {
    const p = proj(rule(true), picks('a'));
    expect(hasMatchData(p.state.matchups.m1!)).toBe(false);
    const seeded = new LogBuilder();
    seeded.addAll(configSeedEvents(p.state));
    expect(reduce(seeded.entries).config.pickerPlaysKillerFirst).toBe(true);
  });
});

describe('texts', () => {
  it('matchup call says who plays killer in the 1st half, per game or for the whole matchup', () => {
    const { state } = proj(rule(true), picks('a'), picks('b', 1), picks('a', 2), { type: 'game.declareWinner', payload: { matchupId: 'm1', game: 0, winner: 'a' } });
    expect(participantCallText(state, 'm1', 'en', { game: 1 })).toContain('Set 2\nT2 plays killer in the 1st half');
    expect(participantCallText(state, 'm1', 'en')!.split('\n').slice(1)).toEqual(['T1 vs T2', 'Set 2: T2 plays killer in the 1st half', 'Set 3: T1 plays killer in the 1st half']);
    expect(participantCallText(state, 'm1', 'ja')).toContain('第2セット：T2が第1試合のキラー側を担当します');
  });
  it('audience results name the team that picked the killer', () => {
    const { state } = proj(rule(true), setPick({ killerId: 'nurse', pickedBy: 'a' }), picks('b', 1));
    expect(halfResultText(state, 'm1', 0, 0, 'en')!.text).toContain('result | Killer pick: Nurse (picked by T1) | Killer: T1');
    expect(gameResultText(state, 'm1', 0, 'ja')!.text).toContain('第1セットの結果｜使用キラー：ナース（T1が選択）｜T1（発電機：');
    expect(gameResultText(state, 'm1', 1, 'en')!.text).toContain('Set 2 result | Killer picked by: T2 | T1: ');
    expect(gameResultText(state, 'm1', 2, 'en')!.text).not.toContain('picked');
  });
});
