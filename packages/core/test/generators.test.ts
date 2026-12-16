import { describe, expect, it } from 'vitest';
import {
  MatchupConfigSchema,
  nextPow2,
  reduce,
  resolveSlot,
  roundLabel,
  roundRobin,
  seedOrder,
  singleElim,
  type EventInput,
  type Group,
  type MatchupConfig,
  type Slot,
} from '../src';
import { LogBuilder, stage, team } from './helpers';

const teamsOf = (n: number) => Array.from({ length: n }, (_, i) => `t${i + 1}`);
const group = (teamIds: string[], id = 'g'): Group => ({ id, stageId: 's', label: { primary: 'G' }, order: 0, teamIds });
const tid = (s: Slot) => (s.kind === 'team' ? s.teamId : null);

describe('roundRobin', () => {
  it('fewer than two teams → nothing', () => {
    expect(roundRobin(group([]), 1)).toEqual([]);
    expect(roundRobin(group(['a']), 1)).toEqual([]);
  });

  for (let n = 2; n <= 12; n++) {
    it(`${n} teams: every pair exactly once, each team at most once per round`, () => {
      const teams = teamsOf(n);
      const ms = roundRobin(group(teams), 3);
      expect(ms).toHaveLength((n * (n - 1)) / 2);
      const pairs = new Set(ms.map((m) => [tid(m.slotA), tid(m.slotB)].sort().join('|')));
      expect(pairs.size).toBe(ms.length);
      const rounds = new Map<number, string[]>();
      for (const m of ms) {
        expect(m.stageId).toBe('s');
        expect(m.groupId).toBe('g');
        expect(m.bestOf).toBe(3);
        expect(tid(m.slotA)).not.toBe(tid(m.slotB));
        expect(teams).toContain(tid(m.slotA));
        expect(teams).toContain(tid(m.slotB));
        const r = rounds.get(m.round!) ?? [];
        r.push(tid(m.slotA)!, tid(m.slotB)!);
        rounds.set(m.round!, r);
      }
      const expectedRounds = n % 2 === 0 ? n - 1 : n;
      expect(rounds.size).toBe(expectedRounds);
      for (const list of rounds.values()) {
        expect(new Set(list).size).toBe(list.length);
        expect(list.length).toBe(n % 2 === 0 ? n : n - 1); // odd: exactly one team sits out
      }
      // order is a running index
      expect(ms.map((m) => m.order)).toEqual(ms.map((_, i) => i));
      // ids unique and valid per schema
      expect(new Set(ms.map((m) => m.id)).size).toBe(ms.length);
      for (const m of ms) expect(MatchupConfigSchema.safeParse(m).success).toBe(true);
    });
  }

  it('home side is reasonably balanced', () => {
    const ms = roundRobin(group(teamsOf(6)), 1);
    const home = new Map<string, number>();
    for (const m of ms) home.set(tid(m.slotA)!, (home.get(tid(m.slotA)!) ?? 0) + 1);
    for (const t of teamsOf(6)) expect(home.get(t) ?? 0).toBeGreaterThanOrEqual(1);
  });

  it('ids are stable across regeneration and do not mutate the group', () => {
    const g = group(['x', 'y', 'z', 'w']);
    const a = roundRobin(g, 1);
    const b = roundRobin(g, 5);
    expect(a.map((m) => m.id)).toEqual(b.map((m) => m.id));
    expect(g.teamIds).toEqual(['x', 'y', 'z', 'w']);
    expect(a[0]!.id).toMatch(/^g--/);
  });

  it('ids stay unique and ≤ 64 chars with long group / team ids', () => {
    const long = (p: string) => (p + 'x'.repeat(64)).slice(0, 64);
    const ms = roundRobin(group([long('a'), long('b'), long('c'), long('d')], long('group')), 1);
    expect(new Set(ms.map((m) => m.id)).size).toBe(ms.length);
    for (const m of ms) {
      expect(m.id.length).toBeLessThanOrEqual(64);
      expect(MatchupConfigSchema.safeParse(m).success).toBe(true);
    }
  });
});

