import resonanceData from '../data/calculation/resonances.json' with { type: 'json' };
import { grantBuffs } from '@leyline/schema/buffs';
import type { CalculationBundle, DefinitionRef, EffectDefinition, SourceRecord } from '@leyline/schema';

const collections = ['sources', 'tables', 'formulas', 'attributes', 'effects', 'stateMachines', 'aggregates'] as const;
type CollectionField = typeof collections[number];

type BundleLike = {
  damageFamilies?: readonly string[];
  sources?: readonly SourceRecord[];
  tables?: readonly CalculationBundle['tables'][number][];
  formulas?: readonly CalculationBundle['formulas'][number][];
  attributes?: readonly CalculationBundle['attributes'][number][];
  effects?: readonly EffectDefinition[];
  stateMachines?: readonly CalculationBundle['stateMachines'][number][];
  aggregates?: readonly CalculationBundle['aggregates'][number][];
};

const refKeys = new Set(['identity', 'key', 'formula', 'table', 'calculation', 'amplifying', 'additive', 'mastery', 'attribute', 'itemFormula', 'buff']);
function normalizeRefs<T>(value: T): T {
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(normalizeRefs) as T;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (refKeys.has(k) && v && typeof v === 'object' && !Array.isArray(v) && typeof (v as Record<string, unknown>).id === 'string' && !('namespace' in v) && Object.keys(v).length === 1) {
      out[k] = { namespace: 'builtin', id: (v as Record<string, unknown>).id };
    } else if (k === 'attributes' && Array.isArray(v)) {
      out[k] = v.map(item => (item && typeof item === 'object' && !Array.isArray(item) && typeof (item as Record<string, unknown>).id === 'string' && !('namespace' in item) && Object.keys(item).length === 1)
        ? { namespace: 'builtin', id: (item as Record<string, unknown>).id }
        : normalizeRefs(item));
    } else {
      out[k] = normalizeRefs(v);
    }
  }
  return out as T;
}

function normalizeRawBundle(input: BundleLike): CalculationBundle {
  const normalized = normalizeRefs(input);
  const addSources = <T extends object>(list: readonly T[] | undefined) => (list ?? []).map(item => ('sources' in item ? item : { ...item, sources: [] }));
  return {
    damageFamilies: [...(normalized.damageFamilies ?? [])],
    sources: [...(normalized.sources ?? [])],
    tables: addSources(normalized.tables) as CalculationBundle['tables'],
    formulas: addSources(normalized.formulas) as CalculationBundle['formulas'],
    attributes: addSources(normalized.attributes) as CalculationBundle['attributes'],
    effects: addSources(normalized.effects) as CalculationBundle['effects'],
    stateMachines: addSources(normalized.stateMachines).map(m => ({ ...m, requirements: m.requirements ?? [] })) as CalculationBundle['stateMachines'],
    aggregates: addSources(normalized.aggregates) as CalculationBundle['aggregates'],
  };
}

type ReactionsLibraryLike = {
  calculation: BundleLike;
  rules: { levelMultipliers: readonly (number | null)[] };
};

type EntityWithBundleLike = {
  calculation?: { bundle: BundleLike };
};

type BaseLibraryEntry = {
  bundle: CalculationBundle;
  ownership: Record<CollectionField, Set<string>>;
};

export interface CalculationLibraryOverlay {
  kind: 'calculation-library-overlay';
  base: CalculationBundle;
  delta: CalculationBundle;
}

const key = (reference: { namespace?: string; id: string }): string => JSON.stringify([reference.namespace ?? 'builtin', reference.id]);
const reactionLevelIdentity: DefinitionRef = { namespace: 'builtin', id: 'reaction-level' };
const reactionLevelKey = key(reactionLevelIdentity);

const baseCache = new WeakMap<object, WeakMap<object, BaseLibraryEntry>>();

function deepFreeze<T>(value: T): T {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
  return value;
}

function collectClonedField<K extends CollectionField>(
  field: K,
  bundles: readonly BundleLike[],
  seen: Set<string>,
): CalculationBundle[K] {
  const result: unknown[] = [];
  for (const entry of bundles) {
    for (const definition of entry[field] ?? []) {
      const identity = field === 'sources'
        ? (definition as SourceRecord).id
        : key((definition as { identity: DefinitionRef }).identity);
      if (seen.has(identity)) throw new Error(`Duplicate authored ${field} ownership: ${identity}`);
      seen.add(identity);
      result.push(structuredClone(definition));
    }
  }
  return result as CalculationBundle[K];
}

