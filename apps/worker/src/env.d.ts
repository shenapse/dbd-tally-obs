declare namespace Cloudflare {
  interface Env {
    EVENT_ROOM: DurableObjectNamespace<import('./eventRoom').EventRoom>;
    REGISTRY: D1Database;
    /** Discord OAuth2 application (secrets). Without them nobody can log in. */
    DISCORD_CLIENT_ID?: string;
    DISCORD_CLIENT_SECRET?: string;
    /** Discord user ids of the instance admins, comma separated. */
    ADMIN_DISCORD_IDS?: string;
    /** Public origin, only needed behind a proxy that rewrites the host (e.g. NO_CF=1 dev). */
    PUBLIC_ORIGIN?: string;
    /** Static assets (the SPA). Absent in unit tests. */
    ASSETS?: Fetcher;
    /** Per-IP limit on /api/admin/* (wrangler.jsonc `ratelimits`). Optional: absent → unlimited. */
    ADMIN_RATE_LIMITER?: RateLimit;
    /** Per-IP limit on failed bearer auth (401) on /api/e/*. Optional: absent → unlimited. */
    AUTH_FAIL_RATE_LIMITER?: RateLimit;
    /** Per-IP limit on login callbacks. Optional: absent → unlimited. */
    LOGIN_RATE_LIMITER?: RateLimit;
  }
}
interface Env extends Cloudflare.Env {}
