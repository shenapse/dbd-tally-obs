import { text } from './selectors';
import type { EventConfig, Game, KillerDef, Lang, MapDef } from './types';

// Killer / map pools. Both are optional and set by the organizer; staff pick from them per game.

type Pools = Pick<EventConfig, 'killers' | 'maps'>;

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
  return change;
}

export type GamePicks = Pick<Game, 'killerPick' | 'mapPick' | 'map'>;

/** A game's picks once `change` is applied. Ids that are not in the pools are ignored. */
export function picksAfter(config: Pools, game: GamePicks, change: GamePickChange): GamePicks {
  const out: GamePicks = { killerPick: game.killerPick, mapPick: game.mapPick, map: game.map };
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

/** Name of the killer picked for a game, or ''. */
export const gameKillerName = (g: GamePicks, lang: Lang): string => (g.killerPick ? text(g.killerPick.name, lang) : '');
/** Name of the map of a game (picked, or typed in older logs), or ''. */
export const gameMapName = (g: GamePicks, lang: Lang): string => (g.mapPick ? text(g.mapPick.name, lang) : g.map.trim());
