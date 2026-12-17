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

/** Name of the killer picked for a game, or ''. */
export const gameKillerName = (g: Game, lang: Lang): string => (g.killerPick ? text(g.killerPick.name, lang) : '');
/** Name of the map of a game (picked, or typed in older logs), or ''. */
export const gameMapName = (g: Game, lang: Lang): string => (g.mapPick ? text(g.mapPick.name, lang) : g.map.trim());
