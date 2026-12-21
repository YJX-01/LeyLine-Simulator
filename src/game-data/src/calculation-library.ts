import resonanceData from '../data/calculation/resonances.json' with { type: 'json' };
import stellarSwirl from '../data/tables/stellar-swirl.json' with { type: 'json' };
import { grantBuffs } from '@leyline/schema/buffs';
import type { CalculationBundle, DefinitionRef, EffectDefinition, SourceRecord } from '@leyline/schema';

export const stellarSwirlCoefficients = Object.freeze(stellarSwirl);

const collections = ['sources', 'tables', 'formulas', 'attributes', 'effects', 'stateMachines', 'aggregates'] as const;
type CollectionField = typeof collections[number];

type BundleLike = {
  __leylineNormalized?: boolean;
  damageFamilies?: readonly string[];
  sources?: readonly SourceRecord[];
  tables?: readonly CalculationBundle['tables'][number][];
  formulas?: readonly CalculationBundle['formulas'][number][];
  attributes?: readonly CalculationBundle['attributes'][number][];
  effects?: readonly EffectDefinition[];
  stateMachines?: readonly CalculationBundle['stateMachines'][number][];
  aggregates?: readonly CalculationBundle['aggregates'][number][];
};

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

const key = (reference: { namespace?: string; id: string }): string => `${reference.namespace ?? 'builtin'}\0${reference.id}`;
const reactionLevelIdentity: DefinitionRef = { namespace: 'builtin', id: 'reaction-level' };
const reactionLevelKey = key(reactionLevelIdentity);
const refKeys = new Set(['identity', 'key', 'formula', 'table', 'calculation', 'amplifying', 'additive', 'mastery', 'attribute', 'itemFormula', 'buff']);
const baseCache = new WeakMap<object, WeakMap<object, BaseLibraryEntry>>();

function isBareRef(value: unknown): value is { id: string } {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value)
    && typeof (value as Record<string, unknown>).id === 'string' && !('namespace' in value) && Object.keys(value).length === 1);
}

function normalizeUnpreparedRefs<T>(value: T): T {
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(normalizeUnpreparedRefs) as T;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (refKeys.has(k) && isBareRef(v)) out[k] = { namespace: 'builtin', id: v.id };
    else if (k === 'attributes' && Array.isArray(v)) out[k] = v.map(item => isBareRef(item) ? { namespace: 'builtin', id: item.id } : normalizeUnpreparedRefs(item));
    else out[k] = normalizeUnpreparedRefs(v);
  }
  return out as T;
}

const normalizedBundles = new WeakSet<object>();

function isAlreadyNormalized(input: BundleLike): input is CalculationBundle {
  if (input.__leylineNormalized || normalizedBundles.has(input)) return true;
  if (!Array.isArray(input.sources) || !Array.isArray(input.tables) || !Array.isArray(input.formulas)
    || !Array.isArray(input.attributes) || !Array.isArray(input.effects)
    || !Array.isArray(input.stateMachines) || !Array.isArray(input.aggregates)) {
    return false;
  }
  for (const field of ['tables', 'formulas', 'attributes', 'effects', 'stateMachines', 'aggregates'] as const) {
    for (const item of input[field] ?? []) {
      const entry = item as { identity?: { namespace?: unknown }; sources?: unknown; requirements?: unknown };
      if (typeof entry.identity?.namespace !== 'string' || !Array.isArray(entry.sources)) return false;
      if (field === 'stateMachines' && !Array.isArray(entry.requirements)) return false;
    }
  }
  normalizedBundles.add(input);
  return true;
}

