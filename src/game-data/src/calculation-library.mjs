import resonanceData from '../data/calculation/resonances.json' with { type: 'json' };
import { grantBuffs } from '@leyline/schema/buffs';
import { APP_VERSION } from '@leyline/schema/version';
const collections = ['sources', 'tables', 'formulas', 'attributes', 'effects', 'stateMachines', 'aggregates'];
const key = reference => JSON.stringify([reference.namespace, reference.id]);
const reactionLevelIdentity = { namespace: 'builtin', id: 'reaction-level' };
const reactionLevelKey = key(reactionLevelIdentity);

const baseCache = new WeakMap();

function deepFreeze(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const child of Object.values(value)) deepFreeze(child);
  return value;
}

function getBasePublicLibrary(common, reactions) {
  let byReactions = baseCache.get(common);
  if (byReactions && byReactions.has(reactions)) return byReactions.get(reactions);
  if (!byReactions) {
    byReactions = new WeakMap();
    baseCache.set(common, byReactions);
  }

  const publicSource = { id: 'public.resonances', kind: 'definition' };
  const effects = [];
  for (const entry of resonanceData.resonances) grantBuffs(entry, effects, [publicSource.id], resonanceData.facts);
  grantBuffs(resonanceData.gleam, effects, [publicSource.id], resonanceData.facts);
  const bundles = [
    { ...common, effects: [...common.effects, ...effects], sources: [...common.sources, publicSource] },
    reactions.calculation,
  ];
  const bundle = { schemaVersion: APP_VERSION, runtimeVersion: APP_VERSION, requiredFeatures: [], damageFamilies: [] };
  for (const field of ['requiredFeatures', 'damageFamilies']) {
    bundle[field] = [...new Set(bundles.flatMap(entry => entry[field] ?? []))];
  }
  const ownership = {};
  for (const field of collections) {
    const seen = new Set();
    bundle[field] = bundles.flatMap(entry => entry[field]).map(definition => {
      const identity = field === 'sources' ? definition.id : key(definition.identity);
      if (seen.has(identity)) throw new Error(`Duplicate authored ${field} ownership: ${identity}`);
      seen.add(identity);
      return structuredClone(definition);
    });
    ownership[field] = seen;
  }
  if (ownership.tables.has(reactionLevelKey)) {
    throw new Error('reaction-level must derive from reactions.rules.levelMultipliers');
  }
  bundle.tables.push({
    kind: 'integer',
    identity: reactionLevelIdentity,
    start: 0,
    valueType: { kind: 'quantity', unit: 'damage' },
    values: reactions.rules.levelMultipliers.map(value => value === null ? null : { kind: 'quantity', unit: 'damage', value }),
    sources: ['kqm.reaction-levels'],
  });
  ownership.tables.add(reactionLevelKey);

  const entry = { bundle: deepFreeze(bundle), ownership };
  byReactions.set(reactions, entry);
  return entry;
}

/** Lightweight overlay that reuses the immutable base library while enforcing identical ownership checks. */
export function createCalculationLibraryOverlay(common, reactions, entities) {
  const base = getBasePublicLibrary(common, reactions);
  const entityBundles = entities.flatMap(entity => entity.calculation ? [entity.calculation.bundle] : []);
  const delta = {
    schemaVersion: APP_VERSION,
    runtimeVersion: APP_VERSION,
    requiredFeatures: [...new Set([...base.bundle.requiredFeatures, ...entityBundles.flatMap(entry => entry.requiredFeatures ?? [])])],
    damageFamilies: [...new Set([...base.bundle.damageFamilies, ...entityBundles.flatMap(entry => entry.damageFamilies ?? [])])],
  };
  for (const field of collections) {
    const seen = new Set();
    const baseOwned = base.ownership[field];
    const list = [];
    for (const entry of entityBundles) {
      for (const definition of entry[field]) {
        const identity = field === 'sources' ? definition.id : key(definition.identity);
        if (field === 'tables' && identity === reactionLevelKey) {
          throw new Error('reaction-level must derive from reactions.rules.levelMultipliers');
        }
        if (baseOwned.has(identity) || seen.has(identity)) {
          throw new Error(`Duplicate authored ${field} ownership: ${identity}`);
        }
        seen.add(identity);
        list.push(definition);
      }
    }
    delta[field] = list;
  }
  return { kind: 'calculation-library-overlay', base: base.bundle, delta };
}

/** Assemble the explicit authored owners. Duplicate ownership is an error even for equal bytes. */
export function assembleCalculationLibrary(common, reactions, entities) {
  const overlay = createCalculationLibraryOverlay(common, reactions, entities);
  const result = {
    schemaVersion: APP_VERSION,
    runtimeVersion: APP_VERSION,
    requiredFeatures: overlay.delta.requiredFeatures,
    damageFamilies: overlay.delta.damageFamilies,
  };
  for (const field of collections) {
    result[field] = [
      ...overlay.base[field].map(definition => structuredClone(definition)),
      ...overlay.delta[field].map(definition => structuredClone(definition)),
    ];
  }
  return result;
}
