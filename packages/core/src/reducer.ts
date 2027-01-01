import { metricById } from './metrics';
import { penaltyAmount } from './penalties';
import { firstKillerAfter, killerById, mapById, picksAfter, ruleFirstKiller } from './pools';
import type { EventInput, LogEntry } from './schema';
import { hasGameData, otherSide } from './selectors';
import { configForMatchup, normalizeStageRules } from './stageRules';
import type { AB, EventConfig, Game, Half, Matchup, Stage, TournamentState } from './types';

export const DEFAULT_CONFIG: EventConfig = {
  name: { primary: 'New event' },
  mode: '1v4',
  customMetrics: [],
  optionalMetrics: { deathHooks: false, escapes: false },
  killers: [],
  maps: [],
  pickerPlaysKillerFirst: false,
  hookPenalty: { enabled: false, unit: 0.5 },
  hookStatsCheck: true,
  unpoweredFullHooksCheck: false,
  winnerRule: null,
  defaultBestOf: 3,
  theme: { primary: '#e11d48', accent: '#0ea5e9' },
  sandbox: false,
};

export function initialState(): TournamentState {
  return {
    config: structuredClone(DEFAULT_CONFIG),
    audienceFormats: null,
    teams: {},
    stages: {},
    groups: {},
    matchups: {},
    results: {},
    cursor: 0,
    cursorTs: 0,
  };
}

export const emptyHalf = (): Half => ({ killer: null, values: {}, timers: {} });
export const emptyGame = (): Game => ({
  map: '',
  killerPick: null,
  mapPick: null,
  pickedBy: null,
  halves: [emptyHalf(), emptyHalf()],
  declaredWinner: null,
});

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

/**
 * Seqs of entries that are NOT in effect, considering only `entries`.
 * A revoke disables its target; revoking a revoke re-enables the original (redo).
 * Iterating newest→oldest guarantees every revoke's own status is known before its target is visited.
 */
export function inactiveSeqs(entries: readonly LogEntry[]): Set<number> {
  const inactive = new Set<number>();
  // Entries undone before a delayed reader was due to see them stay hidden until that undo is visible.
  // Seeded first so that a hidden revoke does not itself undo its target.
  const cursor = entries[entries.length - 1]?.seq ?? 0;
  for (const e of entries) if (e.undoneBy !== undefined && e.undoneBy > cursor) inactive.add(e.seq);
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i]!;
    if (e.type === 'revoke' && !inactive.has(e.seq)) inactive.add(e.payload.seq);
  }
  return inactive;
}

function getHalf(state: TournamentState, ref: { matchupId: string; game: number; half: 0 | 1 }): Half | undefined {
  return state.matchups[ref.matchupId]?.games[ref.game]?.halves[ref.half];
}

/** Give picked killers and maps their current pool names. Entries no longer in the pool keep their last name. */
function refreshPicks(state: TournamentState): void {
  for (const m of Object.values(state.matchups))
    for (const g of m.games) {
      const k = killerById(state.config, g.killerPick?.id);
      if (k) g.killerPick = { id: k.id, name: k.name };
      const mp = mapById(state.config, g.mapPick?.id);
      if (mp) {
        g.mapPick = { id: mp.id, name: mp.name };
        g.map = mp.name.primary;
      }
    }
}

/** Set who plays killer in the first half; the second half is always the other side. */
function setFirstKiller(g: Game, side: AB | null): void {
  g.halves[0].killer = side;
  g.halves[1].killer = side && otherSide(side);
}

/** When the picker rule is switched on, fill in the sides of games that have none yet. Sides already set are kept. */
function fillKillerSides(state: TournamentState): void {
  for (const m of Object.values(state.matchups))
    for (const g of m.games) {
      const first = ruleFirstKiller(state.config, g);
      if (first && !hasGameData(g) && g.halves.every((h) => h.killer === null)) setFirstKiller(g, first);
    }
}