function ensureNormalizedBundle(input: BundleLike): CalculationBundle {
  if (isAlreadyNormalized(input)) return input;
  const normalized = normalizeUnpreparedRefs(input);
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

function deepFreeze<T>(value: T): T {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
  return value;
}

function collectOwnedField<K extends CollectionField>(
  field: K,
  bundles: readonly BundleLike[],
  seen: Set<string>,
  baseOwned?: Set<string>,
): CalculationBundle[K] {
  const result: unknown[] = [];
  for (const entry of bundles) {
    for (const definition of entry[field] ?? []) {
      const identity = field === 'sources'
        ? (definition as SourceRecord).id
        : key((definition as { identity: DefinitionRef }).identity);
      if (field === 'tables' && identity === reactionLevelKey) {
        throw new Error('reaction-level must derive from reactions.rules.levelMultipliers');
      }
      if (baseOwned?.has(identity) || seen.has(identity)) {
        throw new Error(`Duplicate authored ${field} ownership: ${identity}`);
      }
      seen.add(identity);
      result.push(definition);
    }
  }
  return result as CalculationBundle[K];
}

function getBasePublicLibrary(commonInput: unknown, reactionsInput: unknown): BaseLibraryEntry {
  const commonObj = commonInput as object;
  const reactionsObj = reactionsInput as object;
  let byReactions = baseCache.get(commonObj);
  const hit = byReactions?.get(reactionsObj);
  if (hit) return hit;
  if (!byReactions) {
    byReactions = new WeakMap();
    baseCache.set(commonObj, byReactions);
  }

  const common = ensureNormalizedBundle(commonInput as BundleLike);
  const reactions = reactionsInput as ReactionsLibraryLike;
  const reactionsCalc = ensureNormalizedBundle(reactions.calculation);
  const publicSource: SourceRecord = { id: 'public.resonances', kind: 'definition' };
  const effects: EffectDefinition[] = [];
  for (const entry of resonanceData.resonances) grantBuffs(entry, effects, [publicSource.id], resonanceData.facts);
  grantBuffs(resonanceData.gleam, effects, [publicSource.id], resonanceData.facts);
  const bundles: BundleLike[] = [
    { ...common, effects: [...common.effects, ...effects], sources: [...common.sources, publicSource] },
    reactionsCalc,
  ];
  const ownership: Record<CollectionField, Set<string>> = {
    sources: new Set(), tables: new Set(), formulas: new Set(),
    attributes: new Set(), effects: new Set(), stateMachines: new Set(), aggregates: new Set(),
  };
  const bundle: CalculationBundle = {
    damageFamilies: [...new Set(bundles.flatMap(entry => entry.damageFamilies ?? []))],
    sources: collectOwnedField('sources', bundles, ownership.sources),
    tables: collectOwnedField('tables', bundles, ownership.tables),
    formulas: collectOwnedField('formulas', bundles, ownership.formulas),
    attributes: collectOwnedField('attributes', bundles, ownership.attributes),
    effects: collectOwnedField('effects', bundles, ownership.effects),
    stateMachines: collectOwnedField('stateMachines', bundles, ownership.stateMachines),
    aggregates: collectOwnedField('aggregates', bundles, ownership.aggregates),
  };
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
  const entityBundles = (entities as readonly EntityWithBundleLike[]).flatMap(entity => entity.calculation ? [ensureNormalizedBundle(entity.calculation.bundle)] : []);
  const delta: CalculationBundle = {
    damageFamilies: [...new Set([...(base.bundle.damageFamilies ?? []), ...entityBundles.flatMap(entry => entry.damageFamilies ?? [])])],
    sources: collectOwnedField('sources', entityBundles, new Set(), base.ownership.sources),
    tables: collectOwnedField('tables', entityBundles, new Set(), base.ownership.tables),
    formulas: collectOwnedField('formulas', entityBundles, new Set(), base.ownership.formulas),
    attributes: collectOwnedField('attributes', entityBundles, new Set(), base.ownership.attributes),
    effects: collectOwnedField('effects', entityBundles, new Set(), base.ownership.effects),
    stateMachines: collectOwnedField('stateMachines', entityBundles, new Set(), base.ownership.stateMachines),
    aggregates: collectOwnedField('aggregates', entityBundles, new Set(), base.ownership.aggregates),
  };
  return { kind: 'calculation-library-overlay', base: base.bundle, delta };
}

/** Assemble the explicit authored owners. Duplicate ownership is an error even for equal bytes. */
export function assembleCalculationLibrary(common: unknown, reactions: unknown, entities: readonly unknown[]): CalculationBundle {
  const overlay = createCalculationLibraryOverlay(common, reactions, entities);
  return {
    damageFamilies: overlay.delta.damageFamilies,
    sources: [...overlay.base.sources, ...overlay.delta.sources],
    tables: [...overlay.base.tables, ...overlay.delta.tables],
    formulas: [...overlay.base.formulas, ...overlay.delta.formulas],
    attributes: [...overlay.base.attributes, ...overlay.delta.attributes],
    effects: [...overlay.base.effects, ...overlay.delta.effects],
    stateMachines: [...overlay.base.stateMachines, ...overlay.delta.stateMachines],
    aggregates: [...overlay.base.aggregates, ...overlay.delta.aggregates],
  };
}
