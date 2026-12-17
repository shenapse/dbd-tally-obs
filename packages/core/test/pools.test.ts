import { describe, expect, it } from 'vitest';
import {
  EventInputSchema,
  Projector,
  configSeedEvents,
  gameKillerName,
  gameMapName,
  killerPickChange,
  mapsForKiller,
  participantCallText,
  picksAfter,
  reduce,
  resolvePickChange,
  validateAgainstState,
  type EventInput,
  type GamePickChange,
} from '../src';
import { LogBuilder, basicSetup } from './helpers';

const maps = [
  { id: 'lery', name: { primary: "Léry's", ja: 'レリー記念研究所' } },
  { id: 'coal', name: { primary: 'Coal Tower' } },
  { id: 'game', name: { primary: 'The Game' } },
];
const killers = [
  { id: 'nurse', name: { primary: 'Nurse', ja: 'ナース' }, mapIds: ['coal', 'game'] },
  { id: 'doctor', name: { primary: 'Doctor' }, mapIds: ['lery'] },
  { id: 'trapper', name: { primary: 'Trapper' } },
];
const pools: EventInput = { type: 'config.set', payload: { killers, maps } };
const setPick = (change: GamePickChange, game = 0): EventInput => ({ type: 'game.setPick', payload: { matchupId: 'm1', game, ...change } });

function proj(...extra: EventInput[]) {
  const log = new LogBuilder();
  log.addAll([...basicSetup(), pools, ...extra]);
  return new Projector(log.entries);
}
const v = (ev: EventInput, ...extra: EventInput[]) => validateAgainstState(proj(...extra), ev);
const game = (p: Projector, i = 0) => p.state.matchups.m1!.games[i]!;

describe('pool config', () => {
  it('schema: pools are optional, a restricted killer needs at least one map', () => {
    expect(EventInputSchema.safeParse(pools).success).toBe(true);
    expect(EventInputSchema.safeParse({ type: 'config.set', payload: {} }).success).toBe(true);
    expect(EventInputSchema.safeParse({ type: 'config.set', payload: { killers: [{ ...killers[0], mapIds: [] }] } }).success).toBe(false);
    expect(EventInputSchema.safeParse(setPick({})).success).toBe(false);
    expect(EventInputSchema.safeParse(setPick({ mapId: null })).success).toBe(true);
  });

  it('validates ids and killer → map references, also when only one list changes', () => {
    expect(v(pools)).toBeNull();
    expect(v({ type: 'config.set', payload: { killers: [killers[0]!, killers[0]!] } })).toBe('duplicate_killer');
    expect(v({ type: 'config.set', payload: { maps: [...maps, maps[0]!] } })).toBe('duplicate_map');
    expect(v({ type: 'config.set', payload: { killers: [{ id: 'x', name: { primary: 'X' }, mapIds: ['zz'] }] } })).toBe('unknown_map');
    expect(v({ type: 'config.set', payload: { maps: [maps[0]!] } })).toBe('unknown_map');
    expect(v({ type: 'config.set', payload: { killers: [], maps: [] } })).toBeNull();
  });
});

