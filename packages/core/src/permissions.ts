import type { EventInput, EventType, LogEntry } from './schema';
import type { Role } from './types';

/** Events an inputter may append, on a matchup they have claimed. */
export const INPUT_TYPES: ReadonlySet<EventType> = new Set<EventType>([
  'half.setKiller',
  'metric.inc',
  'metric.set',
  'timer.start',
  'timer.stop',
  'half.setPenalty',
  'half.setLock',
  'game.setMap',
  'game.setPick',
  'game.declareWinner',
  'matchup.declareWinner',
  'matchup.setLive',
]);

export const CONFIG_TYPES: ReadonlySet<EventType> = new Set<EventType>([
  'config.set',
  'texts.set',
  'team.upsert',
  'team.remove',
  'stage.upsert',
  'stage.remove',
  'stage.setRules',
  'group.upsert',
  'group.remove',
  'matchup.upsert',
  'matchup.remove',
  'slot.override',
]);

/** Config events operators may not append, undo or redo. */
export const ORGANIZER_TYPES: ReadonlySet<EventType> = new Set<EventType>(['config.set', 'stage.setRules']);

export const DECLARATION_TYPES: ReadonlySet<EventType> = new Set<EventType>([
  'game.declareWinner',
  'matchup.declareWinner',
  'stage.declareResults',
]);

/** The matchup an input/declaration event belongs to, or null. Revokes resolve through their target chain. */
export function eventMatchupId(ev: EventInput, lookup?: (seq: number) => LogEntry | undefined, depth = 0): string | null {
  switch (ev.type) {
    case 'half.setKiller':
    case 'metric.inc':
    case 'metric.set':
    case 'timer.start':
    case 'timer.stop':
    case 'half.setPenalty':
    case 'half.setLock':
      return ev.payload.ref.matchupId;
    case 'game.setMap':
    case 'game.setPick':
    case 'game.declareWinner':
    case 'matchup.declareWinner':
    case 'matchup.setLive':
    case 'slot.override':
      return ev.payload.matchupId;
    case 'revoke': {
      if (!lookup || depth > 32) return null;
      const t = lookup(ev.payload.seq);
      return t ? eventMatchupId(t, lookup, depth + 1) : null;
    }
    default:
      return null;
  }
}

/** The underlying (non-revoke) type of an event, following revoke chains. */
export function underlyingType(ev: EventInput, lookup: (seq: number) => LogEntry | undefined, depth = 0): EventType | null {
  if (ev.type !== 'revoke') return ev.type;
  if (depth > 32) return null;
  const t = lookup(ev.payload.seq);
  return t ? underlyingType(t, lookup, depth + 1) : null;
}

export interface AuthContext {
  role: Role;
  linkId: string;
  /** matchupId → linkId holding the claim. */
  claims: ReadonlyMap<string, string>;
  lookup: (seq: number) => LogEntry | undefined;
}

/** Returns an error code, or null when the event is allowed. */
export function authorize(ev: EventInput, ctx: AuthContext): string | null {
  const { role } = ctx;
  if (role === 'caster' || role === 'api') return 'forbidden';
  if (role === 'organizer') return null;
  const type = ev.type === 'revoke' ? underlyingType(ev, ctx.lookup) : ev.type;
  // Operators may not change event config or stage rules, including by undoing/redoing such a change.
  if (role === 'operator') return type && ORGANIZER_TYPES.has(type) ? 'forbidden' : null;
  // inputter
  if (!type || !INPUT_TYPES.has(type)) return 'forbidden';
  const mid = eventMatchupId(ev, ctx.lookup);
  if (!mid) return 'forbidden';
  if (ctx.claims.get(mid) !== ctx.linkId) return 'claim_required';
  return null;
}

/** Can this role append events at all (used by UIs to hide controls). */
export const canWrite = (role: Role) => role === 'organizer' || role === 'operator' || role === 'inputter';
export const canManageLinks = (role: Role) => role === 'organizer';
export const canConfigure = (role: Role) => role === 'organizer' || role === 'operator';