/** Apply one event to `state` in place. Lenient: events that no longer fit (e.g. after an undo) are ignored. */
export function applyEvent(state: TournamentState, ev: EventInput, ts: number): void {
  switch (ev.type) {
    case 'config.set': {
      const p = ev.payload;
      const hadRule = state.config.pickerPlaysKillerFirst;
      state.config = {
        ...state.config,
        ...Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined)),
      } as EventConfig;
      if (p.killers || p.maps) refreshPicks(state);
      if (!hadRule && state.config.pickerPlaysKillerFirst) fillKillerSides(state);
      return;
    }
    case 'team.upsert':
      state.teams[ev.payload.id] = structuredClone(ev.payload);
      return;
    case 'team.remove':
      delete state.teams[ev.payload.id];
      for (const g of Object.values(state.groups)) g.teamIds = g.teamIds.filter((t) => t !== ev.payload.id);
      return;
    case 'stage.upsert': {
      // Rules only change through stage.setRules, which operators may not use.
      const next: Stage = structuredClone(ev.payload);
      const rules = state.stages[next.id]?.rules;
      if (rules) next.rules = rules;
      else delete next.rules;
      state.stages[next.id] = next;
      return;
    }
    case 'stage.setRules': {
      const st = state.stages[ev.payload.stageId];
      if (!st) return;
      const rules = normalizeStageRules(ev.payload.rules);
      if (rules) st.rules = rules;
      else delete st.rules;
      return;
    }
    case 'stage.remove': {
      const sid = ev.payload.id;
      delete state.stages[sid];
      for (const [gid, g] of Object.entries(state.groups)) if (g.stageId === sid) delete state.groups[gid];
      for (const [mid, m] of Object.entries(state.matchups)) if (m.stageId === sid) delete state.matchups[mid];
      return;
    }
    case 'group.upsert':
      state.groups[ev.payload.id] = structuredClone(ev.payload);
      return;
    case 'group.remove':
      delete state.groups[ev.payload.id];
      return;
    case 'matchup.upsert': {
      const cfg = structuredClone(ev.payload);
      const prev = state.matchups[cfg.id];
      const games = prev ? prev.games.slice(0, cfg.bestOf) : [];
      while (games.length < cfg.bestOf) games.push(emptyGame());
      const next: Matchup = {
        ...cfg,
        overrides: prev?.overrides ?? {},
        games,
        declaredWinner: prev?.declaredWinner ?? null,
        live: prev?.live && prev.live.game < cfg.bestOf ? prev.live : null,
      };
      state.matchups[cfg.id] = next;
      return;
    }
    case 'matchup.remove':
      delete state.matchups[ev.payload.id];
      return;
    case 'slot.override': {
      const m = state.matchups[ev.payload.matchupId];
      if (!m) return;
      if (ev.payload.teamId === null) delete m.overrides[ev.payload.side];
      else m.overrides[ev.payload.side] = ev.payload.teamId;
      return;
    }
    case 'half.setKiller': {
      const m = state.matchups[ev.payload.ref.matchupId];
      const g = m?.games[ev.payload.ref.game];
      if (!g) return;
      const h = g.halves[ev.payload.ref.half];
      const other = g.halves[ev.payload.ref.half === 0 ? 1 : 0];
      h.killer = ev.payload.killer;
      // Sides always swap killer between the two halves of a game, so the other half follows.
      // Clearing (null) leaves the other half as is.
      if (ev.payload.killer) other.killer = ev.payload.killer === 'a' ? 'b' : 'a';
      return;
    }
    case 'metric.inc':
    case 'metric.set':
    case 'timer.start':
    case 'timer.stop': {
      const h = getHalf(state, ev.payload.ref);
      const def = metricById(configForMatchup(state, state.matchups[ev.payload.ref.matchupId]), ev.payload.metric);
      if (!h || !def) return;
      const key = def.id;
      const cur = h.values[key] ?? 0;
      if (ev.type === 'metric.inc') h.values[key] = clamp(cur + ev.payload.delta, def.min, def.max);
      else if (ev.type === 'metric.set') {
        h.values[key] = clamp(ev.payload.value, def.min, def.max);
        delete h.timers[key];
      } else if (ev.type === 'timer.start') {
        if (def.kind === 'time' && h.timers[key] === undefined) h.timers[key] = ts;
      } else {
        const start = h.timers[key];
        if (start !== undefined) {
          h.values[key] = clamp(cur + Math.max(0, ts - start), def.min, def.max);
          delete h.timers[key];
        }
      }
      return;
    }
    case 'half.setPenalty': {
      const h = getHalf(state, ev.payload.ref);
      if (!h) return;
      const { killer = penaltyAmount(h, 'killer'), survivor = penaltyAmount(h, 'survivor') } = ev.payload;
      // A penalty taken back leaves nothing behind.
      if (killer || survivor) h.penalties = { ...(killer && { killer }), ...(survivor && { survivor }) };
      else delete h.penalties;
      return;
    }
    case 'half.setLock': {
      const h = getHalf(state, ev.payload.ref);
      if (!h) return;
      if (ev.payload.locked) h.locked = true;
      else delete h.locked;
      return;
    }
    case 'game.setMap': {
      const g = state.matchups[ev.payload.matchupId]?.games[ev.payload.game];
      if (!g) return;
      g.map = ev.payload.map;
      g.mapPick = null;
      return;
    }
    case 'game.setPick': {
      const g = state.matchups[ev.payload.matchupId]?.games[ev.payload.game];
      if (!g) return;
      const first = firstKillerAfter(state.config, g, ev.payload);
      Object.assign(g, picksAfter(state.config, g, ev.payload));
      if (first !== g.halves[0].killer) setFirstKiller(g, first);
      return;
    }
    case 'game.declareWinner': {
      const g = state.matchups[ev.payload.matchupId]?.games[ev.payload.game];
      if (g) g.declaredWinner = ev.payload.winner;
      return;
    }
    case 'matchup.setLive': {
      const m = state.matchups[ev.payload.matchupId];
      if (m) m.live = ev.payload.live && ev.payload.live.game < m.games.length ? { ...ev.payload.live } : null;
      return;
    }
    case 'matchup.declareWinner': {
      const m = state.matchups[ev.payload.matchupId];
      if (m) m.declaredWinner = ev.payload.winner;
      return;
    }
    case 'stage.declareResults': {
      const key = ev.payload.groupId ?? ev.payload.stageId;
      const prev = state.results[key] ?? {};
      state.results[key] = {
        ...prev,
        ...(ev.payload.ranks !== undefined ? { ranks: [...ev.payload.ranks] } : {}),
        ...(ev.payload.advancers !== undefined ? { advancers: [...ev.payload.advancers] } : {}),
      };
      return;
    }
    case 'texts.set':
      state.audienceFormats = ev.payload.formats ? structuredClone(ev.payload.formats) : null;
      return;
    case 'revoke':
      return;
  }
}

