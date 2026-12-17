import { metricById } from './metrics';
import { penaltiesOn } from './penalties';
import { killerById, mapById, mapsForKiller } from './pools';
import type { EventInput } from './schema';
import type { Projector } from './reducer';
import type { Slot, TournamentState } from './types';

/**
 * Validate an (already schema-checked) event against the current head state.
 * Returns an error code, or null if the event may be appended.
 */
export function validateAgainstState(proj: Projector, ev: EventInput): string | null {
  const s: TournamentState = proj.state;
  const half = (ref: { matchupId: string; game: number; half: 0 | 1 }) =>
    s.matchups[ref.matchupId]?.games[ref.game]?.halves[ref.half];
  const slotOk = (slot: Slot, selfId: string) =>
    slot.kind === 'team'
      ? slot.teamId === null || !!s.teams[slot.teamId]
      : slot.matchupId !== selfId && !!s.matchups[slot.matchupId];

  switch (ev.type) {
    case 'config.set': {
      const ids = new Set<string>();
      for (const m of ev.payload.customMetrics ?? []) {
        if (ids.has(m.id)) return 'duplicate_metric';
        if (m.min > m.max) return 'invalid_metric_range';
        ids.add(m.id);
      }
      const { killers = s.config.killers, maps = s.config.maps } = ev.payload;
      const mapIds = new Set(maps.map((m) => m.id));
      if (mapIds.size !== maps.length) return 'duplicate_map';
      if (new Set(killers.map((k) => k.id)).size !== killers.length) return 'duplicate_killer';
      if (killers.some((k) => k.mapIds?.some((m) => !mapIds.has(m)))) return 'unknown_map';
      return null;
    }
    case 'team.upsert':
    case 'stage.upsert':
      return null;
    case 'team.remove':
      return s.teams[ev.payload.id] ? null : 'unknown_team';
    case 'stage.remove':
      return s.stages[ev.payload.id] ? null : 'unknown_stage';
    case 'group.upsert':
      if (!s.stages[ev.payload.stageId]) return 'unknown_stage';
      if (ev.payload.teamIds.some((t) => !s.teams[t])) return 'unknown_team';
      if (new Set(ev.payload.teamIds).size !== ev.payload.teamIds.length) return 'duplicate_team';
      return null;
    case 'group.remove':
      return s.groups[ev.payload.id] ? null : 'unknown_group';
    case 'matchup.upsert': {
      const p = ev.payload;
      if (!s.stages[p.stageId]) return 'unknown_stage';
      if (p.groupId && s.groups[p.groupId]?.stageId !== p.stageId) return 'unknown_group';
      if (!slotOk(p.slotA, p.id) || !slotOk(p.slotB, p.id)) return 'invalid_slot';
      return null;
    }
    case 'matchup.remove':
      return s.matchups[ev.payload.id] ? null : 'unknown_matchup';
    case 'slot.override':
      if (!s.matchups[ev.payload.matchupId]) return 'unknown_matchup';
      if (ev.payload.teamId !== null && !s.teams[ev.payload.teamId]) return 'unknown_team';
      return null;
    case 'half.setKiller':
      return half(ev.payload.ref) ? null : 'unknown_half';
    case 'metric.inc':
    case 'metric.set':
    case 'timer.start':
    case 'timer.stop': {
      const h = half(ev.payload.ref);
      if (!h) return 'unknown_half';
      const def = metricById(s.config, ev.payload.metric);
      if (!def) return 'unknown_metric';
      const cur = h.values[def.id] ?? 0;
      if (ev.type === 'metric.inc') {
        if (h.timers[def.id] !== undefined) return 'timer_running';
        const next = cur + ev.payload.delta;
        if (next < def.min || next > def.max) return 'out_of_range';
      } else if (ev.type === 'metric.set') {
        if (ev.payload.value < def.min || ev.payload.value > def.max) return 'out_of_range';
      } else if (def.kind !== 'time') return 'not_a_timer';
      else if (ev.type === 'timer.start' && h.timers[def.id] !== undefined) return 'timer_running';
      else if (ev.type === 'timer.stop' && h.timers[def.id] === undefined) return 'timer_not_running';
      return null;
    }
    case 'half.setPenalty':
      if (!half(ev.payload.ref)) return 'unknown_half';
      return penaltiesOn(s.config) ? null : 'penalties_off';
    case 'game.setPick': {
      const { matchupId, game, killerId, mapId } = ev.payload;
      const g = s.matchups[matchupId]?.games[game];
      if (!g) return 'unknown_game';
      if (killerId && !killerById(s.config, killerId)) return 'unknown_killer';
      if (mapId && !mapById(s.config, mapId)) return 'unknown_map';
      // The combination after this change must be one the organizer allows.
      const k = killerId === undefined ? g.killerPick?.id : killerId;
      const m = mapId === undefined ? g.mapPick?.id : mapId;
      if (m && killerById(s.config, k)?.mapIds && !mapsForKiller(s.config, k).some((x) => x.id === m)) return 'map_not_allowed';
      return null;
    }
    case 'game.setMap':
      if (!s.matchups[ev.payload.matchupId]?.games[ev.payload.game]) return 'unknown_game';
      // With a map pool, maps are picked from it (clearing is always fine).
      return ev.payload.map.trim() && s.config.maps.length ? 'map_pool_only' : null;
    case 'game.declareWinner':
      return s.matchups[ev.payload.matchupId]?.games[ev.payload.game] ? null : 'unknown_game';
    case 'matchup.setLive': {
      const m = s.matchups[ev.payload.matchupId];
      if (!m) return 'unknown_matchup';
      if (ev.payload.live && !m.games[ev.payload.live.game]) return 'unknown_game';
      return null;
    }
    case 'matchup.declareWinner':
      return s.matchups[ev.payload.matchupId] ? null : 'unknown_matchup';
    case 'stage.declareResults': {
      const p = ev.payload;
      if (!s.stages[p.stageId]) return 'unknown_stage';
      if (p.groupId && s.groups[p.groupId]?.stageId !== p.stageId) return 'unknown_group';
      if ([...(p.ranks ?? []), ...(p.advancers ?? [])].some((t) => !s.teams[t])) return 'unknown_team';
      return null;
    }
    case 'texts.set':
      return null;
    case 'revoke': {
      const t = proj.bySeq(ev.payload.seq);
      if (!t) return 'unknown_entry';
      if (!proj.isActive(t.seq)) return 'already_revoked';
      return null;
    }
  }
}