describe('seedOrder / nextPow2 / roundLabel', () => {
  it('seedOrder', () => {
    expect(seedOrder(1)).toEqual([1]);
    expect(seedOrder(2)).toEqual([1, 2]);
    expect(seedOrder(4)).toEqual([1, 4, 2, 3]);
    expect(seedOrder(8)).toEqual([1, 8, 4, 5, 2, 7, 3, 6]);
    for (const size of [2, 4, 8, 16, 32, 64]) {
      const o = seedOrder(size);
      expect([...o].sort((a, b) => a - b)).toEqual(Array.from({ length: size }, (_, i) => i + 1));
      // each first-round pair sums to size+1
      for (let i = 0; i < size; i += 2) expect(o[i]! + o[i + 1]!).toBe(size + 1);
      // seeds 1 and 2 are in opposite halves
      expect(o.indexOf(1) < size / 2).not.toBe(o.indexOf(2) < size / 2);
    }
  });

  it('nextPow2', () => {
    expect([0, 1, 2, 3, 4, 5, 8, 9, 17].map(nextPow2)).toEqual([1, 1, 2, 4, 4, 8, 8, 16, 32]);
  });

  it('roundLabel', () => {
    expect(roundLabel(0)).toEqual({ primary: 'Final', en: 'Final', ja: '決勝' });
    expect(roundLabel(1).ja).toBe('準決勝');
    expect(roundLabel(2).en).toBe('Quarter-final');
    expect(roundLabel(3)).toEqual({ primary: 'Round of 16', en: 'Round of 16', ja: 'ベスト16' });
    expect(roundLabel(1, { primary: 'Upper', ja: 'アッパー' })).toEqual({ primary: 'Upper Semi-final', en: 'Upper Semi-final', ja: 'アッパー 準決勝' });
  });
});

/** Shared structural checks for bracket generators. */
export function checkBracket(ms: MatchupConfig[]) {
  const byId = new Map(ms.map((m) => [m.id, m]));
  expect(byId.size).toBe(ms.length); // unique ids
  for (const m of ms) {
    expect(MatchupConfigSchema.safeParse(m).success, m.id).toBe(true);
    for (const s of [m.slotA, m.slotB]) if (s.kind === 'from') expect(byId.has(s.matchupId), `${m.id} → ${s.matchupId}`).toBe(true);
  }
  // each (source, take) consumed at most once
  const consumed = new Set<string>();
  for (const m of ms)
    for (const s of [m.slotA, m.slotB])
      if (s.kind === 'from') {
        const k = `${s.matchupId}:${s.take}`;
        expect(consumed.has(k), k).toBe(false);
        consumed.add(k);
      }
  return byId;
}

