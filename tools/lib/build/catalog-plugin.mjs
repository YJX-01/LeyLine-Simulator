import { displayData } from '../assets/display-data.mjs';
import {
  buildPreNormalizedBaseBundle,
  normalizeRawBundle,
  normalizeReactionsData,
} from '../catalog/calculation-library.mjs';
import { catalogInventory } from '../catalog/catalog-data.mjs';
import { readContentSource } from '../catalog/content-source.mjs';
import { catalogList, createRuntimeCatalog } from '../catalog/runtime-catalog.mjs';
import { repoPath, sha256 } from '../shared/repo.mjs';

const folderByGroup = {
  characters: 'characters',
  weapons: 'weapons',
  sets: 'artifact-sets',
  actions: 'actions',
};
const prefix = 'virtual:leyline-catalog/';
const displayPrefix = 'virtual:leyline-display/';
const collections = [
  'attributes',
  'tables',
  'formulas',
  'effects',
  'stateMachines',
  'aggregates',
  'sources',
];
const commonJsonSuffix = '/src/game-data/data/calculation/common.json';
const reactionsJsonSuffix = '/src/game-data/data/calculation/reactions.json';
const literal = JSON.stringify;

function recordKey(record) {
  if (!record.identity) return record.id;
  return JSON.stringify([record.identity.namespace ?? 'builtin', record.identity.id]);
}

function runtimeModulePath(subpath) {
  return literal(repoPath('src/game-data', subpath).replaceAll('\\', '/'));
}

export function catalogPlugin() {
  let runtime;
  let baseBundleLiteral;
  const shared = new Map();

  function invalidateCatalog(file, server) {
    const normalized = file.replaceAll('\\', '/');
    if (!['/game-data/data/', '/assets/'].some(dir => normalized.includes(dir))) {
      return false;
    }
    runtime = undefined;
    baseBundleLiteral = undefined;
    for (const [id, module] of server.moduleGraph.idToModuleMap) {
      const normalizedId = id.replaceAll('\\', '/');
      const shouldInvalidate = id.startsWith('\0virtual:leyline-')
        || normalizedId.endsWith(commonJsonSuffix)
        || normalizedId.endsWith(reactionsJsonSuffix);
      if (shouldInvalidate) {
        server.moduleGraph.invalidateModule(module);
      }
    }
    return true;
  }

  return {
    name: 'leyline-canonical-catalog',
    resolveId(id) {
      if (id.startsWith(prefix) || id.startsWith(displayPrefix)) {
        return `\0${id}`;
      }
    },
    configureServer(server) {
      server.watcher.add(['src/game-data/data', 'assets'].map(path => repoPath(path)));
      if (server.config.server.hmr === false) {
        const refresh = file => invalidateCatalog(file, server);
        server.watcher.on('change', refresh).on('add', refresh).on('unlink', refresh);
      }
    },
    handleHotUpdate({ file, server }) {
      if (!invalidateCatalog(file, server)) return;
      server.ws.send({ type: 'full-reload' });
      return [];
    },
    async load(id) {
      const cleanPath = id.split('?')[0].replaceAll('\\', '/');
      if (cleanPath.endsWith(commonJsonSuffix)) {
        this.addWatchFile(cleanPath);
        return literal(normalizeRawBundle(readContentSource(cleanPath)));
      }
      if (cleanPath.endsWith(reactionsJsonSuffix)) {
        this.addWatchFile(cleanPath);
        return literal(normalizeReactionsData(readContentSource(cleanPath)));
      }
      if (id.startsWith(`\0${displayPrefix}`)) {
        const name = id.slice(`\0${displayPrefix}`.length);
        return `export default ${literal(displayData(name))}`;
      }
      if (!id.startsWith(`\0${prefix}`)) return;

      const path = id.slice(prefix.length + 1);
      if (path === 'list') {
        return `export default ${literal(catalogList())}`;
      }
      if (path === 'reaction-bundle') {
        for (const name of ['common.json', 'reactions.json', 'resonances.json']) {
          this.addWatchFile(repoPath('src/game-data/data/calculation', name));
        }
        baseBundleLiteral ??= literal(buildPreNormalizedBaseBundle());
        return `export default ${baseBundleLiteral}`;
      }
      if (path === 'loaders') {
        const inventory = catalogInventory();
        const groups = Object.keys(folderByGroup).map(group => {
          const entries = inventory[group]
            .map(entityId => `${literal(entityId)}:()=>import(${literal(`${prefix}${group}/${entityId}`)})`)
            .join(',');
          return `${group}:{${entries}}`;
        });
        groups.push(`reactionBundle:()=>import(${literal(`${prefix}reaction-bundle`)})`);
        return `export default {${groups.join(',')}}`;
      }
      if (shared.has(path)) {
        return `export default ${shared.get(path)}`;
      }

      const [group, entityId] = path.split('/');
      const catalog = await (runtime ??= createRuntimeCatalog());
      const linked = await catalog.get(group, entityId);
      const file = repoPath('src/game-data/data', folderByGroup[group], `${entityId}.json`);
      this.addWatchFile(file);
      if (group === 'actions') {
        return `export default ${literal(linked)}`;
      }

      const own = catalog.own(group, entityId).calculation.bundle;
      const bundle = linked.calculation.bundle;
      const addition = Object.fromEntries(
        collections.map(field => {
          const keys = new Set(own[field].map(recordKey));
          return [field, bundle[field].filter(record => !keys.has(recordKey(record)))];
        }),
      );
      const bytes = literal(addition);
      const name = `shared/${sha256(bytes)}`;
      shared.set(name, bytes);

      const lines = [
        `import source from ${literal(file.replaceAll('\\', '/'))}`,
        `import shared from ${literal(prefix + name)}`,
      ];
      if (group === 'characters') {
        lines.push(
          `import {assembleCharacter} from ${runtimeModulePath('src/character-metadata.ts')}`,
          `import curves from ${runtimeModulePath('data/tables/character-curves.json')}`,
          `import {APP_VERSION as DATA_VERSION} from ${literal(repoPath('src/schema/src/version.ts').replaceAll('\\', '/'))}`,
          'const entity = assembleCharacter(source, curves, DATA_VERSION)',
        );
      } else {
        lines.push(
          `import {assembleEquipment} from ${runtimeModulePath('src/equipment-metadata.ts')}`,
          'const entity = assembleEquipment(source)',
        );
      }
      lines.push(
        `const bundle = {...entity.calculation.bundle, damageFamilies:${literal(bundle.damageFamilies)}}`,
        'for (const field of Object.keys(shared)) bundle[field] = [...shared[field], ...bundle[field]]',
        'entity.calculation.bundle = bundle',
        'export default entity',
      );
      return lines.join(';\n');
    },
  };
}
