import { describe, expect, it } from 'vitest';
import {
  MatchupConfigSchema,
  Projector,
  doubleElim,
  nextPow2,
  parseDoubleElimId,
  resolveSlot,
  validateAgainstState,
  type EventInput,
  type MatchupConfig,
  type Slot,
} from '../src';
import { LogBuilder, prng, stage, team } from './helpers';

const teamsOf = (n: number) => Array.from({ length: n }, (_, i) => `t${i + 1}`);
const froms = (m: MatchupConfig) => [m.slotA, m.slotB].filter((s): s is Extract<Slot, { kind: 'from' }> => s.kind === 'from');

function structural(ms: MatchupConfig[]) {
  const byId = new Map(ms.map((m) => [m.id, m]));
  expect(byId.size, 'unique ids').toBe(ms.length);
  const consumed = new Set<string>();
  for (const m of ms) {
    expect(MatchupConfigSchema.safeParse(m).success, m.id).toBe(true);
    for (const s of froms(m)) {
      expect(byId.has(s.matchupId), `${m.id} → ${s.matchupId}`).toBe(true);
      const k = `${s.matchupId}:${s.take}`;
      expect(consumed.has(k), `${k} consumed twice`).toBe(false);
      consumed.add(k);
    }
  }
  return { byId, consumed };
}

/** Matches in an order where every source precedes its consumers. */
function topo(ms: MatchupConfig[]): MatchupConfig[] {
  const byId = new Map(ms.map((m) => [m.id, m]));
  const done = new Set<string>();
  const out: MatchupConfig[] = [];
  const visit = (m: MatchupConfig, stack: Set<string>) => {
    if (done.has(m.id)) return;
    expect(stack.has(m.id), `cycle at ${m.id}`).toBe(false);
    stack.add(m.id);
    for (const s of froms(m)) visit(byId.get(s.matchupId)!, stack);
    stack.delete(m.id);
    done.add(m.id);
    out.push(m);
  };
  for (const m of ms) visit(m, new Set());
  return out;
}

/**
 * Play the bracket through the real reducer with random winners. Returns per-team losses and the champion.
 * Asserts every slot resolves to a distinct real team when its match is played and no eliminated team plays again.
 */
function simulate(n: number, seed: number, withReset: boolean) {
  const seeds = teamsOf(n);
  const ms = doubleElim(seeds, { stageId: 's', bestOf: 1, grandFinalReset: withReset });
  const log = new LogBuilder();
  log.addAll([...seeds.map(team), stage('s', 'double_elim')]);
  const proj = new Projector(log.entries);
  for (const m of ms) {
    const ev: EventInput = { type: 'matchup.upsert', payload: m };
    expect(validateAgainstState(proj, ev), m.id).toBeNull();
    proj.append([log.add(ev)]);
  }
  const rnd = prng(seed);
  const losses = new Map(seeds.map((t) => [t, 0]));
  const played = new Map(seeds.map((t) => [t, 0]));
  let champion: string | null = null;
  for (const m of topo(ms)) {
    const st = proj.state;
    const live = st.matchups[m.id]!;
    const a = resolveSlot(st, live, 'a');
    const b = resolveSlot(st, live, 'b');
    if (m.id === 's-gf2') {
      // staff decide: play the reset only if the lower-bracket team won the grand final
      if (st.matchups['s-gf']!.declaredWinner !== 'b') continue;
    }
    expect(a, `${m.id} slot A`).toBeTruthy();
    expect(b, `${m.id} slot B`).toBeTruthy();
    expect(a).not.toBe(b);
    for (const t of [a!, b!]) {
      expect(losses.get(t), `${t} plays ${m.id} after elimination`).toBeLessThan(2);
      played.set(t, played.get(t)! + 1);
    }
    const winner = rnd() < 0.5 ? 'a' : 'b';
    proj.append([log.add({ type: 'matchup.declareWinner', payload: { matchupId: m.id, winner } })]);
    const loser = winner === 'a' ? b! : a!;
    losses.set(loser, losses.get(loser)! + 1);
    champion = winner === 'a' ? a : b;
  }
  return { ms, losses, played, champion: champion! };
}

