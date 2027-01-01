import { describe, expect, it } from 'vitest';
import { BUILTIN_METRICS, formatMs, metricById, metricsFor, parseMs, type MetricDef } from '../src';

describe('formatMs', () => {
  it('formats m:ss.cc, flooring and clamping negatives', () => {
    expect(formatMs(0)).toBe('0:00.00');
    expect(formatMs(1)).toBe('0:00.00');
    expect(formatMs(9)).toBe('0:00.00');
    expect(formatMs(10)).toBe('0:00.01');
    expect(formatMs(1234)).toBe('0:01.23');
    expect(formatMs(59_999)).toBe('0:59.99');
    expect(formatMs(60_000)).toBe('1:00.00');
    expect(formatMs(754_560)).toBe('12:34.56');
    expect(formatMs(3_600_000)).toBe('60:00.00');
    expect(formatMs(-500)).toBe('0:00.00');
    expect(formatMs(1234.9)).toBe('0:01.23');
  });
});

describe('parseMs', () => {
  it('accepts the documented forms', () => {
    expect(parseMs('1:23')).toBe(83_000);
    expect(parseMs('1:23.4')).toBe(83_400);
    expect(parseMs('1:23.45')).toBe(83_450);
    expect(parseMs('1:23.456')).toBe(83_456);
    expect(parseMs('23.45')).toBe(23_450);
    expect(parseMs('5')).toBe(5_000);
    expect(parseMs('  0:05.5 ')).toBe(5_500);
    expect(parseMs('999:59.99')).toBe(999 * 60_000 + 59_990);
    expect(parseMs('0:00')).toBe(0);
  });

  it('rejects invalid input', () => {
    for (const bad of ['', ' ', 'abc', '1:60', '1:2:3', '-1', '1:23.4567', '1234:00', '1:234', ':30', '1:', '.5', '1,5', '1:3a']) {
      expect(parseMs(bad), bad).toBeNull();
    }
  });

  it('round trips with formatMs at centisecond precision', () => {
    for (let ms = 0; ms < 2 * 3_600_000; ms += 7_919) {
      const cs = Math.floor(ms / 10) * 10;
      expect(parseMs(formatMs(ms))).toBe(cs);
      expect(formatMs(parseMs(formatMs(ms))!)).toBe(formatMs(ms));
    }
  });
});

describe('metricsFor / metricById', () => {
  const custom: MetricDef[] = [
    { id: 'pallets', label: { primary: 'Pallets' }, kind: 'count', side: 'survivor', min: 0, max: 10, builtin: true },
    { id: 'gens', label: { primary: 'Shadow' }, kind: 'count', side: 'killer', min: 0, max: 99 },
    { id: 'chaseTimeMs', label: { primary: 'Chase (custom in 1v4)' }, kind: 'time', side: 'survivor', min: 0, max: 1000 },
  ];

  it('builtins per mode', () => {
    expect(metricsFor({ mode: '1v4', customMetrics: [] }).map((m) => m.id)).toEqual(['gens', 'hookStages', 'freshHooks']);
    expect(metricsFor({ mode: '1v1', customMetrics: [] }).map((m) => m.id)).toEqual(['chaseTimeMs']);
    for (const list of Object.values(BUILTIN_METRICS)) for (const m of list) expect(m.builtin).toBe(true);
    expect(BUILTIN_METRICS['1v4'].find((m) => m.id === 'gens')).toMatchObject({ min: 0, max: 5, side: 'survivor' });
    expect(BUILTIN_METRICS['1v4'].find((m) => m.id === 'hookStages')).toMatchObject({ min: 0, max: 12, side: 'killer' });
    expect(BUILTIN_METRICS['1v4'].find((m) => m.id === 'freshHooks')).toMatchObject({ min: 0, max: 4, side: 'killer' });
  });

  it('appends custom metrics, drops ones shadowing builtins, forces builtin=false', () => {
    const v4 = metricsFor({ mode: '1v4', customMetrics: custom });
    expect(v4.map((m) => m.id)).toEqual(['gens', 'hookStages', 'freshHooks', 'pallets', 'chaseTimeMs']);
    expect(v4.find((m) => m.id === 'gens')).toMatchObject({ builtin: true, max: 5, side: 'survivor' });
    expect(v4.find((m) => m.id === 'pallets')!.builtin).toBe(false);
    expect(v4.find((m) => m.id === 'chaseTimeMs')!.max).toBe(1000);
    const v1 = metricsFor({ mode: '1v1', customMetrics: custom });
    expect(v1.map((m) => m.id)).toEqual(['chaseTimeMs', 'pallets', 'gens']);
    expect(v1.find((m) => m.id === 'chaseTimeMs')!.max).toBe(3_600_000);
    expect(custom[0]!.builtin).toBe(true); // input not mutated
  });

  it('optional metrics: off by default, each on its own, in a fixed order before custom metrics', () => {
    const ids = (optionalMetrics?: { deathHooks: boolean; escapes: boolean }, mode: '1v4' | '1v1' = '1v4') =>
      metricsFor({ mode, customMetrics: [custom[0]!], ...(optionalMetrics && { optionalMetrics }) }).map((m) => m.id);
    const base = ['gens', 'hookStages', 'freshHooks'];
    expect(ids()).toEqual([...base, 'pallets']);
    expect(ids({ deathHooks: false, escapes: false })).toEqual([...base, 'pallets']);
    expect(ids({ deathHooks: true, escapes: false })).toEqual([...base, 'deathHooks', 'pallets']);
    expect(ids({ deathHooks: false, escapes: true })).toEqual([...base, 'escapes', 'pallets']);
    expect(ids({ deathHooks: true, escapes: true })).toEqual([...base, 'deathHooks', 'escapes', 'pallets']);
    expect(ids({ deathHooks: true, escapes: true }, '1v1')).toEqual(['chaseTimeMs', 'pallets']);
    const on = { mode: '1v4', customMetrics: [], optionalMetrics: { deathHooks: true, escapes: true } } as const;
    expect(metricById({ ...on, customMetrics: [] }, 'deathHooks')).toMatchObject({ kind: 'count', side: 'killer', min: 0, max: 4 });
    expect(metricById({ ...on, customMetrics: [] }, 'escapes')).toMatchObject({ kind: 'count', side: 'survivor', min: 0, max: 4 });
  });

  it('a custom metric named like an optional one keeps working while that one is off', () => {
    const own: MetricDef = { id: 'escapes', label: { primary: 'Own' }, kind: 'count', side: 'survivor', min: 0, max: 9 };
    expect(metricById({ mode: '1v4', customMetrics: [own] }, 'escapes')).toMatchObject({ max: 9, builtin: false });
    const on = metricsFor({ mode: '1v4', customMetrics: [own], optionalMetrics: { deathHooks: false, escapes: true } });
    expect(on.filter((m) => m.id === 'escapes')).toMatchObject([{ max: 4, builtin: true }]);
  });

  it('metricById', () => {
    expect(metricById({ mode: '1v4', customMetrics: custom }, 'pallets')!.label.primary).toBe('Pallets');
    expect(metricById({ mode: '1v4', customMetrics: [] }, 'chaseTimeMs')).toBeUndefined();
    expect(metricById({ mode: '1v1', customMetrics: [] }, 'nope')).toBeUndefined();
  });
});
