import type { CSSProperties } from 'react';
import { MAP_VOCAB, REALM_COLORS, REALM_VOCAB, type I18nText, type Lang, type VocabEntry } from '@dto/core';
import { byName } from './format';

const realmById = new Map(REALM_VOCAB.map((r) => [r.id, r]));
const realmOfMap = new Map(MAP_VOCAB.map((m) => [m.id, realmById.get(m.realm ?? '')]));
const order = Object.keys(REALM_COLORS);

export interface RealmGroup<T> {
  /** Undefined for maps that are not in the vocabulary. */
  realm: VocabEntry | undefined;
  maps: T[];
}

/** Maps grouped by realm, in the color order of `REALM_COLORS` and by name within a realm. Unknown maps come last. */
export function groupByRealm<T extends { id: string; name: I18nText }>(maps: readonly T[], lang: Lang): RealmGroup<T>[] {
  const groups = new Map<string, RealmGroup<T>>();
  for (const m of [...maps].sort(byName(lang))) {
    const realm = realmOfMap.get(m.id);
    const g = groups.get(realm?.id ?? '') ?? { realm, maps: [] };
    g.maps.push(m);
    groups.set(realm?.id ?? '', g);
  }
  const rank = (g: RealmGroup<T>) => (g.realm ? order.indexOf(g.realm.id) : order.length);
  return [...groups.values()].sort((a, b) => rank(a) - rank(b));
}

/** Perceived brightness of a #rrggbb color, 0–255. */
const brightness = (hex: string) => {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return r * 0.3 + g * 0.59 + b * 0.11;
};

/**
 * Style for `.realm-outline`: the realm's color(s) as a CSS gradient of solid bands, left to right,
 * and a thin light ring around colors too dark to see on the dark UI.
 */
export function realmStyle(realm: VocabEntry | undefined): CSSProperties {
  const c = realm && REALM_COLORS[realm.id];
  const bands = !c ? [['var(--border)', 100] as const] : typeof c === 'string' ? [[c, 100] as const] : c;
  const dark = !!c && bands.every(([color]) => brightness(color) < 85);
  let at = 0;
  const stops = bands.map(([color, pct]) => `${color} ${at}% ${(at += pct)}%`);
  return { '--realm': `linear-gradient(90deg, ${stops.join(', ')})`, '--ring': dark ? '#ffffff38' : 'transparent' } as CSSProperties;
}
