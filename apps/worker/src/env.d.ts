declare namespace Cloudflare {
  interface Env {
    EVENT_ROOM: DurableObjectNamespace<import('./eventRoom').EventRoom>;
    REGISTRY: D1Database;
    ADMIN_KEY: string;
    /** Static assets (the SPA). Absent in unit tests. */
    ASSETS?: Fetcher;
  }
}
interface Env extends Cloudflare.Env {}
