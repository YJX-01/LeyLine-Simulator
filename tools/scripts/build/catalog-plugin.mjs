import { displayData } from '../../lib/assets/display-data.mjs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { buildPreNormalizedBaseBundle, normalizeRawBundle, normalizeReactionsData } from '../../lib/catalog/calculation-library.mjs';
import { catalogInventory } from '../../lib/catalog/catalog-data.mjs';
import { readContentSource } from '../../lib/catalog/content-source.mjs';
import { catalogList, createRuntimeCatalog } from '../../lib/catalog/runtime-catalog.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const folder = { characters: 'characters', weapons: 'weapons', sets: 'artifact-sets', actions: 'actions' };
const prefix = 'virtual:leyline-catalog/';
const collections = ['attributes', 'tables', 'formulas', 'effects', 'stateMachines', 'aggregates', 'sources'];
const key = record => record.identity ? JSON.stringify([record.identity.namespace ?? 'builtin', record.identity.id]) : record.id;
const literal = JSON.stringify;
const commonJsonSuffix = '/src/game-data/data/calculation/common.json';
const reactionsJsonSuffix = '/src/game-data/data/calculation/reactions.json';

export function catalogPlugin() {
  let runtime;
  let baseBundleLiteral;
  const shared = new Map();
  function invalidateCatalog(file, server) {
    const path = file.replaceAll('\\', '/');
    if (!['/game-data/data/', '/assets/'].some(folder => path.includes(folder))) return false;
    runtime = undefined;
    baseBundleLiteral = undefined;
    for (const [id, module] of server.moduleGraph.idToModuleMap) {
      if (id.startsWith('\0virtual:leyline-') || id.replaceAll('\\', '/').endsWith(commonJsonSuffix) || id.replaceAll('\\', '/').endsWith(reactionsJsonSuffix)) {
        server.moduleGraph.invalidateModule(module);
      }
    }
    return true;
  }
  return {
    name: 'leyline-canonical-catalog',
    resolveId(id) { if (id.startsWith(prefix) || id.startsWith('virtual:leyline-display/')) return '\0' + id; },
    configureServer(server) {
      server.watcher.add(['src/game-data/data', 'assets'].map(path => resolve(root, path)));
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
      if (id.startsWith('\0virtual:leyline-display/')) return 'export default ' + literal(displayData(id.slice('\0virtual:leyline-display/'.length)));
      if (!id.startsWith('\0' + prefix)) return;
      const path = id.slice(prefix.length + 1);
      if (path === 'list') return 'export default ' + literal(catalogList());
      if (path === 'reaction-bundle') {
        for (const name of ['common.json', 'reactions.json', 'resonances.json']) {
          this.addWatchFile(resolve(root, 'src/game-data/data/calculation', name));
        }
        baseBundleLiteral ??= literal(buildPreNormalizedBaseBundle());
        return 'export default ' + baseBundleLiteral;
      }
      if (path === 'loaders') {
        const inventory = catalogInventory();
        const groups = Object.keys(folder).map(group => group + ':{' + inventory[group].map(id =>
          literal(id) + ':()=>import(' + literal(prefix + group + '/' + id) + ')').join(',') + '}');
        groups.push('reactionBundle:()=>import(' + literal(prefix + 'reaction-bundle') + ')');
        return 'export default {' + groups.join(',') + '}';
      }
      if (shared.has(path)) return 'export default ' + shared.get(path);
      const [group, entityId] = path.split('/');
      const catalog = await (runtime ??= createRuntimeCatalog());
      const linked = await catalog.get(group, entityId);
      const file = resolve(root, 'src/game-data/data', folder[group], entityId + '.json');
      this.addWatchFile(file);
      if (group === 'actions') return 'export default ' + literal(linked);
      const own = catalog.own(group, entityId).calculation.bundle, bundle = linked.calculation.bundle;
      const addition = Object.fromEntries(collections.map(field => {
        const keys = new Set(own[field].map(key));
        return [field, bundle[field].filter(record => !keys.has(key(record)))];
      }));
      const bytes = literal(addition), name = 'shared/' + createHash('sha256').update(bytes).digest('hex');
      shared.set(name, bytes);
      const runtimePath = p => literal(resolve(root, 'src/game-data', p).replaceAll('\\','/'));
      const lines = ['import source from ' + literal(file.replaceAll('\\','/')), 'import shared from ' + literal(prefix + name)];
      if (group === 'characters') lines.push('import {assembleCharacter} from ' + runtimePath('src/character-metadata.ts'),
        'import curves from ' + runtimePath('data/tables/character-curves.json'), 'import {DATA_VERSION} from ' + runtimePath('src/version.ts'),
        'const entity = assembleCharacter(source, curves, DATA_VERSION)');
      else lines.push('import {assembleEquipment} from ' + runtimePath('src/equipment-metadata.ts'), 'const entity = assembleEquipment(source)');
      lines.push('const bundle = {...entity.calculation.bundle, damageFamilies:' + literal(bundle.damageFamilies) + '}',
        'for (const field of Object.keys(shared)) bundle[field] = [...shared[field], ...bundle[field]]',
        'entity.calculation.bundle = bundle', 'export default entity');
      return lines.join(';\n');
    },
  };
}