function collectDeltaField<K extends CollectionField>(
  field: K,
  entityBundles: readonly BundleLike[],
  baseOwned: Set<string>,
): CalculationBundle[K] {
  const seen = new Set<string>();
  const list: unknown[] = [];
  for (const entry of entityBundles) {
    for (const definition of entry[field] ?? []) {
      const identity = field === 'sources'
        ? (definition as SourceRecord).id
        : key((definition as { identity: DefinitionRef }).identity);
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
  return list as CalculationBundle[K];
}

function getBasePublicLibrary(commonInput: unknown, reactionsInput: unknown): BaseLibraryEntry {
  const commonObj = commonInput as object;
  const reactionsObj = reactionsInput as object;
  let byReactions = baseCache.get(commonObj);
  if (byReactions && byReactions.has(reactionsObj)) return byReactions.get(reactionsObj)!;
  if (!byReactions) {
    byReactions = new WeakMap();
    baseCache.set(commonObj, byReactions);
  }

  const common = normalizeRawBundle(commonInput as BundleLike);
  const reactions = reactionsInput as ReactionsLibraryLike;
  const reactionsCalc = normalizeRawBundle(reactions.calculation);
  const publicSource: SourceRecord = { id: 'public.resonances', kind: 'definition' };
  const effects: EffectDefinition[] = [];
  for (const entry of resonanceData.resonances) grantBuffs(entry, effects, [publicSource.id], resonanceData.facts);
  grantBuffs(resonanceData.gleam, effects, [publicSource.id], resonanceData.facts);
  const bundles: BundleLike[] = [
    { ...common, effects: [...common.effects, ...effects], sources: [...common.sources, publicSource] },
    reactionsCalc,
  ];
  const ownership: Record<CollectionField, Set<string>> = {
    sources: new Set(),
    tables: new Set(),
    formulas: new Set(),
    attributes: new Set(),
    effects: new Set(),
    stateMachines: new Set(),
    aggregates: new Set(),
  };
  const bundle: CalculationBundle = {
    damageFamilies: [...new Set(bundles.flatMap(entry => entry.damageFamilies ?? []))],
    sources: collectClonedField('sources', bundles, ownership.sources),
    tables: collectClonedField('tables', bundles, ownership.tables),
    formulas: collectClonedField('formulas', bundles, ownership.formulas),
    attributes: collectClonedField('attributes', bundles, ownership.attributes),
    effects: collectClonedField('effects', bundles, ownership.effects),
    stateMachines: collectClonedField('stateMachines', bundles, ownership.stateMachines),
    aggregates: collectClonedField('aggregates', bundles, ownership.aggregates),
  };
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

  const entry: BaseLibraryEntry = { bundle: deepFreeze(bundle), ownership };
  byReactions.set(reactionsObj, entry);
  return entry;
}

/** Lightweight overlay that reuses the immutable base library while enforcing identical ownership checks. */
export function createCalculationLibraryOverlay(
  common: unknown,
  reactions: unknown,
  entities: readonly unknown[],
): CalculationLibraryOverlay {
  const base = getBasePublicLibrary(common, reactions);
  const entityBundles = (entities as readonly EntityWithBundleLike[]).flatMap(entity => entity.calculation ? [normalizeRawBundle(entity.calculation.bundle)] : []);
  const delta: CalculationBundle = {
    damageFamilies: [...new Set([...(base.bundle.damageFamilies ?? []), ...entityBundles.flatMap(entry => entry.damageFamilies ?? [])])],
    sources: collectDeltaField('sources', entityBundles, base.ownership.sources),
    tables: collectDeltaField('tables', entityBundles, base.ownership.tables),
    formulas: collectDeltaField('formulas', entityBundles, base.ownership.formulas),
    attributes: collectDeltaField('attributes', entityBundles, base.ownership.attributes),
    effects: collectDeltaField('effects', entityBundles, base.ownership.effects),
    stateMachines: collectDeltaField('stateMachines', entityBundles, base.ownership.stateMachines),
    aggregates: collectDeltaField('aggregates', entityBundles, base.ownership.aggregates),
  };
  return { kind: 'calculation-library-overlay', base: base.bundle, delta };
}

/** Assemble the explicit authored owners. Duplicate ownership is an error even for equal bytes. */
export function assembleCalculationLibrary(common: unknown, reactions: unknown, entities: readonly unknown[]): CalculationBundle {
  const overlay = createCalculationLibraryOverlay(common, reactions, entities);
  return {
    damageFamilies: overlay.delta.damageFamilies,
    sources: [...overlay.base.sources.map(definition => structuredClone(definition)), ...overlay.delta.sources.map(definition => structuredClone(definition))],
    tables: [...overlay.base.tables.map(definition => structuredClone(definition)), ...overlay.delta.tables.map(definition => structuredClone(definition))],
    formulas: [...overlay.base.formulas.map(definition => structuredClone(definition)), ...overlay.delta.formulas.map(definition => structuredClone(definition))],
    attributes: [...overlay.base.attributes.map(definition => structuredClone(definition)), ...overlay.delta.attributes.map(definition => structuredClone(definition))],
    effects: [...overlay.base.effects.map(definition => structuredClone(definition)), ...overlay.delta.effects.map(definition => structuredClone(definition))],
    stateMachines: [...overlay.base.stateMachines.map(definition => structuredClone(definition)), ...overlay.delta.stateMachines.map(definition => structuredClone(definition))],
    aggregates: [...overlay.base.aggregates.map(definition => structuredClone(definition)), ...overlay.delta.aggregates.map(definition => structuredClone(definition))],
  };
}
