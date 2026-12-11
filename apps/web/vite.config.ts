import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';
// Relative path, not `@codespar/shared`: Vite bundles relative imports into the config but loads
// workspace packages with plain Node, which cannot resolve the package's `.js` → `.ts` imports.
import { ALLOWED_HOSTS_ENV, parseAllowedHosts } from '../../packages/shared/src/allowedHosts.js';

const webPort = Number(process.env.WEB_PORT ?? 31411);
const serverPort = Number(process.env.SERVER_PORT ?? 31412);
const serverTarget = `http://127.0.0.1:${serverPort}`;

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    // Loopback by default (there is no auth). WEB_HOST=0.0.0.0 makes it reachable from a LAN.
    host: process.env.WEB_HOST ?? '127.0.0.1',
    port: webPort,
    strictPort: true,
    // Extra Host headers to accept (LAN name, reverse proxy); same list as the API Origin check.
    allowedHosts: parseAllowedHosts(process.env[ALLOWED_HOSTS_ENV]),
    proxy: {
      '/api': { target: serverTarget, changeOrigin: true },
      '/ws': { target: serverTarget, ws: true, changeOrigin: true },
    },
  },
  test: {
    name: 'web',
    environment: 'jsdom',
  },
});
