import { describe, expect, it } from 'vitest';
import {
  CONFIG_TYPES,
  DECLARATION_TYPES,
  INPUT_TYPES,
  ROLES,
  authorize,
  canConfigure,
  canManageLinks,
  canWrite,
  eventMatchupId,
  underlyingType,
  type AuthContext,
  type EventInput,
  type EventType,
  type LogEntry,
  type Role,
} from '../src';
import { LogBuilder, matchup, ref, stage, team, tslot } from './helpers';

/** One sample event per type, all targeting matchup m1 where applicable. */
const SAMPLES: Record<Exclude<EventType, 'revoke'>, EventInput> = {
  'config.set': { type: 'config.set', payload: { name: { primary: 'x' } } },
  'texts.set': { type: 'texts.set', payload: { formats: null } },
  'team.upsert': team('t1'),
  'team.remove': { type: 'team.remove', payload: { id: 't1' } },
  'stage.upsert': stage('s1'),
  'stage.setRules': { type: 'stage.setRules', payload: { stageId: 's1', rules: { hookStatsCheck: false } } },
  'stage.remove': { type: 'stage.remove', payload: { id: 's1' } },
  'group.upsert': { type: 'group.upsert', payload: { id: 'g1', stageId: 's1', label: { primary: 'G' }, order: 0, teamIds: [] } },
  'group.remove': { type: 'group.remove', payload: { id: 'g1' } },
  'matchup.upsert': matchup('m1', 's1', tslot('t1'), tslot('t2')),
  'matchup.remove': { type: 'matchup.remove', payload: { id: 'm1' } },
  'slot.override': { type: 'slot.override', payload: { matchupId: 'm1', side: 'a', teamId: 't1' } },
  'half.setKiller': { type: 'half.setKiller', payload: { ref: ref('m1'), killer: 'a' } },
  'metric.inc': { type: 'metric.inc', payload: { ref: ref('m1'), metric: 'gens', delta: 1 } },
  'metric.set': { type: 'metric.set', payload: { ref: ref('m1'), metric: 'gens', value: 1 } },
  'timer.start': { type: 'timer.start', payload: { ref: ref('m1'), metric: 'chaseTimeMs' } },
  'timer.stop': { type: 'timer.stop', payload: { ref: ref('m1'), metric: 'chaseTimeMs' } },
  'half.setPenalty': { type: 'half.setPenalty', payload: { ref: ref('m1'), killer: 0.5 } },
  'half.setLock': { type: 'half.setLock', payload: { ref: ref('m1'), locked: true } },
  'game.setMap': { type: 'game.setMap', payload: { matchupId: 'm1', game: 0, map: 'x' } },
  'game.setPick': { type: 'game.setPick', payload: { matchupId: 'm1', game: 0, killerId: null } },
  'game.declareWinner': { type: 'game.declareWinner', payload: { matchupId: 'm1', game: 0, winner: 'a' } },
  'matchup.declareWinner': { type: 'matchup.declareWinner', payload: { matchupId: 'm1', winner: 'a' } },
  'matchup.setLive': { type: 'matchup.setLive', payload: { matchupId: 'm1', live: { game: 0, half: 1 } } },
  'stage.declareResults': { type: 'stage.declareResults', payload: { stageId: 's1', ranks: [] } },
};
const TYPES = Object.keys(SAMPLES) as Exclude<EventType, 'revoke'>[];

/** Log containing one sample of every type (seq = index+1), so revokes can target each. */
const log = new LogBuilder();
const seqOf = {} as Record<Exclude<EventType, 'revoke'>, number>;
for (const t of TYPES) seqOf[t] = log.add(SAMPLES[t]).seq;
const lookup = (seq: number): LogEntry | undefined => log.entries.find((e) => e.seq === seq);

const ctx = (role: Role, claims: [string, string][] = [['m1', 'me']]): AuthContext => ({ role, linkId: 'me', claims: new Map(claims), lookup });