describe('doubleElim', () => {
  it('fewer than two seeds → no matches', () => {
    expect(doubleElim([], { stageId: 's', bestOf: 1 })).toEqual([]);
    expect(doubleElim(['t1'], { stageId: 's', bestOf: 1, grandFinalReset: true })).toEqual([]);
  });

  it('2 teams: upper final, grand final vs its loser, optional reset', () => {
    const ms = doubleElim(['t1', 't2'], { stageId: 's', bestOf: 3, grandFinalReset: true });
    expect(ms.map((m) => m.id)).toEqual(['s-u0-m0', 's-gf', 's-gf2']);
    const gf = ms[1]!;
    expect(gf.slotA).toEqual({ kind: 'from', matchupId: 's-u0-m0', take: 'winner' });
    expect(gf.slotB).toEqual({ kind: 'from', matchupId: 's-u0-m0', take: 'loser' });
    expect(ms[2]!.slotA).toEqual({ kind: 'from', matchupId: 's-gf', take: 'loser' });
    expect(ms[2]!.slotB).toEqual({ kind: 'from', matchupId: 's-gf', take: 'winner' });
  });

  it('8 teams: exact wiring with the standard drop-down pattern', () => {
    const ms = doubleElim(teamsOf(8), { stageId: 's', bestOf: 3 });
    const get = (id: string) => ms.find((m) => m.id === id)!;
    const W = (id: string): Slot => ({ kind: 'from', matchupId: id, take: 'winner' });
    const Lz = (id: string): Slot => ({ kind: 'from', matchupId: id, take: 'loser' });
    expect(ms.map((m) => m.id).sort()).toEqual(
      ['s-u0-m0', 's-u0-m1', 's-u0-m2', 's-u0-m3', 's-u1-m0', 's-u1-m1', 's-u2-m0', 's-l0-m0', 's-l0-m1', 's-l1-m0', 's-l1-m1', 's-l2-m0', 's-l3-m0', 's-gf'].sort(),
    );
    expect(get('s-u0-m0').slotA).toEqual({ kind: 'team', teamId: 't1' });
    expect(get('s-u0-m0').slotB).toEqual({ kind: 'team', teamId: 't8' });
    expect([get('s-l0-m0').slotA, get('s-l0-m0').slotB]).toEqual([Lz('s-u0-m0'), Lz('s-u0-m1')]);
    expect([get('s-l0-m1').slotA, get('s-l0-m1').slotB]).toEqual([Lz('s-u0-m2'), Lz('s-u0-m3')]);
    // drop-down reversed: top lower survivor meets the bottom upper semi loser
    expect([get('s-l1-m0').slotA, get('s-l1-m0').slotB]).toEqual([W('s-l0-m0'), Lz('s-u1-m1')]);
    expect([get('s-l1-m1').slotA, get('s-l1-m1').slotB]).toEqual([W('s-l0-m1'), Lz('s-u1-m0')]);
    expect([get('s-l2-m0').slotA, get('s-l2-m0').slotB]).toEqual([W('s-l1-m0'), W('s-l1-m1')]);
    expect([get('s-l3-m0').slotA, get('s-l3-m0').slotB]).toEqual([W('s-l2-m0'), Lz('s-u2-m0')]);
    expect([get('s-gf').slotA, get('s-gf').slotB]).toEqual([W('s-u2-m0'), W('s-l3-m0')]);
    // labels
    expect(get('s-u0-m0').context).toEqual({ primary: 'Upper Quarter-final', en: 'Upper Quarter-final', ja: 'アッパー準々決勝' });
    expect(get('s-u1-m0').context).toEqual({ primary: 'Upper Semi-final', en: 'Upper Semi-final', ja: 'アッパー準決勝' });
    expect(get('s-u2-m0').context).toEqual({ primary: 'Upper Final', en: 'Upper Final', ja: 'アッパー決勝' });
    expect(get('s-l0-m0').context).toEqual({ primary: 'Lower Round 1', en: 'Lower Round 1', ja: 'ロワー1回戦' });
    expect(get('s-l2-m0').context?.ja).toBe('ロワー3回戦');
    expect(get('s-l3-m0').context).toEqual({ primary: 'Lower Final', en: 'Lower Final', ja: 'ロワー決勝' });
    expect(get('s-gf').context).toEqual({ primary: 'Grand Final', en: 'Grand Final', ja: 'グランドファイナル' });
    // columns
    expect(get('s-gf').round).toBe(4);
    expect(get('s-l3-m0').round).toBe(3);
    expect(get('s-u2-m0').round).toBe(2);
  });

  for (let n = 2; n <= 16; n++) {
    it(`${n} teams: structure, counts, reachability`, () => {
      for (const withReset of [false, true]) {
        const ms = doubleElim(teamsOf(n), { stageId: 's', bestOf: 3, grandFinalReset: withReset });
        const { byId, consumed } = structural(ms);
        // 2n−2 matches (+1 with reset); for powers of two this is the textbook count
        expect(ms).toHaveLength(2 * n - 2 + (withReset ? 1 : 0));
        const P = nextPow2(n);
        if (P === n) {
          const R = Math.log2(P);
          expect(ms.filter((m) => parseDoubleElimId(m.id)!.part === 'upper')).toHaveLength(P - 1);
          expect(ms.filter((m) => parseDoubleElimId(m.id)!.part === 'lower')).toHaveLength(P - 2);
          expect(new Set(ms.filter((m) => parseDoubleElimId(m.id)!.part === 'lower').map((m) => m.round)).size).toBe(2 * (R - 1));
        }
        // grand final exists; exactly one terminal match (gf, or gf2 with reset)
        const gf = byId.get('s-gf')!;
        expect(gf).toBeDefined();
        const terminal = ms.filter((m) => !consumed.has(`${m.id}:winner`));
        expect(terminal.map((m) => m.id)).toEqual([withReset ? 's-gf2' : 's-gf']);
        expect(byId.has('s-gf2')).toBe(withReset);
        // every match except the terminal ones feeds both its winner and its loser onward
        // (the upper final's loser and every lower match's... loser is eliminated, so only upper matches feed losers)
        for (const m of ms) {
          const part = parseDoubleElimId(m.id)!.part;
          if (part === 'upper') {
            expect(consumed.has(`${m.id}:winner`), m.id).toBe(true);
            expect(consumed.has(`${m.id}:loser`), m.id).toBe(true);
          } else if (part === 'lower') {
            expect(consumed.has(`${m.id}:winner`), m.id).toBe(true);
            expect(consumed.has(`${m.id}:loser`), m.id).toBe(false);
          }
        }
        // every match reachable from the terminal match; no cycles
        const seen = new Set<string>();
        const walk = (id: string) => {
          if (seen.has(id)) return;
          seen.add(id);
          for (const s of froms(byId.get(id)!)) walk(s.matchupId);
        };
        walk(terminal[0]!.id);
        expect(seen.size).toBe(ms.length);
        topo(ms);
        // every team appears exactly once as a fixed slot (and only in the upper bracket)
        const fixed = ms.flatMap((m) => [m.slotA, m.slotB]).filter((s) => s.kind === 'team');
        expect(fixed.map((s) => (s as { teamId: string }).teamId).sort()).toEqual(teamsOf(n).sort());
        for (const m of ms) if (parseDoubleElimId(m.id)!.part !== 'upper') expect(froms(m)).toHaveLength(2);
        // each id parses back to its round/index
        for (const m of ms) {
          const p = parseDoubleElimId(m.id)!;
          if (p.part === 'upper' || p.part === 'lower') {
            expect(p.round).toBe(m.round);
            expect(p.index).toBe(m.order);
          }
        }
        // grand final is the column after everything else
        const gfRound = gf.round!;
        for (const m of ms) if (m.id !== 's-gf' && m.id !== 's-gf2') expect(m.round!).toBeLessThan(gfRound);
        if (withReset) expect(byId.get('s-gf2')!.round).toBe(gfRound + 1);
      }
    });

    it(`${n} teams: simulated outcomes — every slot filled, every team eliminated after exactly two losses`, () => {
      for (let seed = 1; seed <= 12; seed++) {
        for (const withReset of [false, true]) {
          const { losses, champion, played } = simulate(n, seed * 100 + n, withReset);
          for (const [t, l] of losses) {
            expect(played.get(t)!, t).toBeGreaterThanOrEqual(2); // double elimination: everyone plays at least twice
            if (t === champion) expect(l).toBeLessThanOrEqual(1);
            else if (!withReset && l === 1) {
              // without a reset the upper-bracket team may lose the grand final and finish with one loss
              expect(losses.get(champion)).toBe(1);
            } else expect(l, t).toBe(2);
          }
        }
      }
    });
  }

  it('byes: 5 teams wires lower entrants past missing upper matches', () => {
    const ms = doubleElim(teamsOf(5), { stageId: 's', bestOf: 1 });
    // seedOrder(8) = [1,8,4,5,2,7,3,6] → only 4v5 is played in upper round 0
    expect(ms.filter((m) => m.round === 0 && m.id.includes('-u')).map((m) => m.id)).toEqual(['s-u0-m1']);
    const byId = new Map(ms.map((m) => [m.id, m]));
    expect(byId.get('s-u1-m0')!.slotA).toEqual({ kind: 'team', teamId: 't1' });
    // lower round 0 would have only one entrant (or none) → not generated
    expect([...byId.keys()].filter((id) => id.includes('-l0-'))).toEqual([]);
    // the lone 4v5 loser goes straight to the drop-down round
    const l1 = [...byId.values()].filter((m) => m.id.includes('-l1-'));
    expect(l1.flatMap((m) => [m.slotA, m.slotB])).toContainEqual({ kind: 'from', matchupId: 's-u0-m1', take: 'loser' });
  });

  it('null seeds are TBD team slots, not byes', () => {
    const ms = doubleElim(['t1', null, null, 't4'], { stageId: 's', bestOf: 1 });
    expect(ms).toHaveLength(6);
    expect(ms.find((m) => m.id === 's-u0-m1')!.slotA).toEqual({ kind: 'team', teamId: null });
  });

  it('idPrefix, labelPrefix and bestOfFromFinal', () => {
    const ms = doubleElim(teamsOf(8), {
      stageId: 's',
      idPrefix: 'po',
      bestOf: 1,
      bestOfFromFinal: { 0: 5, 1: 3 },
      labelPrefix: { primary: 'Playoffs', ja: 'プレーオフ' },
      grandFinalReset: true,
    });
    expect(ms.every((m) => m.id.startsWith('po-') && m.stageId === 's')).toBe(true);
    const get = (id: string) => ms.find((m) => m.id === id)!;
    expect(get('po-gf').bestOf).toBe(5);
    expect(get('po-gf2').bestOf).toBe(5);
    expect(get('po-u2-m0').bestOf).toBe(3);
    expect(get('po-l3-m0').bestOf).toBe(3);
    expect(get('po-l2-m0').bestOf).toBe(1);
    expect(get('po-u1-m0').bestOf).toBe(1);
    expect(get('po-gf').context).toEqual({ primary: 'Playoffs Grand Final', en: 'Playoffs Grand Final', ja: 'プレーオフ グランドファイナル' });
    expect(get('po-gf2').context!.ja).toBe('プレーオフ グランドファイナル（リセット）');
  });

  it('long stage ids keep unique, valid ids', () => {
    const ms = doubleElim(teamsOf(16), { stageId: 'x'.repeat(64), bestOf: 1, grandFinalReset: true });
    structural(ms);
    for (const m of ms) {
      expect(m.id.length).toBeLessThanOrEqual(64);
      expect(parseDoubleElimId(m.id)).not.toBeNull();
    }
  });

  it('parseDoubleElimId', () => {
    expect(parseDoubleElimId('s-u2-m1')).toEqual({ part: 'upper', round: 2, index: 1 });
    expect(parseDoubleElimId('a-b-l10-m3')).toEqual({ part: 'lower', round: 10, index: 3 });
    expect(parseDoubleElimId('s-gf')).toEqual({ part: 'grandFinal', round: 0, index: 0 });
    expect(parseDoubleElimId('s-gf2')).toEqual({ part: 'reset', round: 0, index: 0 });
    expect(parseDoubleElimId('s-r0-m0')).toBeNull();
    expect(parseDoubleElimId('random')).toBeNull();
  });
});
