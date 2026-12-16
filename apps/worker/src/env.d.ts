declare namespace Cloudflare {
  interface Env {
    EVENT_ROOM: DurableObjectNamespace<import('./eventRoom').EventRoom>;
    REGISTRY: D1Database;
    ADMIN_KEY: string;
    /** Static assets (the SPA). Absent in unit tests. */
    ASSETS?: Fetcher;
    /** Per-IP limit on /api/admin/* (wrangler.jsonc `ratelimits`). Optional: absent → unlimited. */
    ADMIN_RATE_LIMITER?: RateLimit;
    /** Per-IP limit on failed bearer auth (401) on /api/e/*. Optional: absent → unlimited. */
    AUTH_FAIL_RATE_LIMITER?: RateLimit;
  }
}
interface Env extends Cloudflare.Env {}
