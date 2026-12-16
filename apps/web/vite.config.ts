import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { cloudflare } from '@cloudflare/vite-plugin';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// One Worker serves both the SPA (static assets + SPA fallback) and /api/*.
// NO_CF=1 disables the Cloudflare plugin and proxies /api (incl. WebSockets) to a separately
// running `wrangler dev` (default http://localhost:8787, override with API_TARGET).
const workerConfig = fileURLToPath(new URL('../worker/wrangler.jsonc', import.meta.url));
const useCf = process.env.NO_CF !== '1' && existsSync(workerConfig);
const apiTarget = process.env.API_TARGET ?? 'http://localhost:8787';

export default defineConfig({
  plugins: [
    react(),
    ...(useCf ? [cloudflare({ configPath: '../worker/wrangler.jsonc' })] : []),
    cloudflare()
  ],
  server: useCf ? {} : { proxy: { '/api': { target: apiTarget, ws: true, changeOrigin: true } } },
  preview: useCf ? {} : { proxy: { '/api': { target: apiTarget, ws: true, changeOrigin: true } } },
});