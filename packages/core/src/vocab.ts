import type { I18nText } from './types';
import data from './vocab.json';

/** A Dead by Daylight killer or map, from https://github.com/shenapse/dbd-assets (`npm run sync:vocab`). */
export interface VocabEntry {
  /** Frozen slug, used as the pool id. */
  id: string;
  name: I18nText;
  /** Other names and abbreviations, for searching. */
  aliases: string[];
  /** Maps only: id of the realm in `REALM_VOCAB`. */
  realm?: string;
}

const entry = (r: { id: string; name: string; ja?: string; aliases?: string[]; realm?: string }): VocabEntry => ({
  id: r.id,
  name: { primary: r.name, ...(r.ja ? { ja: r.ja } : {}) },
  aliases: r.aliases ?? [],
  ...(r.realm ? { realm: r.realm } : {}),
});

export const KILLER_VOCAB: readonly VocabEntry[] = data.killers.map(entry);
export const MAP_VOCAB: readonly VocabEntry[] = data.maps.map(entry);
export const REALM_VOCAB: readonly VocabEntry[] = data.realms.map(entry);

/**
 * Theme color of each realm, to help people find maps: one color, or several with their share in %.
 * Chosen by hand to fit the look of the realm in the game; they need not be unique.
 * The order here is the order realms are shown in, so that similar colors sit together.
 */
export const REALM_COLORS: Readonly<Record<string, string | readonly (readonly [color: string, percent: number])[]>> = {
  'the-macmillan-estate': '#2563eb', // blue
  'raccoon-city': '#1e3a8a', // navy
  'gideon-meat-plant': '#22d3ee', // cyan
  'the-subdivisions': '#2dd4bf', // turquoise
  'hawkins-national-laboratory': '#0d9488', // teal
  'autohaven-wreckers': '#16a34a', // green
  'yamaoka-estate': '#5f7a5a', // dull green
  // orange + green
  'withered-isle': [
    ['#f97316', 25],
    ['#16a34a', 75],
  ],
  // orange + blue
  'dvarka-deepwood': [
    ['#f97316', 50],
    ['#2563eb', 50],
  ],
  'coldwind-farm': '#eab308', // yellow
  'forsaken-boneyard': '#d6b37a', // sand
  'grave-of-glenvale': '#92400e', // brown
  'backwater-swamp': '#4a2c17', // dark brown
  'crotus-prenn-asylum': '#8a7b6c', // grey brown
  springwood: '#4b4f54', // asphalt
  haddonfield: '#b4b8bf', // light grey
  'lery-s-memorial-institute': '#e2e5e9', // lighter grey
  ormond: '#ffffff', // white
  'red-forest': '#9333ea', // purple
  'sleepless-district': '#d946ef', // magenta
  'silent-hill': '#000000', // black
  'the-decimated-borgo': '#000000', // black
};

/** Letters and digits only, lower case, hiragana as katakana: "Lery's" = "lerys", "なーす" = "ナース". */
const fold = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u3041-\u3096]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60))
    .replace(/[^\p{L}\p{N}ー]/gu, '');

/** Does an entry match a search typed by the user, in either language or by alias? */
export function matchesVocab(e: VocabEntry, query: string): boolean {
  const q = fold(query);
  return [e.name.primary, e.name.ja ?? '', ...e.aliases].some((x) => fold(x).includes(q));
}
