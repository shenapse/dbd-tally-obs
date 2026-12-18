import { describe, expect, it } from 'vitest';
import {
  DEFAULT_AUDIENCE_FORMATS,
  DEFAULT_PARTICIPANT_FORMATS,
  Projector,
  TextFormatListSchema,
  blankFormat,
  charCount,
  fitText,
  placeholderCatalog,
  renderTemplate,
  renderTextFormat,
  templateIssues,
  type EventInput,
  type LogEntry,
  type TextFormat,
} from '../src';
import { gameResultText, halfResultText, matchupResultText, participantCallText } from './helpers';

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
    expect(en.text).toBe('[Semi-final] Set 1 · 1st half result | Killer: Alpha (Hook stages: 8 / Fresh hooks: 4) | Survivors: Bravo (Gens: 3)');
    expect(en.compact).toBe('[Semi-final] S1 H1 | Alpha(K) 8/4 | Bravo(S) 3');
    const ja = halfResultText(s, 'm', 0, 0, 'ja')!;
    expect(ja.text).toBe('【準決勝】第1セット・第1試合の結果｜キラー側：アルファ（フックステージ：8／初吊り：4）｜サバイバー側：Bravo（発電機：3）');
    expect(ja.compact).toContain('第1セット・第1試合｜');
    expect(halfResultText(s, 'm', 0, 1, 'ja')!.text).toContain('第1セット・第2試合の結果｜キラー側：Bravo');
    expect(participantCallText(s, 'm', 'ja', { game: 0, half: 1 })).toContain('第1セット・第2試合\nキラー側：Bravo／サバイバー側：アルファ');
    expect(halfResultText(s, 'm', 0, 1, 'en')!.text).toContain('Set 1 · 2nd half result | Killer: Bravo');
    expect(participantCallText(s, 'm', 'en', { game: 0, half: 1 })).toContain('Set 1 · 2nd half\n');
    expect(halfResultText(s, 'm', 1, 0, 'en')).toBeNull(); // killer not set
  });
  it('game result shows only the declared winner', () => {
    let s = project(base);
    const pending = gameResultText(s, 'm', 0, 'en')!;
    expect(pending.text).not.toMatch(/wins/);
    expect(pending.text).toContain('Matchup 0–0');
    // half 2 auto-filled killer = b: Bravo hooks 6, Alpha gens 5
    expect(pending.text).toContain('Alpha: Gens: 5 / Hook stages: 8 / Fresh hooks: 4');
    s = project([...base, { type: 'game.declareWinner', payload: { matchupId: 'm', game: 0, winner: 'b' } }]);
    expect(gameResultText(s, 'm', 0, 'en')!.text).toMatch(/\| Bravo wins the set \| Matchup 0–1$/);
    expect(gameResultText(s, 'm', 0, 'ja')!.text).toMatch(/｜Bravoの勝利｜通算 アルファ 0-1 Bravo$/);
    expect(gameResultText(s, 'm', 0, 'en')!.compact).toBe('[Semi-final] S1 | Alpha=5/8/4 | Bravo=3/6/0 | Bravo wins');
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
  it('lists the map before team roles and omits rosters', () => {
    const s = project([...base, { type: 'game.setMap', payload: { matchupId: 'm', game: 0, map: 'Haddonfield' } }]);
    const t = participantCallText(s, 'm', 'en', {
      game: 0,
      half: 0,
      matchup: { startTime: '19:30', lobby: 'code ABC', note: 'Be on time' },
      event: { participantFooter: { primary: 'Rules: no hatch offerings', ja: 'ルール' } },
    })!;
    expect(t.split('\n')).toEqual([
      '[Cup | Matchup call] Semi-final',
      'Alpha vs Bravo',
      'Set 1 · 1st half',
      'Map: Haddonfield',
      'Killer: Alpha / Survivors: Bravo',
      'Start: 19:30',
      'Lobby: code ABC',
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

describe('template language', () => {
  it('fills placeholders and keeps unknown ones as written', () => {
    expect(renderTemplate('{a} | {b}\n{zz}', { a: 'x', b: 'y' })).toBe('x | y\n{zz}');
    expect(renderTemplate('{{a}} {a}}', { a: 'x' })).toBe('{a} x}');
    expect(renderTemplate('{not a name} {}', {})).toBe('{not a name} {}');
  });
  it('drops optional parts with an empty placeholder, nested independently', () => {
    const v = { a: 'A', b: '', c: 'C' };
    expect(renderTemplate('x[[ / {a}]][[ / {b}]]', v)).toBe('x / A');
    expect(renderTemplate('[[{a}[[ ({b})]][[ ({c})]]]]', v)).toBe('A (C)');
    expect(renderTemplate('[[{b}[[{a}]]]]', v)).toBe('');
    expect(renderTemplate('{b}!', v)).toBe('!');
  });
  it('flags print nothing and keep their part only when true', () => {
    expect(renderTemplate('[[{yes}Draw]][[{no}Win]]', { yes: true, no: false })).toBe('Draw');
  });
  it('bracket runs: "[[[" opens then a literal, "]]]" a literal then close', () => {
    expect(renderTemplate('[[ [{p} pen.]]]', { p: '−1' })).toBe(' [−1 pen.]');
    expect(renderTemplate('[[[{c}] ]]x', { c: 'Semi' })).toBe('[Semi] x');
    expect(renderTemplate('[[[{c}] ]]x', { c: '' })).toBe('x');
  });
  it('reports unclosed and stray brackets, and keeps their text', () => {
    expect(templateIssues('[[a {b}')).toEqual({ names: ['b'], unclosed: 1, stray: 0 });
    expect(renderTemplate('[[a {b}', { b: '' })).toBe('[[a ');
    expect(templateIssues('a]] {x}{x}')).toEqual({ names: ['x'], unclosed: 0, stray: 1 });
    expect(renderTemplate('a]]', {})).toBe('a]]');
  });
  it('drops blank lines only at the very start and end', () => {
    expect(renderTemplate('\n\n[[{a}\n]]x\n\ny\n[[\n{b}]]\n', { a: '', b: '' })).toBe('x\n\ny');
  });
});

describe('text formats', () => {
  const custom = (over: Partial<TextFormat> = {}): TextFormat => ({
    ...blankFormat('c', 'half'),
    en: {
      full: '{teamA} vs {teamB}\nK={killerTeam} [{killerStats}] {K.hookStages}/{S.gens}',
      short: '{killerTeam}:{killerStats}',
      statItem: '{label}={value}',
      statSep: '; ',
      shortStatItem: '{value}',
      shortStatSep: ',',
      playerSep: '+',
      gameItem: 'G{game}',
      gameSep: ' ',
    },
    ja: undefined,
    ...over,
  });
  it('uses list settings, short stat settings and per-metric placeholders', () => {
    const s = project(base);
    const g = renderTextFormat(s, custom(), { matchupId: 'm', game: 0, half: 0 }, 'en', 'audience')!;
    expect(g.text).toBe('Alpha vs Bravo\nK=Alpha [Hook stages=8; Fresh hooks=4] 8/3');
    expect(g.compact).toBe('Alpha:8,4');
    expect(fitText(g, 10)).toBe('Alpha:8,4');
  });
  it('falls back to the other language and needs the scope to reach the level', () => {
    const s = project(base);
    const f = custom();
    expect(renderTextFormat(s, f, { matchupId: 'm', game: 0, half: 0 }, 'ja', 'audience')!.text).toContain('アルファ vs Bravo');
    expect(renderTextFormat(s, f, { matchupId: 'm', game: 0 }, 'en', 'audience')).toBeNull();
    expect(renderTextFormat(s, f, { matchupId: 'm', game: 1, half: 0 }, 'en', 'audience')).toBeNull(); // no killer side yet
    expect(renderTextFormat(s, { ...f, level: 'game' }, { matchupId: 'm' }, 'en', 'audience')).toBeNull();
    expect(renderTextFormat(s, { ...f, level: 'matchup', en: { ...f.en!, full: '{teamA}[[ {game}]]' } }, { matchupId: 'm' }, 'en', 'audience')!.text).toBe('Alpha');
  });
  it('rosters, games list and private placeholders (participants only)', () => {
    const s = project(base);
    const f = custom({ level: 'matchup', en: { ...custom().en!, full: '{rosterA}|{games}|{lobby}' } });
    expect(renderTextFormat(s, f, { matchupId: 'm' }, 'en', 'participant', { privateMatchup: { lobby: ' L ' } })!.text).toBe('p1+p2|G1 G2 G3|L');
    expect(renderTextFormat(s, f, { matchupId: 'm' }, 'en', 'audience', { privateMatchup: { lobby: 'L' } })!.text).toBe('p1+p2|G1 G2 G3|{lobby}');
  });
  it('evaluates running timers at viewTs', () => {
    const s = project([
      ...base,
      { type: 'config.set', payload: { customMetrics: [{ id: 'chase', label: { primary: 'Chase' }, kind: 'time', side: 'survivor', min: 0, max: 600000 }] } },
      { type: 'timer.start', payload: { ref: ref(0, 0), metric: 'chase' } },
    ]);
    const f = custom({ en: { ...custom().en!, full: '{S.chase}' } });
    const start = 12 * 1000; // ts of the timer.start entry (index 12)
    expect(renderTextFormat(s, f, { matchupId: 'm', game: 0, half: 0 }, 'en', 'audience', { viewTs: start + 61_000 })!.text).toBe('1:01.00');
  });
  it('catalog: private placeholders only for participants, per-metric ones per event', () => {
    const s = project(base);
    const aud = placeholderCatalog(s.config, 'audience').map((p) => p.name);
    expect(aud).not.toContain('lobby');
    expect(aud).toContain('K.hookStages');
    expect(placeholderCatalog(s.config, 'participant').map((p) => p.name)).toContain('lobby');
  });
  it('defaults pass the schema; duplicate ids are refused', () => {
    expect(TextFormatListSchema.safeParse([...DEFAULT_AUDIENCE_FORMATS]).success).toBe(true);
    expect(TextFormatListSchema.safeParse([...DEFAULT_PARTICIPANT_FORMATS]).success).toBe(true);
    const f = DEFAULT_AUDIENCE_FORMATS[0]!;
    expect(TextFormatListSchema.safeParse([f, f]).success).toBe(false);
    expect(TextFormatListSchema.safeParse([{ ...f, en: undefined, ja: undefined }]).success).toBe(false);
  });
  it('texts.set replaces the audience formats; null goes back to the defaults', () => {
    const f = custom({ level: 'matchup', en: { ...custom().en!, full: '{teamA}!' } });
    let s = project([...base, { type: 'texts.set', payload: { formats: [f] } }]);
    expect(s.audienceFormats).toEqual([f]);
    s = project([...base, { type: 'texts.set', payload: { formats: [f] } }, { type: 'texts.set', payload: { formats: null } }]);
    expect(s.audienceFormats).toBeNull();
  });
});
