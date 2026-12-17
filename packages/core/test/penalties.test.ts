import { describe, expect, it } from 'vitest';
import {
  EventInputSchema,
  Projector,
  compareGame,
  configSeedEvents,
  currentGameHalf,
  formatPenalty,
  gameResultText,
  groupStandings,
  halfResultText,
  hasGameData,
  isPenaltyAmount,
  reduce,
  sideTotals,
  validateAgainstState,
  type EventInput,
  type Side,
} from '../src';
import { LogBuilder, basicSetup, matchup, ref, tslot } from './helpers';

const on = (unit = 0.5, enabled = true): EventInput => ({ type: 'config.set', payload: { hookPenalty: { enabled, unit } } });
const set = (side: Side, value: number, half: 0 | 1 = 0, game = 0): EventInput => ({ type: 'half.setPenalty', payload: { ref: ref('m1', game, half), [side]: value } });
const hooks = (value: number, half: 0 | 1 = 0): EventInput => ({ type: 'metric.set', payload: { ref: ref('m1', 0, half), metric: 'hookStages', value } });
const killerA: EventInput = { type: 'half.setKiller', payload: { ref: ref('m1'), killer: 'a' } };

function state(...evs: EventInput[]) {
  const log = new LogBuilder();
  log.addAll([...basicSetup(), killerA, ...evs]);
  return reduce(log.entries);
}
const game = (...evs: EventInput[]) => state(...evs).matchups.m1!.games[0]!;
const hookRow = (...evs: EventInput[]) => {
  const s = state(...evs);
  return compareGame(s.config, s.matchups.m1!.games[0]!).find((r) => r.def.id === 'hookStages')!;
};

describe('config', () => {
  it('is off by default with a unit of 0.5, and is copied to rehearsals', () => {
    expect(state().config.hookPenalty).toEqual({ enabled: false, unit: 0.5 });
    const seeded = new LogBuilder();
    seeded.addAll(configSeedEvents(state(on(0.25))));
    expect(reduce(seeded.entries).config.hookPenalty).toEqual({ enabled: true, unit: 0.25 });
  });
  it('accepts units above 0 with at most 2 decimals', () => {
    const ok = (unit: number) => EventInputSchema.safeParse(on(unit)).success;
    for (const u of [0.01, 0.1, 0.25, 0.29, 0.5, 0.57, 1, 1.1, 12]) expect(ok(u), String(u)).toBe(true);
    for (const u of [0, -0.5, 0.005, 0.333, 12.5]) expect(ok(u), String(u)).toBe(false);
  });
});

describe('half.setPenalty', () => {
  it('keeps an amount per side, apart from the tapped count', () => {
    const h = game(on(), hooks(6), set('killer', 1), set('survivor', 0.75)).halves[0];
    expect(h.penalties).toEqual({ killer: 1, survivor: 0.75 });
    expect(h.values).toEqual({ hookStages: 6 });
  });
  it('sets both sides in one entry', () => {
    expect(game(on(), { type: 'half.setPenalty', payload: { ref: ref('m1'), killer: 0.5, survivor: 1 } }).halves[0].penalties).toEqual({ killer: 0.5, survivor: 1 });
  });
  it('leaves nothing behind when taken back, and can be undone', () => {
    expect(game(on(), set('killer', 0.5), set('survivor', 1), set('killer', 0)).halves[0].penalties).toEqual({ survivor: 1 });
    expect(game(on(), set('killer', 0.5), set('killer', 0)).halves[0]).not.toHaveProperty('penalties');
    const log = new LogBuilder();
    log.addAll([...basicSetup(), on()]);
    const { seq } = log.add(set('killer', 0.5));
    const p = new Projector(log.entries);
    expect(p.state.matchups.m1!.games[0]!.halves[0].penalties).toEqual({ killer: 0.5 });
    p.append([log.add({ type: 'revoke', payload: { seq } })]);
    expect(p.state.matchups.m1!.games[0]!.halves[0]).not.toHaveProperty('penalties');
  });
  it('counts as game data, but does not move the current half', () => {
    const s = state(on(), set('killer', 0.5, 1));
    expect(hasGameData(s.matchups.m1!.games[0]!)).toBe(true);
    expect(currentGameHalf(s.matchups.m1!)).toEqual({ game: 0, half: 0, marked: false });
  });
  it('is validated: off, unknown half, amounts', () => {
    const v = (ev: EventInput, ...extra: EventInput[]) => {
      const log = new LogBuilder();
      log.addAll([...basicSetup(), ...extra]);
      return validateAgainstState(new Projector(log.entries), ev);
    };
    expect(v(set('killer', 0.5))).toBe('penalties_off');
    expect(v(set('killer', 0.5), on(), { type: 'config.set', payload: { mode: '1v1' } })).toBe('penalties_off');
    expect(v(set('killer', 0.5), on())).toBeNull();
    expect(v(set('killer', 0.5, 0, 7), on())).toBe('unknown_half');
    for (const x of [0, 0.5, 0.75, 12]) expect([EventInputSchema.safeParse(set('killer', x)).success, isPenaltyAmount(x)], String(x)).toEqual([true, true]);
    for (const x of [-0.5, 0.125, 12.5, NaN]) expect([EventInputSchema.safeParse(set('killer', x)).success, isPenaltyAmount(x)], String(x)).toEqual([false, false]);
    expect(EventInputSchema.safeParse({ type: 'half.setPenalty', payload: { ref: ref('m1') } }).success).toBe(false);
  });
});