describe('type sets', () => {
  it('input, config and declaration sets are as documented', () => {
    expect([...INPUT_TYPES].sort()).toEqual(
      ['half.setKiller', 'metric.inc', 'metric.set', 'timer.start', 'timer.stop', 'half.setPenalty', 'half.setLock', 'game.setMap', 'game.setPick', 'game.declareWinner', 'matchup.declareWinner', 'matchup.setLive'].sort(),
    );
    expect([...DECLARATION_TYPES].sort()).toEqual(['game.declareWinner', 'matchup.declareWinner', 'stage.declareResults'].sort());
    for (const t of CONFIG_TYPES) expect(INPUT_TYPES.has(t)).toBe(false);
  });
});

describe('authorize: role × event-type matrix', () => {
  const expected = (role: Role, type: EventType): string | null => {
    if (role === 'caster' || role === 'api') return 'forbidden';
    if (role === 'organizer') return null;
    if (role === 'operator') return type === 'config.set' || type === 'stage.setRules' ? 'forbidden' : null;
    return INPUT_TYPES.has(type) ? null : 'forbidden';
  };
  for (const role of ROLES) {
    for (const type of TYPES) {
      it(`${role} × ${type}`, () => {
        expect(authorize(SAMPLES[type], ctx(role))).toBe(expected(role, type));
      });
      it(`${role} × revoke(${type})`, () => {
        expect(authorize({ type: 'revoke', payload: { seq: seqOf[type] } }, ctx(role))).toBe(expected(role, type));
      });
    }
  }
});

describe('authorize: operator revokes', () => {
  it.each(['config.set', 'stage.setRules'] as const)('cannot undo or redo a %s; other revokes (incl. unknown targets, left to validate) pass', (type) => {
    const l = new LogBuilder();
    const cfg = l.add(SAMPLES[type]);
    const undo = l.add({ type: 'revoke', payload: { seq: cfg.seq } }, undefined, 'organizer');
    const lk = (s: number) => l.entries.find((e) => e.seq === s);
    const op: AuthContext = { role: 'operator', linkId: 'op', claims: new Map(), lookup: lk };
    expect(authorize({ type: 'revoke', payload: { seq: cfg.seq } }, op)).toBe('forbidden');
    expect(authorize({ type: 'revoke', payload: { seq: undo.seq } }, op)).toBe('forbidden');
    expect(authorize({ type: 'revoke', payload: { seq: 999 } }, op)).toBeNull();
    expect(authorize({ type: 'revoke', payload: { seq: undo.seq } }, { ...op, role: 'organizer' })).toBeNull();
  });
});

