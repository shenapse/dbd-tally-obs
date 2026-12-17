import { describe, expect, it } from 'vitest';
import { ConfigPatchSchema, KILLER_VOCAB, MAP_VOCAB, REALM_COLORS, REALM_VOCAB, matchesVocab } from '../src';

describe('vocabulary', () => {
  it('has unique ids, both languages, and fits in the pools as a whole', () => {
    for (const v of [KILLER_VOCAB, MAP_VOCAB]) {
      expect(v.length).toBeGreaterThan(40);
      expect(new Set(v.map((x) => x.id)).size).toBe(v.length);
      expect(v.filter((x) => !x.name.ja)).toEqual([]);
    }
    const strip = (v: typeof MAP_VOCAB) => v.map(({ id, name }) => ({ id, name }));
    const maps = strip(MAP_VOCAB);
    const killers = strip(KILLER_VOCAB).map((k) => ({ ...k, mapIds: maps.map((m) => m.id) }));
    expect(ConfigPatchSchema.safeParse({ killers, maps }).success).toBe(true);
  });

  it('every map has a known realm, and every realm a color', () => {
    const realms = REALM_VOCAB.map((r) => r.id);
    expect(new Set(MAP_VOCAB.map((m) => m.realm))).toEqual(new Set(realms));
    expect(REALM_VOCAB.filter((r) => !r.name.ja)).toEqual([]);
    expect(Object.keys(REALM_COLORS).sort()).toEqual([...realms].sort());
    for (const c of Object.values(REALM_COLORS)) if (typeof c !== 'string') expect(c.reduce((n, [, pct]) => n + pct, 0)).toBe(100);
  });

  it('search matches names in both languages and aliases', () => {
    const find = (q: string) => [...KILLER_VOCAB, ...MAP_VOCAB].filter((e) => matchesVocab(e, q)).map((e) => e.id);
    expect(find('nurse')).toEqual(['the-nurse']);
    expect(find('ナース')).toEqual(['the-nurse']);
    expect(find('なーす')).toEqual(['the-nurse']);
    expect(find('azarovs')).toEqual(['azarov-s-resting-place']);
    expect(find('ct1')).toEqual(['coal-tower-1']);
    expect(find('')).toHaveLength(KILLER_VOCAB.length + MAP_VOCAB.length);
  });
});
