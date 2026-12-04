import { catalogPlugin } from '../../tools/scripts/build/catalog-plugin.mjs';
import { defineConfig } from 'vite';
import { serveEnka } from './server/enka.mjs';
import vue from '@vitejs/plugin-vue';
import { thirdPartyBundle } from '../../tools/scripts/build/third-party-bundle.mjs';
export default defineConfig({
  publicDir: '../../.cache/public',
  plugins: [catalogPlugin(), thirdPartyBundle(), vue(), { name: 'leyline-enka-import', configureServer(server) { server.middlewares.use((request, response, next) => { const match = /^\/api\/enka\/(\d{9,10})(?:\?.*)?$/.exec(request.url ?? ''); if (match) void serveEnka(request, response, match[1]); else next(); }); } }],
  worker: {
    format: 'es',
    rollupOptions: {
      output: {
        manualChunks(id) {
          const normalized = id.replaceAll('\\', '/');
          if (normalized.includes('/node_modules/zod/')) return 'worker-zod';
          if (normalized.includes('/src/schema/')) return 'worker-schema';
          return undefined;
        },
      },
    },
  },
  build: { manifest: true, assetsInlineLimit: 1024 },
});
