import { catalogPlugin } from './tools/scripts/build/catalog-plugin.mjs';
import { defineConfig } from 'vitest/config';
import { resolve } from 'node:path';
export default defineConfig({
  plugins: [catalogPlugin()],
  resolve: {
    alias: {
      '@leyline/schema/version': resolve('src/schema/src/common/version.ts'),
      '@leyline/schema/content-hash': resolve('src/schema/src/common/content-hash.ts'),
      '@leyline/schema/metadata-fields': resolve('src/schema/src/content/metadata-fields.ts'),
      '@leyline/schema/buffs': resolve('src/schema/src/calculation/buffs.ts'),
      '@leyline/schema/hit-bindings': resolve('src/schema/src/calculation/hit-bindings.ts'),
      '@leyline/schema/party-infusion': resolve('src/schema/src/calculation/party-infusion.ts'),
      '@leyline/schema/enka': resolve('src/schema/src/exchange/enka.ts'),
      '@leyline/schema': resolve('src/schema/src/index.ts'),
      '@leyline/game-data/version': resolve('src/game-data/src/version.ts'),
      '@leyline/game-data/character-file': resolve('src/game-data/src/character-file.ts'),
      '@leyline/game-data/calculation-library': resolve('src/game-data/src/calculation-library.ts'),
      '@leyline/game-data/link-content': resolve('src/game-data/src/link-content.ts'),
      '@leyline/game-data/character-metadata': resolve('src/game-data/src/character-metadata.ts'),
      '@leyline/game-data/equipment-metadata': resolve('src/game-data/src/equipment-metadata.ts'),
      '@leyline/game-data/artifact-probability': resolve('src/game-data/src/artifact-probability.ts'),
      '@leyline/game-data': resolve('src/game-data/src/index.ts'),
      '@leyline/engine': resolve('src/engine/src/index.ts'),
      vue: resolve('src/web/node_modules/vue'),
      pinia: resolve('src/web/node_modules/pinia'),
    },
  },
  test: {
    maxWorkers: 3,
    include: ['tests/unit/**/*.test.ts', 'tests/integration/app/**/*.test.ts'],
  },
});
