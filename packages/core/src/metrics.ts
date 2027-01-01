import type { EventConfig, MetricDef, Mode, OptionalMetricId } from './types';

export const BUILTIN_METRICS: Record<Mode, MetricDef[]> = {
  '1v4': [
    { id: 'gens', label: { primary: 'Gens', en: 'Gens', ja: '発電機' }, kind: 'count', side: 'survivor', min: 0, max: 5, builtin: true },
    { id: 'hookStages', label: { primary: 'Hook stages', en: 'Hook stages', ja: 'フックステージ' }, kind: 'count', side: 'killer', min: 0, max: 12, builtin: true },
    { id: 'freshHooks', label: { primary: 'Fresh hooks', en: 'Fresh hooks', ja: '初吊り' }, kind: 'count', side: 'killer', min: 0, max: 4, builtin: true },
    // Survivors who reached their 2nd hook stage, including those who died on a hook later.
    { id: 'deathHooks', label: { primary: 'Death hooks', en: 'Death hooks', ja: '2吊り' }, kind: 'count', side: 'killer', min: 0, max: 4, builtin: true, optional: true },
    { id: 'escapes', label: { primary: 'Escapes', en: 'Escapes', ja: '脱出' }, kind: 'count', side: 'survivor', min: 0, max: 4, builtin: true, optional: true },
  ],
  '1v1': [
    { id: 'chaseTimeMs', label: { primary: 'Chase time', en: 'Chase time', ja: 'チェイス時間' }, kind: 'time', side: 'survivor', min: 0, max: 3_600_000, builtin: true },
  ],
};

/** What the metrics of an event depend on. Without `optionalMetrics`, the optional ones are off. */
export type MetricsConfig = Pick<EventConfig, 'mode' | 'customMetrics'> & Partial<Pick<EventConfig, 'optionalMetrics'>>;

/** Built-in metrics of the event mode, without the optional ones the organizer left off. */
export const builtinMetricsFor = (config: Omit<MetricsConfig, 'customMetrics'>): MetricDef[] =>
  BUILTIN_METRICS[config.mode].filter((m) => !m.optional || !!config.optionalMetrics?.[m.id as OptionalMetricId]);

/**
 * Built-in metrics that are on, followed by organizer-defined custom metrics. A custom metric that has
 * the id of a built-in one is left out, but only while that built-in metric is on.
 */
export function metricsFor(config: MetricsConfig): MetricDef[] {
  const builtin = builtinMetricsFor(config);
  const ids = new Set(builtin.map((m) => m.id));
  return [...builtin, ...config.customMetrics.filter((m) => !ids.has(m.id)).map((m) => ({ ...m, builtin: false }))];
}

export function metricById(config: MetricsConfig, id: string): MetricDef | undefined {
  return metricsFor(config).find((m) => m.id === id);
}

/** Format milliseconds as m:ss.cc */
export function formatMs(ms: number): string {
  const total = Math.max(0, Math.floor(ms));
  const m = Math.floor(total / 60000);
  const s = Math.floor((total % 60000) / 1000);
  const cs = Math.floor((total % 1000) / 10);
  return `${m}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

/** Parse "m:ss", "m:ss.c", "m:ss.cc", "m:ss.ccc" or "ss.cc" into ms. Returns null when invalid. */
export function parseMs(text: string): number | null {
  const t = text.trim();
  const m = /^(?:(\d{1,3}):)?(\d{1,2})(?:\.(\d{1,3}))?$/.exec(t);
  if (!m) return null;
  const min = m[1] ? Number(m[1]) : 0;
  const sec = Number(m[2]);
  if (m[1] && sec >= 60) return null;
  const frac = m[3] ? Number(m[3].padEnd(3, '0')) : 0;
  return min * 60000 + sec * 1000 + frac;
}
