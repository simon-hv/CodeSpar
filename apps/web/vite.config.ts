import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

const webPort = Number(process.env.WEB_PORT ?? 31411);
const serverPort = Number(process.env.SERVER_PORT ?? 31412);
const serverTarget = `http://127.0.0.1:${serverPort}`;

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    host: '0.0.0.0',
    port: webPort,
    strictPort: true,
    allowedHosts: ['mock-coding.lab.simon-hv.dev'],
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
