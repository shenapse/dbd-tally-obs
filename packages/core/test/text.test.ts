import { describe, expect, it } from 'vitest';
import {
  Projector,
  charCount,
  fitText,
  gameResultText,
  halfResultText,
  matchupResultText,
  participantCallText,
  type EventInput,
  type LogEntry,
} from '../src';

function project(events: EventInput[]) {
  const p = new Projector();
  p.append(events.map((ev, i) => ({ ...ev, seq: i + 1, ts: i * 1000, actor: 'x' }) as LogEntry));
  return p.state;
}
const ref = (game: number, half: 0 | 1) => ({ matchupId: 'm', game, half });
const base: EventInput[] = [
  { type: 'config.set', payload: { name: { primary: 'Cup', ja: 'カップ' } } },
  { type: 'team.upsert', payload: { id: 'ta', name: { primary: 'Alpha', ja: 'アルファ' }, short: 'A', color: '#ff0000', players: [{ primary: 'p1' }, { primary: 'p2' }] } },
  { type: 'team.upsert', payload: { id: 'tb', name: { primary: 'Bravo' }, short: 'B', color: '#00ff00' } },
  { type: 'stage.upsert', payload: { id: 's', kind: 'single_elim', label: { primary: 'Playoffs' }, order: 0, bestOf: 3 } },
  { type: 'matchup.upsert', payload: { id: 'm', stageId: 's', context: { primary: 'Semi-final', ja: '準決勝' }, bestOf: 3, slotA: { kind: 'team', teamId: 'ta' }, slotB: { kind: 'team', teamId: 'tb' } } },
  { type: 'half.setKiller', payload: { ref: ref(0, 0), killer: 'a' } },
  { type: 'metric.set', payload: { ref: ref(0, 0), metric: 'hookStages', value: 8 } },
  { type: 'metric.set', payload: { ref: ref(0, 0), metric: 'freshHooks', value: 4 } },
  { type: 'metric.set', payload: { ref: ref(0, 0), metric: 'gens', value: 3 } },
  { type: 'metric.set', payload: { ref: ref(0, 1), metric: 'gens', value: 5 } },
  { type: 'metric.set', payload: { ref: ref(0, 1), metric: 'hookStages', value: 6 } },
];

describe('audience texts', () => {
  it('half result credits metrics to killer/survivor teams', () => {
    const s = project(base);
    const en = halfResultText(s, 'm', 0, 0, 'en')!;
    expect(en.text).toBe('[Semi-final] Set 1 1st half result | Killer: Alpha (Hook stages: 8 / Fresh hooks: 4) | Survivors: Bravo (Gens: 3)');
    expect(en.compact).toBe('[Semi-final] S1 H1 | Alpha(K) 8/4 | Bravo(S) 3');
    const ja = halfResultText(s, 'm', 0, 0, 'ja')!;
    expect(ja.text).toBe('【準決勝】第1セット・第1試合の結果｜キラー側：アルファ（フックステージ：8／初吊り：4）｜サバイバー側：Bravo（発電機：3）');
    expect(ja.compact).toContain('第1セット・第1試合｜');
    expect(halfResultText(s, 'm', 0, 1, 'ja')!.text).toContain('第1セット・第2試合の結果｜キラー側：Bravo');
    expect(participantCallText(s, 'm', 'ja', { game: 0, half: 1 })).toContain('第1セット・第2試合\nキラー側：Bravo／サバイバー側：アルファ');
    expect(halfResultText(s, 'm', 1, 0, 'en')).toBeNull(); // killer not set
  });
  it('game result shows only the declared winner', () => {
    let s = project(base);
    const pending = gameResultText(s, 'm', 0, 'en')!;
    expect(pending.text).not.toMatch(/wins/);
    expect(pending.text).toContain('Series 0–0');
    // half 2 auto-filled killer = b: Bravo hooks 6, Alpha gens 5
    expect(pending.text).toContain('Alpha: Gens: 5 / Hook stages: 8 / Fresh hooks: 4');
    s = project([...base, { type: 'game.declareWinner', payload: { matchupId: 'm', game: 0, winner: 'b' } }]);
    expect(gameResultText(s, 'm', 0, 'en')!.text).toMatch(/Bravo wins the set \(Series 0–1\)$/);
    expect(gameResultText(s, 'm', 0, 'ja')!.text).toMatch(/Bravoの勝利（通算 アルファ 0-1 Bravo）$/);
    expect(gameResultText(s, 'm', 0, 'en')!.compact).toBe('[Semi-final] S1 Gens/Hook stages/Fresh hooks | Alpha=5/8/4 | Bravo=3/6/0 | Bravo wins the set');
  });
  it('matchup result', () => {
    let s = project(base);
    expect(matchupResultText(s, 'm', 'en')!.text).toBe('[Semi-final] Alpha 0–0 Bravo');
    s = project([...base, { type: 'game.declareWinner', payload: { matchupId: 'm', game: 0, winner: 'a' } }, { type: 'matchup.declareWinner', payload: { matchupId: 'm', winner: 'a' } }]);
    expect(matchupResultText(s, 'm', 'en')!.text).toBe('[Semi-final] Alpha 1–0 Bravo | Alpha wins the matchup!');
    expect(matchupResultText(s, 'm', 'ja')!.text).toBe('【準決勝】アルファ 1-0 Bravo｜アルファの勝利！');
  });
  it('fitText falls back to compact', () => {
    const g = { text: 'x'.repeat(10), compact: 'y' };
    expect(fitText(g)).toBe(g.text);
    expect(fitText(g, 10)).toBe(g.text);
    expect(fitText(g, 9)).toBe('y');
    expect(charCount('発電機')).toBe(3);
  });
});

describe('participant call', () => {
  it('includes private lobby info, killer side, rosters and footer', () => {
    const s = project([...base, { type: 'game.setMap', payload: { matchupId: 'm', game: 0, map: 'Haddonfield' } }]);
    const t = participantCallText(s, 'm', 'en', {
      game: 0,
      half: 0,
      matchup: { startTime: '19:30', lobby: 'code ABC', note: 'Be on time' },
      event: { participantFooter: { primary: 'Rules: no hatch offerings', ja: 'ルール' } },
    })!;
    expect(t.split('\n')).toEqual([
      '[Cup | Match call] Semi-final',
      'Alpha vs Bravo',
      'Set 1 1st half',
      'Killer: Alpha / Survivors: Bravo',
      'Map: Haddonfield',
      'Start: 19:30',
      'Lobby: code ABC',
      'Alpha: p1, p2',
      '',
      'Be on time',
      '',
      'Rules: no hatch offerings',
    ]);
    const ja = participantCallText(s, 'm', 'ja', { event: { participantFooter: { primary: 'Rules', ja: 'ルール' } } })!;
    expect(ja.split('\n')[0]).toBe('【カップ｜対戦案内】準決勝');
    expect(ja).toContain('ルール');
    expect(participantCallText(s, 'nope', 'en')).toBeNull();
  });
});
