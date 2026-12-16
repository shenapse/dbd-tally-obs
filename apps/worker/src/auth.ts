import { TOKEN_RE } from '@dto/core';

const enc = new TextEncoder();

export function toHex(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** SHA-256 of a string, as lowercase hex. */
export async function sha256Hex(s: string): Promise<string> {
  return toHex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
}

/** Constant-time string comparison (both sides hashed first, so lengths never leak). */
export async function safeEqual(a: string, b: string): Promise<boolean> {
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(a)),
    crypto.subtle.digest('SHA-256', enc.encode(b)),
  ]);
  return crypto.subtle.timingSafeEqual(ha, hb);
}

/** The bearer token of a request, or null. */
export function bearer(req: Request): string | null {
  const h = req.headers.get('Authorization');
  if (!h) return null;
  const m = /^Bearer\s+(\S+)\s*$/i.exec(h);
  return m ? m[1]! : null;
}

/** A well-formed link token (64 hex chars), or null. */
export function linkToken(req: Request): string | null {
  const t = bearer(req);
  return t && TOKEN_RE.test(t) ? t : null;
}

export async function isAdmin(req: Request, adminKey: string | undefined): Promise<boolean> {
  const t = bearer(req);
  if (!t || !adminKey) return false;
  return safeEqual(t, adminKey);
}
