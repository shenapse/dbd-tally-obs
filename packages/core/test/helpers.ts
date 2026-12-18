import type { EventInput, HalfRef, LogEntry, MatchupConfig, Slot } from '../src';

/** Builds log entries with monotonic seq; ts defaults to seq * 1000. */
export class LogBuilder {
  seq = 0;
  entries: LogEntry[] = [];

  add(ev: EventInput, ts?: number, actor = 'x'): LogEntry {
    const seq = ++this.seq;
    const e = { ...ev, seq, ts: ts ?? seq * 1000, actor } as LogEntry;
    this.entries.push(e);
    return e;
  }

  addAll(evs: EventInput[]): LogEntry[] {
    return evs.map((e) => this.add(e));
  }
}

export const team = (id: string): EventInput => ({
  type: 'team.upsert',
  payload: { id, name: { primary: id.toUpperCase() }, short: id.slice(0, 4), color: '#123456' },
});

export const stage = (id: string, kind: 'groups' | 'single_elim' | 'double_elim' | 'custom' = 'custom', order = 0): EventInput => ({
  type: 'stage.upsert',
  payload: { id, kind, label: { primary: `Stage ${id}`, ja: `ステージ${id}` }, order, bestOf: 3 },
});

export const tslot = (teamId: string | null): Slot => ({ kind: 'team', teamId });
export const fslot = (matchupId: string, take: 'winner' | 'loser' = 'winner'): Slot => ({ kind: 'from', matchupId, take });

export const matchup = (id: string, stageId: string, slotA: Slot, slotB: Slot, extra: Partial<MatchupConfig> = {}): EventInput => ({
  type: 'matchup.upsert',
  payload: { id, stageId, bestOf: 3, slotA, slotB, ...extra },
});

export const ref = (matchupId: string, game = 0, half: 0 | 1 = 0): HalfRef => ({ matchupId, game, half });

/** Standard fixture: teams t1,t2,t3; stage s1; matchup m1 (t1 vs t2, Bo3). */
export function basicSetup(): EventInput[] {
  return [team('t1'), team('t2'), team('t3'), stage('s1'), matchup('m1', 's1', tslot('t1'), tslot('t2'))];
}

/** Deterministic PRNG (mulberry32). */
export function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const pick = <T>(rnd: () => number, xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;

// ---- default text formats, by id (tests only) ----
import { DEFAULT_AUDIENCE_FORMATS, DEFAULT_PARTICIPANT_FORMATS, renderTextFormat, type Lang, type PrivateEventInfo, type PrivateMatchupInfo, type TournamentState } from '../src';

const fmt = (id: string) => [...DEFAULT_AUDIENCE_FORMATS, ...DEFAULT_PARTICIPANT_FORMATS].find((f) => f.id === id)!;
export const halfResultText = (s: TournamentState, id: string, game: number, half: 0 | 1, lang: Lang, viewTs?: number) =>
  renderTextFormat(s, fmt('half'), { matchupId: id, game, half }, lang, 'audience', { viewTs });
export const gameResultText = (s: TournamentState, id: string, game: number, lang: Lang) =>
  renderTextFormat(s, fmt('game'), { matchupId: id, game }, lang, 'audience');
export const matchupResultText = (s: TournamentState, id: string, lang: Lang) => renderTextFormat(s, fmt('matchup'), { matchupId: id }, lang, 'audience');
export const participantCallText = (
  s: TournamentState,
  id: string,
  lang: Lang,
  o: { game?: number; half?: 0 | 1; event?: PrivateEventInfo; matchup?: PrivateMatchupInfo } = {},
) => renderTextFormat(s, fmt('call'), { matchupId: id, game: o.game, half: o.half }, lang, 'participant', { privateEvent: o.event, privateMatchup: o.matchup })?.text ?? null;