describe('singleElim', () => {
  for (let n = 2; n <= 17; n++) {
    it(`${n} teams: valid bracket with byes`, () => {
      const seeds = teamsOf(n);
      const ms = singleElim(seeds, { stageId: 's', bestOf: 3 });
      const byId = checkBracket(ms);
      const size = nextPow2(n);
      const rounds = Math.log2(size);
      expect(ms).toHaveLength(n - 1); // n−1 matches eliminate n−1 teams
      // exactly one final; it has the highest round and is not consumed
      const consumed = new Set(ms.flatMap((m) => [m.slotA, m.slotB]).filter((s) => s.kind === 'from').map((s) => (s as { matchupId: string }).matchupId));
      const roots = ms.filter((m) => !consumed.has(m.id));
      expect(roots).toHaveLength(1);
      const final = roots[0]!;
      expect(final.round).toBe(rounds - 1);
      expect(final.context?.en).toBe('Final');
      // every matchup reachable from the final; every team appears exactly once as a fixed slot
      const seen = new Set<string>();
      const teamsSeen: string[] = [];
      const walk = (id: string) => {
        seen.add(id);
        const m = byId.get(id)!;
        for (const s of [m.slotA, m.slotB]) {
          if (s.kind === 'from') {
            expect(s.take).toBe('winner');
            walk(s.matchupId);
          } else teamsSeen.push(s.teamId!);
        }
      };
      walk(final.id);
      expect(seen.size).toBe(ms.length);
      expect(teamsSeen.sort()).toEqual([...seeds].sort());
      // ids follow the documented pattern; all slots of round-0 matches are teams
      for (const m of ms) {
        expect(m.id).toBe(`s-r${m.round}-m${m.order}`);
        expect(m.stageId).toBe('s');
        if (m.round === 0) expect(m.slotA.kind === 'team' && m.slotB.kind === 'team').toBe(true);
      }
      // byes go to the top seeds
      const byes = size - n;
      const r0Teams = new Set(ms.filter((m) => m.round === 0).flatMap((m) => [tid(m.slotA), tid(m.slotB)]));
      for (let s = 1; s <= byes; s++) expect(r0Teams.has(`t${s}`)).toBe(false);
    });
  }

  it('declared winners propagate to the champion through the bracket', () => {
    for (const n of [5, 8, 13]) {
      const ms = singleElim(teamsOf(n), { stageId: 's', bestOf: 1 });
      const log = new LogBuilder();
      log.addAll([...teamsOf(n).map(team), stage('s'), ...ms.map((m): EventInput => ({ type: 'matchup.upsert', payload: m }))]);
      // lower seed number (better seed) always wins
      const sorted = [...ms].sort((a, b) => a.round! - b.round!);
      for (const m of sorted) {
        const st = reduce(log.entries);
        const a = resolveSlot(st, st.matchups[m.id]!, 'a')!;
        const b = resolveSlot(st, st.matchups[m.id]!, 'b')!;
        expect(a).toBeTruthy();
        expect(b).toBeTruthy();
        const winner = Number(a.slice(1)) < Number(b.slice(1)) ? 'a' : 'b';
        log.add({ type: 'matchup.declareWinner', payload: { matchupId: m.id, winner } });
      }
      const st = reduce(log.entries);
      const final = sorted.at(-1)!;
      expect(resolveSlot(st, st.matchups[final.id]!, st.matchups[final.id]!.declaredWinner!)).toBe('t1');
    }
  });

  it('null seeds are TBD slots; seeds array of length < 2', () => {
    const ms = singleElim(['t1', null, null], { stageId: 's', bestOf: 3 });
    expect(ms.find((m) => m.round === 0)!.slotA).toEqual({ kind: 'team', teamId: null });
    expect(singleElim([], { stageId: 's', bestOf: 3 })).toEqual([]);
    expect(singleElim(['t1'], { stageId: 's', bestOf: 3 })).toEqual([]);
  });

  it('idPrefix, labelPrefix, bestOfFromFinal', () => {
    const ms = singleElim(teamsOf(8), {
      stageId: 's',
      bestOf: 3,
      idPrefix: 'po',
      labelPrefix: { primary: 'Playoffs', ja: 'プレーオフ' },
      bestOfFromFinal: { 0: 7, 1: 5 },
    });
    expect(ms.every((m) => m.id.startsWith('po-r'))).toBe(true);
    const final = ms.find((m) => m.round === 2)!;
    expect(final.bestOf).toBe(7);
    expect(final.context).toEqual({ primary: 'Playoffs Final', en: 'Playoffs Final', ja: 'プレーオフ 決勝' });
    expect(ms.filter((m) => m.round === 1).map((m) => m.bestOf)).toEqual([5, 5]);
    expect(ms.filter((m) => m.round === 0).every((m) => m.bestOf === 3 && m.context?.ja === 'プレーオフ 準々決勝')).toBe(true);
  });

  it('ids stay unique and ≤ 64 chars with a 64-char stage id', () => {
    const sid = 's'.repeat(64);
    const ms = singleElim(teamsOf(16), { stageId: sid, bestOf: 1 });
    checkBracket(ms);
    for (const m of ms) expect(m.id.length).toBeLessThanOrEqual(64);
  });
});