describe('adjusted hook stages', () => {
  it('drop for a killer side penalty and rise for a survivor side penalty', () => {
    expect(hookRow(on(), hooks(6), hooks(6, 1), set('killer', 0.5), set('survivor', 0.5, 1))).toMatchObject({
      a: { value: 5.5, penalty: { minus: 0.5, plus: 0 } },
      b: { value: 6.5, penalty: { minus: 0, plus: 0.5 } },
      diff: { side: 'b', amount: 1 },
    });
  });
  it('may leave the 0–12 range', () => {
    expect(hookRow(on(), hooks(0), hooks(12, 1), set('killer', 0.5), set('survivor', 0.5, 1))).toMatchObject({ a: { value: -0.5 }, b: { value: 12.5 } });
  });
  it('still report a count that was never entered as missing', () => {
    expect(hookRow(on(), set('killer', 0.5)).a).toEqual({ value: null, running: false, penalty: { minus: 0.5, plus: 0 } });
  });
  it('ignore penalties while the organizer has them off', () => {
    expect(hookRow(on(), hooks(6), set('killer', 0.5), on(0.5, false)).a).toMatchObject({ value: 6, penalty: null });
  });
  it('keep entered penalties when the unit changes', () => {
    expect(hookRow(on(), hooks(6), set('killer', 0.5), on(1)).a.value).toBe(5.5);
  });
  it('are used in totals and group tables', () => {
    const s = state(
      on(),
      { type: 'group.upsert', payload: { id: 'g', stageId: 's1', label: { primary: 'G' }, order: 0, teamIds: ['t1', 't2', 't3'] } },
      matchup('m1', 's1', tslot('t1'), tslot('t2'), { groupId: 'g' }),
      hooks(6),
      hooks(8, 1),
      set('killer', 0.5),
      set('survivor', 1),
    );
    expect(sideTotals(s, s.matchups.m1!, 'a').hookStages).toBe(6.5);
    const [t1, t2] = groupStandings(s, 'g');
    expect(t1).toMatchObject({ totals: { hookStages: 6.5, freshHooks: 0 }, hookPenalty: { minus: 0.5, plus: 1 } });
    expect(t2!.totals.hookStages).toBe(8);
    expect(t2).not.toHaveProperty('hookPenalty');
  });
});

describe('texts', () => {
  it('formatPenalty shows both directions', () => {
    expect(formatPenalty({ minus: 0.5, plus: 0 })).toBe('−0.5');
    expect(formatPenalty({ minus: 0, plus: 1 })).toBe('+1');
    expect(formatPenalty({ minus: 0.5, plus: 0.5 })).toBe('−0.5 +0.5');
  });
  it('results show the adjusted number with a note', () => {
    const s = state(on(), hooks(6), hooks(0, 1), set('killer', 0.5), set('killer', 0.5, 1));
    expect(halfResultText(s, 'm1', 0, 0, 'en')!.text).toContain('Hook stages: 5.5 [−0.5 penalty] / Fresh hooks: 0');
    expect(halfResultText(s, 'm1', 0, 0, 'en')!.compact).toContain('T1(K) 5.5[−0.5 pen.]/0');
    expect(halfResultText(s, 'm1', 0, 0, 'ja')!.text).toContain('フックステージ：5.5［ペナルティ−0.5］');
    expect(gameResultText(s, 'm1', 0, 'en')!.text).toContain('Hook stages: −0.5 [−0.5 penalty]');
  });
});
