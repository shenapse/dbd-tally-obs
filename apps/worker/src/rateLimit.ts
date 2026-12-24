// Abuse protection helpers.
//
// - Worker level (per client IP): the Workers Rate Limiting API (`ratelimits` bindings in
//   wrangler.jsonc). Counters are per Cloudflare location and eventually consistent, which is
//   fine for abuse protection. Bindings are optional: without one, nothing is limited.
// - Durable Object level (per link / per socket): small in-memory counters. They reset when the
//   object is evicted or hibernates, which only makes them more lenient.

/** The subset of the Workers `RateLimit` binding we use (also implemented by test fakes). */
export interface Limiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

/**
 * Per-IP limiters (Workers Rate Limiting API). Tests may substitute fakes here; otherwise the
 * `ratelimits` bindings from wrangler.jsonc are used, and a missing binding means no limit.
 */
export const rateLimiters: { admin?: Limiter; authFail?: Limiter; login?: Limiter } = {};

/** Client IP for per-IP limits. `CF-Connecting-IP` is set by Cloudflare (absent in local dev). */
export function clientIp(req: Request): string {
  return req.headers.get('CF-Connecting-IP') ?? 'local';
}

/** True if allowed. Fails open (with a log line) if the limiter itself errors. */
export async function allow(limiter: Limiter | undefined, key: string): Promise<boolean> {
  if (!limiter) return true;
  try {
    return (await limiter.limit({ key })).success;
  } catch (e) {
    console.error('rate limiter error', e);
    return true;
  }
}

/**
 * Remembers keys that recently exceeded a limit (per isolate), so requests from them can be refused
 * before doing any work. Bounded: when full, the oldest entry is dropped.
 */
export class Blocklist {
  private readonly until = new Map<string, number>();
  constructor(private readonly max = 10_000) {}

  block(key: string, untilMs: number): void {
    this.until.delete(key);
    if (this.until.size >= this.max) this.until.delete(this.until.keys().next().value!);
    this.until.set(key, untilMs);
  }

  /** Seconds the key is still blocked for (0 = not blocked). */
  blockedFor(key: string, nowMs: number): number {
    const t = this.until.get(key);
    if (t === undefined) return 0;
    if (t <= nowMs) {
      this.until.delete(key);
      return 0;
    }
    return Math.ceil((t - nowMs) / 1000);
  }

  clear(): void {
    this.until.clear();
  }
}

/**
 * Token bucket: `burst` tokens, refilled continuously at `perSec`. Each request takes one token.
 * With burst 50 and 10/s, a person tapping counters several times per second is never limited;
 * a script hammering the endpoint is limited to ~10 requests/s after the first 50.
 */
export class TokenBuckets {
  private readonly buckets = new Map<string, { tokens: number; at: number }>();
  constructor(
    public burst: number,
    public perSec: number,
    private readonly max = 10_000,
  ) {}

  /** 0 if allowed (a token was taken), else seconds until a token is available. */
  take(key: string, nowMs: number): number {
    let b = this.buckets.get(key);
    if (!b) {
      if (this.buckets.size >= this.max) this.buckets.delete(this.buckets.keys().next().value!);
      b = { tokens: this.burst, at: nowMs };
      this.buckets.set(key, b);
    }
    const elapsed = Math.max(0, nowMs - b.at) / 1000;
    b.tokens = Math.min(this.burst, b.tokens + elapsed * this.perSec);
    b.at = nowMs;
    if (b.tokens >= 1) {
      b.tokens -= 1;
      return 0;
    }
    return Math.max(1, Math.ceil((1 - b.tokens) / this.perSec));
  }

  clear(): void {
    this.buckets.clear();
  }
}

/** Fixed one-second window message counter, e.g. per WebSocket. */
export class FloodCounter<K extends object> {
  private readonly windows = new WeakMap<K, { start: number; count: number }>();
  constructor(public perSec: number) {}

  /** Count one message; false once the key exceeds `perSec` messages within the current second. */
  hit(key: K, nowMs: number): boolean {
    let w = this.windows.get(key);
    if (!w || nowMs - w.start >= 1000) {
      w = { start: nowMs, count: 0 };
      this.windows.set(key, w);
    }
    w.count++;
    return w.count <= this.perSec;
  }
}