describe('game.setPick', () => {
  it('only accepts pool entries in an allowed combination', () => {
    expect(v(setPick({ killerId: 'nurse', mapId: 'coal' }))).toBeNull();
    expect(v(setPick({ killerId: 'nurse', mapId: 'game' }))).toBeNull();
    expect(v(setPick({ killerId: 'nurse', mapId: 'lery' }))).toBe('map_not_allowed');
    expect(v(setPick({ killerId: 'trapper', mapId: 'lery' }))).toBeNull();
    expect(v(setPick({ mapId: 'lery' }))).toBeNull();
    expect(v(setPick({ killerId: 'zz' }))).toBe('unknown_killer');
    expect(v(setPick({ mapId: 'zz' }))).toBe('unknown_map');
    expect(v(setPick({ killerId: 'nurse' }, 3))).toBe('unknown_game');
  });

  it('checks a partial change against the pick already made', () => {
    const nurse = setPick({ killerId: 'nurse', mapId: 'coal' });
    expect(v(setPick({ mapId: 'lery' }), nurse)).toBe('map_not_allowed');
    expect(v(setPick({ killerId: 'doctor' }), nurse)).toBe('map_not_allowed');
    expect(v(setPick({ killerId: 'doctor', mapId: null }), nurse)).toBeNull();
    expect(v(setPick({ killerId: null }), nurse)).toBeNull();
    // other games are independent
    expect(v(setPick({ killerId: 'doctor' }, 1), nurse)).toBeNull();
  });

  it('sets, partially changes and clears', () => {
    const p = proj(setPick({ killerId: 'nurse', mapId: 'coal' }), setPick({ mapId: 'game' }));
    expect(game(p)).toMatchObject({ map: 'The Game', killerPick: { id: 'nurse' }, mapPick: { id: 'game' } });
    expect(gameKillerName(game(p), 'ja')).toBe('ナース');
    const q = proj(setPick({ killerId: 'nurse', mapId: 'coal' }), setPick({ mapId: null }));
    expect(game(q)).toMatchObject({ map: '', killerPick: { id: 'nurse' }, mapPick: null });
    expect(game(q, 1)).toMatchObject({ killerPick: null, mapPick: null });
  });

  it('names follow renames and survive removal from the pool', () => {
    const renamed: EventInput = { type: 'config.set', payload: { maps: [maps[0]!, { id: 'coal', name: { primary: 'Coal 2' } }, maps[2]!] } };
    const p = proj(setPick({ killerId: 'nurse', mapId: 'coal' }), renamed);
    expect(game(p)).toMatchObject({ map: 'Coal 2', mapPick: { name: { primary: 'Coal 2' } } });
    const q = proj(setPick({ killerId: 'nurse', mapId: 'coal' }), renamed, { type: 'config.set', payload: { killers: [], maps: [] } });
    expect([gameKillerName(game(q), 'en'), gameMapName(game(q), 'en')]).toEqual(['Nurse', 'Coal 2']);
  });

  it('undo restores the previous pick; incremental state equals a full reduce', () => {
    const log = new LogBuilder();
    const p = new Projector();
    const add = (e: EventInput) => {
      p.append([log.add(e)]);
      expect(p.state).toEqual(reduce(log.entries));
    };
    [...basicSetup(), pools, setPick({ killerId: 'nurse', mapId: 'coal' }), setPick({ killerId: 'doctor', mapId: 'lery' })].forEach(add);
    add({ type: 'revoke', payload: { seq: log.seq } });
    expect(game(p)).toMatchObject({ killerPick: { id: 'nurse' }, mapPick: { id: 'coal' } });
    add({ type: 'config.set', payload: { killers, maps: maps.map((m) => ({ ...m, name: { primary: m.id } })) } });
    expect(game(p).map).toBe('coal');
  });
});

describe('free-text maps', () => {
  const typed = (map: string): EventInput => ({ type: 'game.setMap', payload: { matchupId: 'm1', game: 0, map } });
  it('are refused once a map pool exists, but old logs still show them until a map is picked', () => {
    expect(v(typed('Haddonfield'))).toBe('map_pool_only');
    expect(v(typed(''))).toBeNull();
    expect(v(typed('Haddonfield'), { type: 'config.set', payload: { killers: [], maps: [] } })).toBeNull();
    expect(gameMapName(game(proj(typed('Haddonfield'))), 'en')).toBe('Haddonfield');
    const p = proj(typed('Haddonfield'), setPick({ mapId: 'lery' }));
    expect(gameMapName(game(p), 'ja')).toBe('レリー記念研究所');
  });
});

