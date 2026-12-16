/** Max entity id length accepted by the schema. */
const MAX_ID = 64;

/** FNV-1a 32-bit hash as 8 hex chars. */
function hash8(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/**
 * `prefix + suffix` when it fits in 64 chars (unchanged ids for normal inputs). Otherwise the
 * prefix is shortened and tagged with a hash of itself, keeping the suffix intact, so distinct
 * inputs still give distinct ids (plain truncation would collapse them into one id).
 * Internal to the generators.
 */
export function fitId(prefix: string, suffix = ''): string {
  const full = prefix + suffix;
  if (full.length <= MAX_ID) return full;
  return `${prefix.slice(0, Math.max(0, MAX_ID - suffix.length - 9))}_${hash8(prefix)}${suffix}`;
}
