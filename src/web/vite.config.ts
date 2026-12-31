import { catalogPlugin } from '../../tools/lib/build/catalog-plugin.mjs';
import { defineConfig, type Plugin } from 'vite';
import { serveEnka } from './server/enka.mjs';
import vue from '@vitejs/plugin-vue';
import { thirdPartyBundle } from '../../tools/lib/build/third-party-bundle.mjs';

const staticJsonImportWithAttrs = /(from\s+['"][^'"]+\.json['"])\s+with\s*\{\s*type\s*:\s*['"]json['"]\s*\}/g;

// Vite 7's build-import-analysis strips static JSON import attributes only in files containing
// dynamic `import(...)`, causing Rollup attribute-mismatch warnings against static-only files.
function stripJsonImportAttributes(): Plugin {
  return {
    name: 'leyline-strip-json-import-attributes',
    apply: 'build',
    transform(code) {
      if (!code.includes('.json') || !code.includes('with')) return null;
      const next = code.replace(staticJsonImportWithAttrs, '$1');
      return next === code ? null : { code: next, map: null };
    },
  };
}

export default defineConfig({
  publicDir: '../../.cache/public',
  plugins: [
    catalogPlugin(),
    thirdPartyBundle(),
    stripJsonImportAttributes(),
    vue(),
    {
      name: 'leyline-enka-import',
      configureServer(server) {
        server.middlewares.use((request, response, next) => {
          const match = /^\/api\/enka\/(\d{9,10})(?:\?.*)?$/.exec(request.url ?? '');
          if (match) void serveEnka(request, response, match[1]);
          else next();
        });
      },
    },
  ],
  worker: {
    format: 'es',
    plugins: () => [stripJsonImportAttributes()],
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
  build: {
    manifest: true,
    assetsInlineLimit: 1024,
    rollupOptions: {
      output: {
        manualChunks(id) {
          const normalized = id.replaceAll('\\', '/');
          if (normalized.includes('/node_modules/zrender/')) return 'viz-zrender';
          if (normalized.includes('/node_modules/zod/')) return 'vendor-zod';
          if (normalized.includes('/src/schema/src/version.ts')) return 'app-version';
          if (
            normalized.includes('/src/engine/src/calculation/core/')
            || normalized.includes('/src/engine/src/calculation/runtime/')
            || normalized.includes('/src/game-data/data/calculation/')
          ) {
            return 'calculation-engine';
          }
          return undefined;
        },
      },
      onwarn(warning, warn) {
        // Upstream zod@4.6.7 prose comments mention `@__PURE__`, triggering Rollup INVALID_ANNOTATION noise.
        if (
          warning.code === 'INVALID_ANNOTATION'
          && warning.id?.replaceAll('\\', '/').includes('/node_modules/zod/')
        ) {
          return;
        }
        warn(warning);
      },
    },
  },
});