/** Fold a log (ascending seq) into state. Only entries in `entries` are considered, so revokes after the cursor are not applied. */
export function reduce(entries: readonly LogEntry[]): TournamentState {
  const state = initialState();
  const inactive = inactiveSeqs(entries);
  for (const e of entries) {
    if (!inactive.has(e.seq)) applyEvent(state, e, e.ts);
    state.cursor = e.seq;
    state.cursorTs = e.ts;
  }
  return state;
}

/**
 * Incremental projection of a log. Appends are applied in place; a revoke (which can
 * change the effect of any earlier entry) triggers a full recompute.
 */
export class Projector {
  entries: LogEntry[] = [];
  state: TournamentState = initialState();
  inactive: Set<number> = new Set();

  constructor(entries: readonly LogEntry[] = []) {
    this.reset(entries);
  }

  reset(entries: readonly LogEntry[]): void {
    this.entries = [...entries];
    this.recompute();
  }

  private recompute(): void {
    this.inactive = inactiveSeqs(this.entries);
    this.state = reduce(this.entries);
  }

  append(entries: readonly LogEntry[]): void {
    const before = this.cursor;
    let needFull = false;
    for (const e of entries) {
      const last = this.entries[this.entries.length - 1];
      if (last && e.seq <= last.seq) continue; // duplicate delivery
      this.entries.push(e);
      if (e.type === 'revoke' || e.undoneBy !== undefined) needFull = true;
      else if (!needFull) {
        applyEvent(this.state, e, e.ts);
        this.state.cursor = e.seq;
        this.state.cursorTs = e.ts;
      }
    }
    // An undo that was pre-applied via `undoneBy` just became visible: normal rules take over.
    const after = this.cursor;
    if (!needFull && after > before && this.entries.some((x) => x.undoneBy !== undefined && x.undoneBy > before && x.undoneBy <= after))
      needFull = true;
    if (needFull) this.recompute();
  }

  /** Drop entries after `seq` (used when a delayed viewer's cursor moves backwards). */
  truncate(seq: number): void {
    this.reset(this.entries.filter((e) => e.seq <= seq));
  }

  get cursor(): number {
    return this.entries[this.entries.length - 1]?.seq ?? 0;
  }

  bySeq(seq: number): LogEntry | undefined {
    // entries are ascending; binary search
    let lo = 0;
    let hi = this.entries.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const s = this.entries[mid]!.seq;
      if (s === seq) return this.entries[mid];
      if (s < seq) lo = mid + 1;
      else hi = mid - 1;
    }
    return undefined;
  }

  isActive(seq: number): boolean {
    return !this.inactive.has(seq);
  }
}