describe('helpers', () => {
  const { config } = proj().state;
  it('mapsForKiller', () => {
    expect(mapsForKiller(config, 'nurse').map((m) => m.id)).toEqual(['coal', 'game']);
    expect(mapsForKiller(config, 'trapper')).toHaveLength(3);
    expect(mapsForKiller(config, null)).toHaveLength(3);
  });
  it('killerPickChange keeps, clears or brings along the map', () => {
    const coal = game(proj(setPick({ mapId: 'coal' })));
    const lery = game(proj(setPick({ mapId: 'lery' })));
    const none = game(proj());
    expect(killerPickChange(config, coal, 'nurse')).toEqual({ killerId: 'nurse' });
    expect(killerPickChange(config, lery, 'nurse')).toEqual({ killerId: 'nurse', mapId: null });
    expect(killerPickChange(config, none, 'nurse')).toEqual({ killerId: 'nurse' });
    expect(killerPickChange(config, coal, 'doctor')).toEqual({ killerId: 'doctor', mapId: 'lery' });
    expect(killerPickChange(config, coal, 'trapper')).toEqual({ killerId: 'trapper' });
    expect(killerPickChange(config, coal, null)).toEqual({ killerId: null });
  });
  it('resolvePickChange turns a form into one change', () => {
    const r = (chosen: GamePickChange, ...before: EventInput[]) => resolvePickChange(config, game(proj(...before)), chosen);
    const nurseCoal = setPick({ killerId: 'nurse', mapId: 'coal' });
    const trapperLery = setPick({ killerId: 'trapper', mapId: 'lery' });
    // nothing touched, or chosen back to what it was
    expect(r({}, nurseCoal)).toEqual({});
    expect(r({ killerId: 'nurse', mapId: 'coal' }, nurseCoal)).toEqual({});
    expect(r({ killerId: null, mapId: null })).toEqual({});
    // the map follows the killer
    expect(r({ killerId: 'trapper' }, nurseCoal)).toEqual({ killerId: 'trapper' });
    expect(r({ killerId: 'doctor' }, nurseCoal)).toEqual({ killerId: 'doctor', mapId: 'lery' });
    expect(r({ killerId: 'nurse' }, trapperLery)).toEqual({ killerId: 'nurse', mapId: null });
    // a chosen map wins if it goes with the killer, else it is dropped
    expect(r({ killerId: 'nurse', mapId: 'game' }, trapperLery)).toEqual({ killerId: 'nurse', mapId: 'game' });
    expect(r({ killerId: 'doctor', mapId: 'game' }, nurseCoal)).toEqual({ killerId: 'doctor', mapId: 'lery' });
    expect(r({ killerId: 'doctor', mapId: null }, nurseCoal)).toEqual({ killerId: 'doctor', mapId: null });
    expect(r({ mapId: 'game' }, nurseCoal)).toEqual({ mapId: 'game' });
    expect(r({ mapId: 'lery' }, nurseCoal)).toEqual({});
    // entries that left the pool meanwhile are ignored
    expect(r({ killerId: 'zz', mapId: 'zz' }, nurseCoal)).toEqual({});
    // a typed map can be cleared
    const typed = game(proj({ type: 'config.set', payload: { killers: [], maps: [] } }, { type: 'game.setMap', payload: { matchupId: 'm1', game: 0, map: 'Haddonfield' } }, pools));
    expect(resolvePickChange(config, typed, { mapId: null })).toEqual({ mapId: null });
  });
  it('every resolved change is accepted and previewed as applied', () => {
    const killerIds = [undefined, null, 'nurse', 'doctor', 'trapper'];
    const mapIds = [undefined, null, 'lery', 'coal', 'game'];
    const starts: EventInput[][] = [[], [setPick({ killerId: 'nurse', mapId: 'coal' })], [setPick({ killerId: 'trapper', mapId: 'lery' })], [setPick({ mapId: 'game' })]];
    for (const start of starts)
      for (const killerId of killerIds)
        for (const mapId of mapIds) {
          const before = game(proj(...start));
          const change = resolvePickChange(config, before, { killerId, mapId });
          if (!Object.keys(change).length) continue;
          expect(v(setPick(change), ...start)).toBeNull();
          expect(game(proj(...start, setPick(change)))).toMatchObject(picksAfter(config, before, change));
        }
  });
  it('pools are copied into rehearsals; picks are not', () => {
    const seeded = new LogBuilder();
    seeded.addAll(configSeedEvents(proj(setPick({ killerId: 'nurse', mapId: 'coal' })).state));
    const s = reduce(seeded.entries);
    expect(s.config).toMatchObject({ killers, maps });
    expect(s.matchups.m1!.games[0]!.killerPick).toBeNull();
  });
  it('participant call names the killer and map', () => {
    const { state } = proj(setPick({ killerId: 'nurse', mapId: 'coal' }));
    expect(participantCallText(state, 'm1', 'en', { game: 0 })).toContain('Killer pick: Nurse\nMap: Coal Tower');
    expect(participantCallText(state, 'm1', 'ja', { game: 0 })).toContain('使用キラー：ナース\nマップ：Coal Tower');
  });
});
