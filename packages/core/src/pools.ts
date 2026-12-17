import { hasGameData, text } from './selectors';
import type { AB, EventConfig, Game, KillerDef, Lang, MapDef } from './types';

// Killer / map pools. Both are optional and set by the organizer; staff pick from them per game.

type Pools = Pick<EventConfig, 'killers' | 'maps'>;
type PickerRule = Pick<EventConfig, 'pickerPlaysKillerFirst'>;

export const killerById = (config: Pools, id: string | null | undefined): KillerDef | undefined =>
  id ? config.killers.find((k) => k.id === id) : undefined;
export const mapById = (config: Pools, id: string | null | undefined): MapDef | undefined =>
  id ? config.maps.find((m) => m.id === id) : undefined;

/** Maps that may be picked together with a killer. No killer, or one without `mapIds`, allows the whole pool. */
export function mapsForKiller(config: Pools, killerId: string | null | undefined): MapDef[] {
  const ids = killerById(config, killerId)?.mapIds;
  return ids ? config.maps.filter((m) => ids.includes(m.id)) : config.maps;
}

export interface GamePickChange {
  killerId?: string | null;
  mapId?: string | null;
  /** Side whose team picked the killer. */
  pickedBy?: AB | null;
}

/**
 * The `game.setPick` change for choosing a killer: a map that doesn't go with the new killer is
 * cleared, and a killer with exactly one possible map brings that map along.
 */
export function killerPickChange(config: Pools, game: Game, killerId: string | null): GamePickChange {
  const killer = killerById(config, killerId);
  if (!killer?.mapIds) return { killerId };
  const allowed = mapsForKiller(config, killerId);
  const current = game.mapPick?.id;
  if (current && allowed.some((m) => m.id === current)) return { killerId };
  if (allowed.length === 1) return { killerId, mapId: allowed[0]!.id };
  return current ? { killerId, mapId: null } : { killerId };
}

/**
 * The whole `game.setPick` change for what staff chose in an unsaved form (omitted = not touched).
 * The map follows the killer as in `killerPickChange`, unless a map that goes with it (or none) was
 * chosen too. Values that already apply are left out, so `{}` means there is nothing to save.
 */
export function resolvePickChange(config: Pools, game: Game, chosen: GamePickChange): GamePickChange {
  const { killerId, mapId } = chosen;
  const current = game.killerPick?.id ?? null;
  const newKiller = killerId !== undefined && killerId !== current && (killerId === null || !!killerById(config, killerId));
  const change = newKiller ? killerPickChange(config, game, killerId) : {};
  const maps = mapsForKiller(config, newKiller ? killerId : current);
  if (mapId === null || maps.some((m) => m.id === mapId)) change.mapId = mapId;
  // A map typed in older logs has no id, so clearing it is a change.
  const unchanged = change.mapId === null ? !game.mapPick && !game.map : change.mapId === game.mapPick?.id;
  if (unchanged) delete change.mapId;
  if (chosen.pickedBy !== undefined && chosen.pickedBy !== game.pickedBy) change.pickedBy = chosen.pickedBy;
  return change;
}

export type GamePicks = Pick<Game, 'killerPick' | 'mapPick' | 'map' | 'pickedBy'>;

/** A game's picks once `change` is applied. Ids that are not in the pools are ignored. */
export function picksAfter(config: Pools, game: GamePicks, change: GamePickChange): GamePicks {
  const out: GamePicks = { killerPick: game.killerPick, mapPick: game.mapPick, map: game.map, pickedBy: game.pickedBy };
  if (change.pickedBy !== undefined) out.pickedBy = change.pickedBy;
  if (change.killerId === null) out.killerPick = null;
  const k = killerById(config, change.killerId);
  if (k) out.killerPick = { id: k.id, name: k.name };
  if (change.mapId === null) {
    out.mapPick = null;
    out.map = '';
  }
  const mp = mapById(config, change.mapId);
  if (mp) {
    out.mapPick = { id: mp.id, name: mp.name };
    out.map = mp.name.primary;
  }
  return out;
}

/** The side that plays killer in the first half by the event rule; null if the rule is off or nobody is set as picking. */
export const ruleFirstKiller = (config: PickerRule, g: Pick<Game, 'pickedBy'>): AB | null => (config.pickerPlaysKillerFirst ? g.pickedBy : null);

/** The killer sides of a game are set the other way round than the event rule says. */
export function breaksPickerRule(config: PickerRule, g: Game): boolean {
  const rule = ruleFirstKiller(config, g);
  return rule !== null && g.halves[0].killer !== null && g.halves[0].killer !== rule;
}

/**
 * Who plays killer in the first half once `change` is applied. Under the event rule the sides follow
 * the picking team when it changes, but never once the game has play data (stats are credited by side).
 */
export function firstKillerAfter(config: Pools & PickerRule, game: Game, change: GamePickChange): AB | null {
  const current = game.halves[0].killer;
  const before = ruleFirstKiller(config, game);
  const after = ruleFirstKiller(config, picksAfter(config, game, change));
  if (before === after || hasGameData(game)) return current;
  return after ?? (current === before ? null : current);
}

/** Name of the killer picked for a game, or ''. */
export const gameKillerName = (g: GamePicks, lang: Lang): string => (g.killerPick ? text(g.killerPick.name, lang) : '');
/** Name of the map of a game (picked, or typed in older logs), or ''. */
export const gameMapName = (g: GamePicks, lang: Lang): string => (g.mapPick ? text(g.mapPick.name, lang) : g.map.trim());
