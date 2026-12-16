import type { CSSProperties } from 'react';
import type { Theme } from '@dto/core';

/** Panel background the overlay draws on (rgba(10,12,18,.88) ≈ #0a0c12). */
const PANEL_BG: Rgb = [10, 12, 18];
type Rgb = [number, number, number];

export function parseHex(c: string | undefined): Rgb | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec((c ?? '').trim());
  if (!m) return null;
  const h = m[1]!.length === 3 ? [...m[1]!].map((x) => x + x).join('') : m[1]!;
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as Rgb;
}

const lin = (v: number) => {
  const s = v / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
export const luminance = ([r, g, b]: Rgb) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
export function contrast(a: Rgb, b: Rgb): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
}
const mix = (a: Rgb, b: Rgb, t: number): Rgb => a.map((v, i) => Math.round(v + (b[i]! - v) * t)) as Rgb;
const hex = (c: Rgb) => `#${c.map((v) => v.toString(16).padStart(2, '0')).join('')}`;

/** Text color for content drawn on a `bg` fill: near-black or white, whichever reads better. */
export function inkOn(bg: string): string {
  const c = parseHex(bg);
  if (!c) return '#ffffff';
  return contrast(c, [255, 255, 255]) >= contrast(c, [17, 17, 17]) ? '#ffffff' : '#111111';
}

/** `color` lightened until it reaches `min` contrast on the dark overlay panels (for colored text). */
export function readableOnDark(color: string, min = 4.5): string {
  const c = parseHex(color);
  if (!c) return color;
  let out = c;
  for (let t = 0.1; contrast(out, PANEL_BG) < min && t <= 1; t += 0.1) out = mix(c, [255, 255, 255], t);
  return hex(out);
}

/**
 * CSS variables every overlay scene reads, derived from the event theme:
 * --ov-primary / --ov-accent fills, --ov-on-primary text on a primary fill, and
 * --ov-primary-text / --ov-accent-text for colored text on the dark panels.
 */
export function themeVars(theme: Theme): CSSProperties {
  return {
    '--ov-primary': theme.primary,
    '--ov-accent': theme.accent,
    '--ov-on-primary': inkOn(theme.primary),
    '--ov-primary-text': readableOnDark(theme.primary),
    '--ov-accent-text': readableOnDark(theme.accent),
  } as CSSProperties;
}
