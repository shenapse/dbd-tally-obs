import path from 'node:path';
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-pool-workers';
import { defineConfig } from 'vitest/config';

export default defineConfig(async () => {
  const migrations = await readD1Migrations(path.join(import.meta.dirname, 'migrations'));
  return {
    plugins: [
      cloudflareTest({
        main: './src/index.ts',
        wrangler: { configPath: './wrangler.jsonc' },
        miniflare: {
          bindings: {
            DISCORD_CLIENT_ID: '123456789',
            DISCORD_CLIENT_SECRET: 'test-secret',
            ADMIN_DISCORD_IDS: '900000000000000001, 900000000000000002',
            TEST_MIGRATIONS: migrations,
          },
          // The real limiters stay bound (and are exercised once), but with limits the whole suite
          // never reaches; limit behaviour is tested with fakes (see test/rateLimit.test.ts).
          ratelimits: {
            ADMIN_RATE_LIMITER: { namespace_id: '41001', simple: { limit: 1_000_000, period: 60 } },
            AUTH_FAIL_RATE_LIMITER: { namespace_id: '41002', simple: { limit: 1_000_000, period: 60 } },
            LOGIN_RATE_LIMITER: { namespace_id: '41003', simple: { limit: 1_000_000, period: 60 } },
          },
        },
      }),
    ],
    test: {
      setupFiles: ['./test/setup.ts'],
    },
  };
});
