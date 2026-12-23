import { assembleCalculationLibrary as assembleLibrary } from './domain-modules.mjs';
import { catalogInventory, readCalculationData } from './catalog-data.mjs';

const refKeys = new Set([
  'identity',
  'key',
  'formula',
  'table',
  'calculation',
  'amplifying',
  'additive',
  'mastery',
  'attribute',
  'itemFormula',
  'buff',
]);

function isBareBuiltinRef(value) {
  return Boolean(
    value
    && typeof value === 'object'
    && !Array.isArray(value)
    && typeof value.id === 'string'
    && !('namespace' in value)
    && Object.keys(value).length === 1,
  );
}

export function normalizeCalculationRefs(value) {
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(normalizeCalculationRefs);
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (refKeys.has(k) && isBareBuiltinRef(v)) {
      out[k] = { namespace: 'builtin', id: v.id };
    } else if (k === 'attributes' && Array.isArray(v)) {
      out[k] = v.map(item => (
        isBareBuiltinRef(item)
          ? { namespace: 'builtin', id: item.id }
          : normalizeCalculationRefs(item)
      ));
    } else {
      out[k] = normalizeCalculationRefs(v);
    }
  }
  return out;
}

export function normalizeRawBundle(input) {
  if (!input || typeof input !== 'object') return input;
  const normalized = normalizeCalculationRefs(input);
  const withSources = list => (list ?? []).map(item => ('sources' in item ? item : { ...item, sources: [] }));
  const result = {
    damageFamilies: [...(normalized.damageFamilies ?? [])],
    sources: [...(normalized.sources ?? [])],
    tables: withSources(normalized.tables),
    formulas: withSources(normalized.formulas),
    attributes: withSources(normalized.attributes),
    effects: withSources(normalized.effects),
    stateMachines: withSources(normalized.stateMachines).map(m => ({
      ...m,
      requirements: m.requirements ?? [],
    })),
    aggregates: withSources(normalized.aggregates),
  };
  Object.defineProperty(result, '__leylineNormalized', { value: true });
  return result;
}

export function normalizeReactionsData(reactions) {
  return { ...reactions, calculation: normalizeRawBundle(reactions.calculation) };
}

function normalizeEntity(entity) {
  if (!entity?.calculation?.bundle) return entity;
  if (entity.calculation.bundle.__leylineNormalized) return entity;
  return {
    ...entity,
    calculation: {
      ...entity.calculation,
      bundle: normalizeRawBundle(entity.calculation.bundle),
    },
  };
}

export function assembleCalculationLibrary(common, reactions, entities) {
  const normCommon = common?.__leylineNormalized ? common : normalizeRawBundle(common);
  const normReactions = reactions?.calculation?.__leylineNormalized
    ? reactions
    : normalizeReactionsData(reactions);
  const normEntities = entities.map(normalizeEntity);
  return assembleLibrary(normCommon, normReactions, normEntities);
}

export function buildPreNormalizedBaseBundle(read = readCalculationData) {
  const base = 'src/game-data/data';
  return assembleCalculationLibrary(
    read(`${base}/calculation/common.json`),
    read(`${base}/calculation/reactions.json`),
    [],
  );
}

/** Read the same maintained inputs for independent numeric checks, without generated snapshots. */
export function readCalculationLibrary(read = readCalculationData, manifest = catalogInventory()) {
  const base = 'src/game-data/data';
  const groups = [
    ['characters', manifest.characters],
    ['weapons', manifest.weapons],
    ['artifact-sets', manifest.sets],
    ['actions', manifest.actions],
  ];
  const entities = groups.flatMap(([folder, ids]) => ids.map(id => read(`${base}/${folder}/${id}.json`)));
  return assembleCalculationLibrary(
    read(`${base}/calculation/common.json`),
    read(`${base}/calculation/reactions.json`),
    entities,
  );
}