describe('authorize: inputter claims', () => {
  const inputTypes = TYPES.filter((t) => INPUT_TYPES.has(t));

  it('requires the claim on the event matchup', () => {
    for (const t of inputTypes) {
      expect(authorize(SAMPLES[t], ctx('inputter', []))).toBe('claim_required');
      expect(authorize(SAMPLES[t], ctx('inputter', [['m1', 'someoneElse']]))).toBe('claim_required');
      expect(authorize(SAMPLES[t], ctx('inputter', [['m2', 'me']]))).toBe('claim_required');
      expect(authorize(SAMPLES[t], ctx('inputter', [['m2', 'me'], ['m1', 'me']]))).toBeNull();
    }
  });

  it('organizer/operator ignore claims', () => {
    for (const t of inputTypes) {
      expect(authorize(SAMPLES[t], ctx('organizer', [['m1', 'other']]))).toBeNull();
      expect(authorize(SAMPLES[t], ctx('operator', [['m1', 'other']]))).toBeNull();
    }
  });

  it('revokes resolve their target matchup and type through chains', () => {
    const l = new LogBuilder();
    const inc = l.add(SAMPLES['metric.inc']); // m1
    const r1 = l.add({ type: 'revoke', payload: { seq: inc.seq } });
    const r2 = l.add({ type: 'revoke', payload: { seq: r1.seq } });
    const r3 = l.add({ type: 'revoke', payload: { seq: r2.seq } });
    const cfg = l.add(SAMPLES['team.upsert']);
    const rc1 = l.add({ type: 'revoke', payload: { seq: cfg.seq } });
    const lk = (s: number) => l.entries.find((e) => e.seq === s);
    const c = (claims: [string, string][]): AuthContext => ({ role: 'inputter', linkId: 'me', claims: new Map(claims), lookup: lk });
    for (const target of [inc, r1, r2, r3]) {
      const ev: EventInput = { type: 'revoke', payload: { seq: target.seq } };
      expect(authorize(ev, c([['m1', 'me']]))).toBeNull();
      expect(authorize(ev, c([['m1', 'other']]))).toBe('claim_required');
      expect(authorize(ev, c([]))).toBe('claim_required');
    }
    // redo of a config undo is still a config action
    expect(authorize({ type: 'revoke', payload: { seq: rc1.seq } }, c([['m1', 'me']]))).toBe('forbidden');
    // unknown target
    expect(authorize({ type: 'revoke', payload: { seq: 999 } }, c([['m1', 'me']]))).toBe('forbidden');
  });

  it('a revoke of an event on another matchup needs that matchup’s claim', () => {
    const l = new LogBuilder();
    const e = l.add({ type: 'metric.inc', payload: { ref: ref('m2'), metric: 'gens', delta: 1 } });
    const lk = (s: number) => l.entries.find((x) => x.seq === s);
    const ev: EventInput = { type: 'revoke', payload: { seq: e.seq } };
    expect(authorize(ev, { role: 'inputter', linkId: 'me', claims: new Map([['m1', 'me']]), lookup: lk })).toBe('claim_required');
    expect(authorize(ev, { role: 'inputter', linkId: 'me', claims: new Map([['m2', 'me']]), lookup: lk })).toBeNull();
  });

  it('cyclic or very deep revoke chains terminate', () => {
    // a malformed log where revokes point at each other
    const cyc: LogEntry[] = [
      { type: 'revoke', payload: { seq: 2 }, seq: 1, ts: 1, actor: 'x' },
      { type: 'revoke', payload: { seq: 1 }, seq: 2, ts: 2, actor: 'x' },
    ];
    const lk = (s: number) => cyc.find((e) => e.seq === s);
    expect(underlyingType(cyc[0]!, lk)).toBeNull();
    expect(eventMatchupId(cyc[0]!, lk)).toBeNull();
    expect(authorize(cyc[0]!, { role: 'inputter', linkId: 'me', claims: new Map([['m1', 'me']]), lookup: lk })).toBe('forbidden');
  });
});

describe('eventMatchupId / underlyingType', () => {
  it('maps each type to its matchup', () => {
    const expected: Partial<Record<EventType, string>> = {
      'slot.override': 'm1',
      'half.setKiller': 'm1',
      'metric.inc': 'm1',
      'metric.set': 'm1',
      'timer.start': 'm1',
      'timer.stop': 'm1',
      'half.setPenalty': 'm1',
      'half.setLock': 'm1',
      'game.setMap': 'm1',
      'game.setPick': 'm1',
      'game.declareWinner': 'm1',
      'matchup.declareWinner': 'm1',
      'matchup.setLive': 'm1',
    };
    for (const t of TYPES) expect(eventMatchupId(SAMPLES[t]), t).toBe(expected[t] ?? null);
  });

  it('revoke without lookup has no matchup', () => {
    expect(eventMatchupId({ type: 'revoke', payload: { seq: 1 } })).toBeNull();
    expect(eventMatchupId({ type: 'revoke', payload: { seq: seqOf['metric.inc'] } }, lookup)).toBe('m1');
  });

  it('underlyingType', () => {
    expect(underlyingType(SAMPLES['metric.inc'], lookup)).toBe('metric.inc');
    expect(underlyingType({ type: 'revoke', payload: { seq: seqOf['stage.upsert'] } }, lookup)).toBe('stage.upsert');
    expect(underlyingType({ type: 'revoke', payload: { seq: 999 } }, lookup)).toBeNull();
  });
});

describe('capability helpers', () => {
  it('canWrite / canManageLinks / canConfigure', () => {
    expect(ROLES.filter(canWrite)).toEqual(['organizer', 'operator', 'inputter']);
    expect(ROLES.filter(canManageLinks)).toEqual(['organizer']);
    expect(ROLES.filter(canConfigure)).toEqual(['organizer', 'operator']);
  });
});
