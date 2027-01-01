import { combatFactDeclaration, grantBuffs } from '@leyline/schema/buffs';
import { authoredHit, ordinaryHitInvocation } from '@leyline/schema/hit-bindings';
import {
  artifactSubstatLimits,
  buildSetCounts,
  calculationBundleSchema,
  calculationClosureRequestSchema,
  calculationFactSchema,
  calculationJsonPointer,
  calculationLibraryValueLimit,
  canonicalJson,
  combatActorSchema,
  combatContextSchema,
  createTalentRankReader,
  definitionKey,
  findBuildHit,
  hitEventFactIssues,
  inspectCalculationStructure,
  inventoryAllocationsSchema,
  markValidatedCombatActor,
  sceneSelectionsSchema,
  statKeys,
  structuredBuildActorsSchema,
  structuredCharacterDefinitionSchema,
  structuredHitRequestSchema,
  weaponRefinementLimit,
  type BoundFormula,
  type CalculationAssumption,
  type CalculationBinding,
  type CalculationBundle,
  type CalculationDiagnostic,
  type CalculationFact,
  type CalculationFeasibility,
  type CombatActor,
  type CombatContext,
  type CombatFrame,
  type DamageOccurrence,
  type DefinitionRef,
  type Element,
  type EvaluatedValue,
  type InventoryAllocation,
  type PanelStaticBreakdown,
  type SceneSelection,
  type StatKey,
  type StructuredBuild,
  type StructuredCharacterDefinition,
  type StructuredDamageEvaluation,
  type StructuredHitRequest,
  type StructuredWeaponDefinition,
  type Value,
  type ValueType,
} from '@leyline/schema';
import {
  calculationBudgets,
  compileCalculation,
  compileCalculationOverlay,
  compiledData,
  validateBoundFormula,
  type BindingReporter,
  type CompiledCalculation,
  type CompiledData,
} from '../core/compile';
import { emptyExcluded } from './bound-evaluator';
import {
  checkInventoryFeasibility,
  evaluateDamageQuery,
  evaluateDamageQueryPrepared,
  evaluatePreparedBindings,
  resolveCombatHitElement,
  validateContextDefinitions,
  type BoundAttributeReader,
  type PreparedCombatContext,
} from './context';
import {
  readScopedFact,
  subjectKey,
  type FactLookupStore,
  type RuntimeReadFrame,
} from './effect-resolution';
import {
  grantedBuildEffects,
  grantedGleamEffects,
  grantedPolarFieldEffects,
  grantedResonances,
  isHexerei,
  suppliesMoonsign,
  type Grant,
} from './effects';

// ---------------------------------------------------------------------------
// Character snapshot compilation & binding validation
// ---------------------------------------------------------------------------

type CompiledStructuredCharacter = { ok: true; character: StructuredCharacterDefinition; program: CompiledCalculation; diagnostics: CalculationDiagnostic[] }
  | { ok: false; diagnostics: CalculationDiagnostic[] };

/** Validate the complete owned character snapshot without any catalog or registry lookup. */
export function compileStructuredCharacter(input: unknown): CompiledStructuredCharacter {
  const diagnostics = inspectCalculationStructure(input);
  if (diagnostics.length) return { ok: false, diagnostics };
  const parsed = structuredCharacterDefinitionSchema.safeParse(input);
  if (!parsed.success) return { ok: false, diagnostics: parsed.error.issues.map(issue => ({ code: 'invalid-range', severity: 'error',
    jsonPointer: calculationJsonPointer(issue.path), message: issue.message, affectedOutputIds: [] })) };
  const character = parsed.data, compiled = compileCalculation(character.calculation.bundle);
  if (!compiled.ok) return compiled;
  const data = compiledData(compiled.program)!;
  const report = (code: CalculationDiagnostic['code'], pointer: string, message: string) => diagnostics.push({ code, severity: 'error', jsonPointer: pointer, message, affectedOutputIds: [] });
  validateCharacterBindings(data, character, report);
  return diagnostics.length ? { ok: false, diagnostics } : { ok: true, character, program: compiled.program, diagnostics };
}

function validateCharacterBindings(data: CompiledData, character: StructuredCharacterDefinition, report: BindingReporter): void {
  type Actors = Record<'owner' | 'recipient' | 'contributor', boolean>;
  const self: Actors = { owner: true, recipient: true, contributor: false };
  const visitedAttributes = new Set<string>();
  const attributeBindings = (reference: DefinitionRef, actors: Actors, pointer: string, depth = 0): void => {
    if (depth > calculationBudgets.depth) {
      report('budget', pointer, '角色参数依赖深度超过预算。');
      return;
    }
    const key = JSON.stringify([definitionKey(reference), actors]);
    if (visitedAttributes.has(key)) return;
    visitedAttributes.add(key);
    const attribute = data.attributes.get(definitionKey(reference));
    if (!attribute || attribute.base.kind === 'input') return;
    const index = character.calculation.bundle.attributes.findIndex(item => definitionKey(item.identity) === definitionKey(reference));
    bindingParameters(attribute.base, index < 0 ? pointer : `/calculation/bundle/attributes/${index}/base`, actors, depth + 1);
  };
  const bindingParameters = (binding: CalculationBinding, pointer: string, actors: Actors, depth = 0): void => {
    if (depth > calculationBudgets.depth) {
      report('budget', pointer, '角色参数绑定深度超过预算。');
      return;
    }
    if (binding.kind === 'talent-parameter' && binding.actor.role !== 'fact-actor' && actors[binding.actor.role]) {
      const parameter = character.talents.find(talent => talent.id === binding.skillId)?.parameters.find(parameter => parameter.id === binding.parameterId);
      if (!parameter) report('missing-dependency', pointer + '/parameterId', '角色规则引用了不存在的技能参数：' + binding.skillId + '.' + binding.parameterId);
      else {
        const unit = parameter.unit === 'ratio' ? 'scalar' : parameter.unit === 'seconds' ? 'milliseconds' : parameter.unit;
        if (unit !== 'unknown' && (binding.type.kind !== 'quantity' || binding.type.unit !== unit)) report('unit-mismatch', pointer + '/type', '角色参数绑定与原参数单位不一致。');
      }
    }
    if (binding.kind === 'formula') for (const [key, input] of Object.entries(binding.inputs)) bindingParameters(input, pointer + '/inputs' + calculationJsonPointer([key]), actors, depth + 1);
    if (binding.kind === 'attribute' || binding.kind === 'enemy' || binding.kind === 'team-attribute') {
      const definition = data.attributes.get(definitionKey(binding.key));
      const actorIsSelf = binding.kind === 'attribute' && binding.actor.role !== 'fact-actor' && actors[binding.actor.role];
      const baseActors = definition?.scope === 'target' || definition?.scope === 'team' ? actors : { ...actors, owner: actorIsSelf, recipient: actorIsSelf };
      attributeBindings(binding.key, baseActors, pointer + '/key', depth + 1);
    }
  };
  for (const [key, reference] of Object.entries(character.attributes.outputs)) {
    const definition = data.attributes.get(definitionKey(reference)), unit = ['hp', 'attack', 'defense', 'elementalMastery'].includes(key) ? key : 'scalar';
    if (!definition) report('missing-dependency', '/attributes/outputs', '角色面板缺少属性的精确版本。');
    else if (definition.scope !== 'actor' || definition.type.kind !== 'quantity' || definition.type.unit !== unit) report('unit-mismatch', '/attributes/outputs', '角色面板输出的类型、单位或作用域不匹配。');
    attributeBindings(reference, self, '/attributes/outputs' + calculationJsonPointer([key]));
  }
  const ruleIds = [
    ...character.calculation.ruleIds,
    ...character.talents.flatMap(talent => talent.ruleIds),
    ...character.passives.flatMap(passive => passive.ruleIds),
    ...character.constellations.flatMap(constellation => constellation.ruleIds),
  ];
  for (const reference of ruleIds) {
    const effect = data.effects.get(definitionKey(reference));
    if (!effect) continue;
    const index = character.calculation.bundle.effects.findIndex(item => definitionKey(item.identity) === definitionKey(reference));
    const pointer = `/calculation/bundle/effects/${index}`, actors = { owner: true, recipient: effect.recipient.role === 'owner', contributor: false };
    if (effect.predicate) bindingParameters(effect.predicate, pointer + '/predicate', actors);
    bindingParameters(effect.value, pointer + '/value', actors);
  }
  const validateInvocation = (invocation: BoundFormula, pointer: string): void => {
    validateBoundFormula(data, invocation, (code, location, message) => report(code, pointer + location.slice('/invocation'.length), message));
    for (const [key, binding] of Object.entries(invocation.bindings)) bindingParameters(binding, pointer + '/bindings' + calculationJsonPointer([key]), self);
    if (invocation.predicate) bindingParameters(invocation.predicate, pointer + '/predicate', self);
  };
  for (const [index, machine] of character.calculation.bundle.stateMachines.entries()) {
    const pointer = `/calculation/bundle/stateMachines/${index}`;
    for (const [stateIndex, state] of machine.states.entries()) if (state.duration?.kind === 'formula') validateInvocation(state.duration.invocation, `${pointer}/states/${stateIndex}/duration`);
    for (const [transitionIndex, transition] of machine.transitions.entries()) {
      if (transition.predicate) validateInvocation(transition.predicate, `${pointer}/transitions/${transitionIndex}/predicate`);
      for (const [updateIndex, update] of transition.updates.entries()) if (update.value?.kind === 'formula') validateInvocation(update.value.invocation, `${pointer}/transitions/${transitionIndex}/updates/${updateIndex}/value`);
    }
  }
  for (const [talentIndex, talent] of character.talents.entries()) for (const [hitIndex, hit] of talent.hits.entries()) {
    const pointer = `/talents/${talentIndex}/hits/${hitIndex}`;
    validateInvocation(hit.base, pointer + '/base');
    for (const [family, invocation] of Object.entries(hit.damage)) {
      const outputPointer = `${pointer}/damage/${family}`;
      validateInvocation(invocation, outputPointer + '/invocation');
      if (!data.damageFamilies.includes(family)) report('missing-dependency', outputPointer + '/family', '命中输出引用了未声明的伤害族。');
      const formula = data.formulas.get(definitionKey(invocation.formula));
      const type = formula?.definition.outputs[invocation.output]?.type;
      if (type && (type.kind !== 'quantity' || type.unit !== 'damage')) report('unit-mismatch', outputPointer + '/invocation/output', '伤害输出必须是damage数量。');
    }
  }
}

// ---------------------------------------------------------------------------
// Dependency closure collection
// ---------------------------------------------------------------------------

type CalculationClosureResult = { ok: true; bundle: CalculationBundle; diagnostics: CalculationDiagnostic[] } | { ok: false; diagnostics: CalculationDiagnostic[] };

function isCalculationOverlay(value: unknown): value is { kind: 'calculation-library-overlay'; base: unknown; delta: unknown } {
  return Boolean(value && typeof value === 'object' && (value as { kind?: unknown }).kind === 'calculation-library-overlay');
}

/** Iterative exact-reference collection; supplied registry only, with no filesystem or network resolver. */
export function collectCalculationRoots(library: unknown, input: unknown): CalculationClosureResult {
  const diagnostics = inspectCalculationStructure(input);
  if (diagnostics.length) return { ok: false, diagnostics };
  const request = calculationClosureRequestSchema.safeParse(input);
  if (!request.success) {
    return {
      ok: false,
      diagnostics: request.error.issues.map(issue => ({
        code: 'invalid-range',
        severity: 'error',
        jsonPointer: calculationJsonPointer(issue.path),
        message: issue.message,
        affectedOutputIds: [],
      })),
    };
  }
  let data = compiledData(library as CompiledCalculation);
  if (!data) {
    const compiled = isCalculationOverlay(library)
      ? compileCalculationOverlay(library.base, library.delta)
      : compileCalculation(library);
    if (!compiled.ok) return compiled;
    data = compiledData(compiled.program)!;
  }
  const pending = [...request.data.roots], selected = new Set<string>(), sources = new Set(request.data.sourceIds), families = new Set(request.data.families);
  const report = (pointer: string, message: string) => diagnostics.push({ code: 'missing-dependency', severity: 'error', jsonPointer: pointer, message, affectedOutputIds: [] });
  for (const family of families) if (!data.damageFamilies.includes(family)) report('/families', '缺少明确伤害族：' + family);
  const bindings = (root: CalculationBinding) => {
    const queue = [root];
    for (let index = 0; index < queue.length; index++) {
      const binding = queue[index];
      if (binding.kind === 'attribute' || binding.kind === 'enemy' || binding.kind === 'team-attribute') pending.push(binding.key);
      if (binding.kind === 'formula') {
        pending.push(binding.formula);
        queue.push(...Object.values(binding.inputs));
      }
    }
  };
  for (let index = 0; index < pending.length; index++) {
    const reference = pending[index], key = definitionKey(reference);
    if (selected.has(key)) continue;
    selected.add(key);
    const formula = data.formulas.get(key), table = data.tables.get(key), attribute = data.attributes.get(key),
      effect = data.effects.get(key), aggregate = data.aggregates.get(key), stateMachine = data.stateMachines.get(key);
    const definition = formula?.configuration ?? table ?? attribute ?? effect ?? aggregate ?? stateMachine;
    if (!definition) {
      report('/roots/' + index, '缺少依赖的精确版本：' + key);
      continue;
    }
    definition.sources.forEach(source => sources.add(source));
    if (formula) for (const node of formula.definition.nodes) {
      if (node.op === 'call') pending.push(node.formula);
      if (node.op === 'lookup') pending.push(node.table);
    }
    if (attribute && attribute.base.kind !== 'input') bindings(attribute.base);
    if (effect) {
      if (effect.target.kind === 'attribute') pending.push(effect.target.attribute); else pending.push(effect.target.formula);
      if (effect.predicate) bindings(effect.predicate);
      bindings(effect.value);
      (effect.appliesTo.families ?? []).forEach(family => families.add(family));
    }
    if (aggregate) pending.push(aggregate.itemFormula);
    if (stateMachine) {
      const invocations = [
        ...stateMachine.states.flatMap(state => state.duration?.kind === 'formula' ? [state.duration.invocation] : []),
        ...stateMachine.transitions.flatMap(transition => [
          ...transition.predicate ? [transition.predicate] : [],
          ...transition.updates.flatMap(update => update.value?.kind === 'formula' ? [update.value.invocation] : []),
        ]),
      ];
      for (const invocation of invocations) {
        pending.push(invocation.formula, ...invocation.captures.flatMap(slot => slot.attributes));
        Object.values(invocation.bindings).forEach(bindings);
        if (invocation.predicate) bindings(invocation.predicate);
      }
    }
  }
  if (diagnostics.length) return { ok: false, diagnostics };
  const selectedFormulas = [];
  for (const [key, formula] of data.formulas.entries()) if (selected.has(key)) selectedFormulas.push(formula);
  const formulas = selectedFormulas.map(formula => formula.configuration);
  const filter = <T>(map: ReadonlyMap<string, T>): T[] => {
    const out: T[] = [];
    for (const [key, definition] of map.entries()) if (selected.has(key)) out.push(definition);
    return out;
  };
  const attributes = filter(data.attributes), effects = filter(data.effects), aggregates = filter(data.aggregates);
  const stateMachines = filter(data.stateMachines);
  return { ok: true, diagnostics, bundle: structuredClone({
    sources: data.sources.filter(source => sources.has(source.id)), formulas, tables: filter(data.tables), attributes, effects, aggregates, stateMachines, damageFamilies: [...families] }) };
}

// ---------------------------------------------------------------------------
// Structured team preparation & hit evaluation
// ---------------------------------------------------------------------------

declare const teamBrand: unique symbol;
export interface PreparedStructuredTeam { readonly [teamBrand]: true; readonly program: CompiledCalculation; readonly actorCount: number; readonly talentRank: ReturnType<typeof createTalentRankReader> }
interface TeamData { builds: Map<string, StructuredBuild>; actors: CombatActor[]; inventory: InventoryAllocation[]; scenes: SceneSelection[]; sceneGrants: Map<string, Grant[]> }
const teams = new WeakMap<PreparedStructuredTeam, TeamData>();
const preparedTeamCache = new Map<string, PreparedStructuredTeam>();
const preparedTeamCacheLimit = 16;

interface PreparedTeamRefEntry {
  actors: {
    id: string;
    element: unknown;
    build: unknown;
    character: unknown;
    weapon: unknown;
    sets: unknown;
    artifacts: unknown;
    scalarSig: string;
  }[];
  deps: unknown[];
  scenesSig: string;
  team: PreparedStructuredTeam;
}
const preparedTeamRefRing: PreparedTeamRefEntry[] = [];
const preparedTeamRefRingLimit = 8;

function captureActorRefSnapshot(input: unknown): PreparedTeamRefEntry['actors'] | null {
  if (!Array.isArray(input)) return null;
  const out: PreparedTeamRefEntry['actors'] = [];
  for (const row of input) {
    if (!row || typeof row !== 'object') return null;
    const { id, element, build } = row as { id?: unknown; element?: unknown; build?: Record<string, unknown> };
    if (typeof id !== 'string') return null;
    if (build === undefined) {
      out.push({ id, element, build: undefined, character: undefined, weapon: undefined, sets: undefined, artifacts: undefined, scalarSig: '' });
      continue;
    }
    if (!build || typeof build !== 'object') return null;
    const talents = build.talents as { normal?: unknown; skill?: unknown; burst?: unknown } | undefined;
    const artifacts = Array.isArray(build.artifacts) ? build.artifacts as { slot?: unknown; setId?: unknown; level?: unknown; mainStat?: unknown; inventory?: { accountId?: unknown; itemId?: unknown } | null }[] : null;
    const artifactSig = artifacts
      ? artifacts.map(a => `${a?.slot ?? ''}:${a?.setId ?? ''}:${a?.level ?? ''}:${a?.mainStat ?? ''}:${a?.inventory ? `${a.inventory.accountId}:${a.inventory.itemId}` : ''}`).join(',')
      : '-1';
    const scalarSig = `${build.level}|${build.ascension}|${build.constellation}|${build.refinement}|${build.weaponLevel}|${build.weaponAscension}|${talents?.normal}|${talents?.skill}|${talents?.burst}|${artifactSig}`;
    out.push({
      id,
      element,
      build,
      character: build.character,
      weapon: build.weapon,
      sets: build.sets,
      artifacts: build.artifacts,
      scalarSig,
    });
  }
  return out;
}

function matchesActorRefSnapshot(a: PreparedTeamRefEntry['actors'], b: PreparedTeamRefEntry['actors']): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i], y = b[i];
    if (x.id !== y.id || x.element !== y.element || x.build !== y.build
      || x.character !== y.character || x.weapon !== y.weapon
      || x.sets !== y.sets || x.artifacts !== y.artifacts || x.scalarSig !== y.scalarSig) {
      return false;
    }
  }
  return true;
}

function isCacheableJson(value: unknown): boolean {
  if (value === null) return true;
  if (typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value !== 'object') return false;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) if (!isCacheableJson(value[i])) return false;
    return true;
  }
  for (const key of Object.keys(value)) {
    const prop = (value as Record<string, unknown>)[key];
    if (prop !== undefined && !isCacheableJson(prop)) return false;
  }
  return true;
}

type PreparedTeamResult = { ok: true; team: PreparedStructuredTeam; diagnostics: CalculationDiagnostic[] } | { ok: false; diagnostics: CalculationDiagnostic[] };
const reference = (entity: { namespace: string; id: string }): DefinitionRef => ({ namespace: entity.namespace, id: entity.id });
const quantity = (unit: Extract<Value, { kind: 'quantity' }>['unit'], value: number): Value => ({ kind: 'quantity', unit, value });
const derived = (value: Value, sourceRefs: string[]): CalculationFact => ({ value, provenance: 'derived', sourceRefs });
const maxLevels = [20, 40, 50, 60, 70, 80, 90], minLevels = [1, 20, 40, 50, 60, 70, 80], maxTalents = [1, 1, 2, 4, 6, 8, 10];
const allowedMain: Record<StructuredBuild['artifacts'][number]['slot'], readonly string[]> = {
  flower: ['hp'], plume: ['attack'], sands: ['hpPercent', 'attackPercent', 'defensePercent', 'energyRecharge', 'elementalMastery'],
  goblet: ['hpPercent', 'attackPercent', 'defensePercent', 'elementalMastery', 'physicalBonus', 'anemoBonus', 'geoBonus', 'electroBonus', 'hydroBonus', 'pyroBonus', 'cryoBonus', 'dendroBonus'],
  circlet: ['hpPercent', 'attackPercent', 'defensePercent', 'elementalMastery', 'critRate', 'critDamage', 'healingBonus'],
};

/** Compute a character's base, promotion, and innate stats at a given level and ascension. */
export function computeCharacterBaseStats(
  character: Pick<StructuredCharacterDefinition, 'attributes' | 'progression'>,
  level: number,
  ascension: number,
): {
  hp: { base: number; promotion: number; total: number };
  attack: { base: number; promotion: number; total: number };
  defense: { base: number; promotion: number; total: number };
  critRate: number;
  critDamage: number;
  energyRecharge: number;
  elementalMastery: number;
  specialized: { stat: StatKey; value: number } | null;
} {
  const promotion = character.progression.promotion[ascension];
  const hpBase = character.attributes.base.hp * (character.progression.curves.hp[level] ?? NaN);
  const hpPromotion = promotion?.hp ?? NaN;
  const attackBase = character.attributes.base.attack * (character.progression.curves.attack[level] ?? NaN);
  const attackPromotion = promotion?.attack ?? NaN;
  const defenseBase = character.attributes.base.defense * (character.progression.curves.defense[level] ?? NaN);
  const defensePromotion = promotion?.defense ?? NaN;
  const specializedValue = promotion?.specialized ?? 0;
  return {
    hp: { base: hpBase, promotion: hpPromotion, total: hpBase + hpPromotion },
    attack: { base: attackBase, promotion: attackPromotion, total: attackBase + attackPromotion },
    defense: { base: defenseBase, promotion: defensePromotion, total: defenseBase + defensePromotion },
    critRate: character.attributes.base.critRate,
    critDamage: character.attributes.base.critDamage,
    energyRecharge: 1,
    elementalMastery: character.attributes.base.elementalMastery ?? 0,
    specialized: specializedValue ? { stat: character.attributes.specialized, value: specializedValue } : null,
  };
}

/** Compute a weapon's base attack, promotion attack, and secondary stat at a given level and ascension. */
export function computeWeaponBaseStats(
  weapon: Pick<StructuredWeaponDefinition, 'baseAttack' | 'baseStat' | 'stat' | 'attackCurve' | 'statCurve' | 'promotion'>,
  level: number,
  ascension: number,
): {
  attack: { base: number; promotion: number; total: number };
  substat: { stat: StatKey; value: number } | null;
} {
  const base = weapon.baseAttack * (weapon.attackCurve[level] ?? NaN);
  const promotion = weapon.promotion[ascension] ?? NaN;
  const substatValue = weapon.baseStat * (weapon.statCurve[level] ?? NaN);
  return {
    attack: { base, promotion, total: base + promotion },
    substat: Number.isFinite(substatValue) && substatValue !== 0 ? { stat: weapon.stat, value: substatValue } : null,
  };
}

/** Compute static build stat breakdown using the exact same progression and artifact formulas as prepareStructuredBuilds. */
export function computeBuildStaticBreakdown(build: StructuredBuild): PanelStaticBreakdown {
  const { character, weapon } = build;
  const charStats = computeCharacterBaseStats(character, build.level, build.ascension);
  const weaponStats = weapon ? computeWeaponBaseStats(weapon, build.weaponLevel, build.weaponAscension) : null;
  const white = {
    hp: {
      characterBase: charStats.hp.base,
      promotion: charStats.hp.promotion,
    },
    attack: {
      characterBase: charStats.attack.base,
      promotion: charStats.attack.promotion,
      weaponBase: weaponStats ? weaponStats.attack.base : 0,
      weaponPromotion: weaponStats ? weaponStats.attack.promotion : 0,
    },
    defense: {
      characterBase: charStats.defense.base,
      promotion: charStats.defense.promotion,
    },
  };
  const characterBase = {
    critRate: charStats.critRate,
    critDamage: charStats.critDamage,
    energyRecharge: charStats.energyRecharge,
    elementalMastery: charStats.elementalMastery,
  };
  const specialized = charStats.specialized;
  const weaponSubstat = weapon && weaponStats?.substat
    ? { name: weapon.name, stat: weaponStats.substat.stat, value: weaponStats.substat.value }
    : null;
  const artifacts: PanelStaticBreakdown['artifacts'] = [];
  for (const artifact of build.artifacts) {
    const main = build.artifactMain[artifact.rarity]?.[artifact.mainStat]?.[artifact.level] ?? NaN;
    artifacts.push({ slot: artifact.slot, kind: 'main', stat: artifact.mainStat, value: main });
    for (const sub of artifact.substats) {
      artifacts.push({ slot: artifact.slot, kind: 'sub', stat: sub.stat, value: sub.value });
    }
  }
  return { white, characterBase, specialized, weaponSubstat, artifacts };
}

/** Current build snapshots only. Growth and equipment inputs never execute static or combat modifiers. */
export function prepareStructuredBuilds(input: unknown, dependenciesInput?: unknown, scenesInput: unknown = []): PreparedTeamResult {
  const normalizedDeps = Array.isArray(dependenciesInput) ? dependenciesInput : dependenciesInput === undefined ? [] : [dependenciesInput];
  const refActors = captureActorRefSnapshot(input);
  const scenesSig = Array.isArray(scenesInput) && scenesInput.length === 0
    ? '[]'
    : (isCacheableJson(scenesInput) ? JSON.stringify(scenesInput) : null);
  if (refActors && scenesSig !== null) {
    for (let i = preparedTeamRefRing.length - 1; i >= 0; i--) {
      const entry = preparedTeamRefRing[i];
      if (entry.scenesSig === scenesSig
        && entry.deps.length === normalizedDeps.length
        && entry.deps.every((dep, idx) => dep === normalizedDeps[idx])
        && matchesActorRefSnapshot(entry.actors, refActors)) {
        return { ok: true, team: entry.team, diagnostics: [] };
      }
    }
  }
  const diagnostics: CalculationDiagnostic[] = [...inspectCalculationStructure(input), ...dependenciesInput === undefined ? [] : inspectCalculationStructure(dependenciesInput, calculationLibraryValueLimit)];
  const report = (code: CalculationDiagnostic['code'], pointer: string, message: string) => diagnostics.push({ code, severity: 'error', jsonPointer: pointer, message, affectedOutputIds: [] });
  if (diagnostics.length) return { ok: false, diagnostics };
  const cacheKey = isCacheableJson(input) && isCacheableJson(normalizedDeps) && isCacheableJson(scenesInput)
    ? JSON.stringify([input, normalizedDeps, scenesInput])
    : null;
  if (cacheKey !== null) {
    const cached = preparedTeamCache.get(cacheKey);
    if (cached) {
      preparedTeamCache.delete(cacheKey);
      preparedTeamCache.set(cacheKey, cached);
      if (refActors && scenesSig !== null) {
        preparedTeamRefRing.push({ actors: refActors, deps: [...normalizedDeps], scenesSig, team: cached });
        if (preparedTeamRefRing.length > preparedTeamRefRingLimit) preparedTeamRefRing.shift();
      }
      return { ok: true, team: cached, diagnostics: [] };
    }
  }
  const parsed = structuredBuildActorsSchema.safeParse(input);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) report('invalid-range', calculationJsonPointer(issue.path), issue.message);
    return { ok: false, diagnostics };
  }
  const merged: CalculationBundle = { sources: [], formulas: [], tables: [], attributes: [], effects: [], aggregates: [], stateMachines: [], damageFamilies: [] };
  const families = new Set<string>(), identities = new Map<string, string>();
  const selected = sceneSelectionsSchema.safeParse(scenesInput);
  if (!selected.success) return { ok: false, diagnostics: selected.error.issues.map(issue => ({ code: 'invalid-range', severity: 'error',
    jsonPointer: '/sceneEffects' + calculationJsonPointer(issue.path), affectedOutputIds: [], message: issue.message })) };
  const data: TeamData = { builds: new Map(), actors: [], inventory: [], scenes: selected.data, sceneGrants:new Map() };
  const appendBundle = (bundle: CalculationBundle) => {
    (bundle.damageFamilies ?? []).forEach(family => families.add(family));
    for (const key of ['sources', 'formulas', 'tables', 'attributes', 'effects', 'aggregates', 'stateMachines'] as const) (merged[key] as unknown[]).push(...bundle[key]);
  };
  for (const input of Array.isArray(dependenciesInput) ? dependenciesInput : dependenciesInput === undefined ? [] : [dependenciesInput]) {
    const dependencies = calculationBundleSchema.safeParse(input);
    if (!dependencies.success) {
      for (const issue of dependencies.error.issues) report('invalid-range', '/dependencies' + calculationJsonPointer(issue.path), issue.message);
      return { ok: false, diagnostics };
    }
    appendBundle(dependencies.data);
  }
  const append = (entity: StructuredBuild['character'] | NonNullable<StructuredBuild['weapon']> | StructuredBuild['sets'][number]) => {
    const key = definitionKey(reference(entity)), content = canonicalJson(entity);
    if (identities.has(key)) {
      if (identities.get(key) !== content) report('conflicting-definition', '/build', '相同实体身份的快照内容冲突。');
      return;
    }
    identities.set(key, content);
    appendBundle(entity.calculation.bundle);
  };
  const talentRank = createTalentRankReader(parsed.data);
  for (const [index, entry] of parsed.data.entries()) {
    if (!entry.build) {
      data.actors.push({ id: entry.id, inputs: {}, facts: {}, actorFacts: {}, ascension: null, constellation: null, refinement: null,
        ...(entry.element ? { identity: { element: entry.element, sourceRefs: [] } } : {}), setCounts: {}, effects: [], talents: [] });
      continue;
    }
    const { build, id } = entry, character = build.character, weapon = build.weapon, pointer = `/${index}/build`;
    data.builds.set(id, build);
    append(character);
    if (weapon) append(weapon);
    build.sets.forEach(append);
    merged.sources.push(...build.sources);
    const validLevel = (level: number, ascension: number) => level >= minLevels[ascension] && level <= maxLevels[ascension];
    if (!(validLevel(build.level, build.ascension) || build.ascension === 6 && [95, 100].includes(build.level))) report('invalid-range', pointer + '/level', '角色等级与突破阶段不匹配。');
    if (weapon && (!validLevel(build.weaponLevel, build.weaponAscension) || build.weaponAscension >= weapon.promotion.length)) report('invalid-range', pointer + '/weaponLevel', '武器等级与突破阶段不匹配。');
    if (Object.values(build.talents).some(level => level > maxTalents[build.ascension])) report('invalid-range', pointer + '/talents', '基础天赋等级超出突破阶段上限；命座加级由装配器另加一次。');
    if (weapon && (character.identity.weaponType !== weapon.weaponType || build.refinement > weaponRefinementLimit(weapon))) report('invalid-range', pointer + '/weapon', '武器类型或精炼不合法。');
    const inputs: CombatActor['inputs'] = {}, raw = Object.fromEntries(statKeys.map(key => [key, 0])) as Record<typeof statKeys[number], number>;
    const rawSources = new Map<string, Set<string>>();
    const add = (key: typeof statKeys[number], value: number, sources: string[]) => {
      raw[key] += value;
      const refs = rawSources.get(key) ?? new Set();
      sources.forEach(source => refs.add(source));
      rawSources.set(key, refs);
    };
    const promotion = character.progression.promotion[build.ascension];
    const staticBreakdown = computeBuildStaticBreakdown(build);
    for (const stat of ['hp', 'attack', 'defense'] as const) {
      const part = staticBreakdown.white[stat];
      const white = stat === 'attack'
        ? part.characterBase + part.promotion + (part as PanelStaticBreakdown['white']['attack']).weaponBase + (part as PanelStaticBreakdown['white']['attack']).weaponPromotion
        : part.characterBase + part.promotion;
      if (!Number.isFinite(white) || white < 0 || stat === 'hp' && white === 0) report('invalid-range', pointer + '/progression', '成长或突破快照缺失或非法。');
      inputs['white' + stat[0].toUpperCase() + stat.slice(1)] = derived(quantity(stat, white), [...character.sources, ...stat === 'attack' && weapon ? weapon.sources : []]);
    }
    add('critRate', character.attributes.base.critRate, character.sources);
    add('critDamage', character.attributes.base.critDamage, character.sources);
    add('energyRecharge', 1, character.sources);
    if (character.attributes.base.elementalMastery) add('elementalMastery', character.attributes.base.elementalMastery, character.sources);
    add(character.attributes.specialized, promotion.specialized, character.sources);
    if (weapon) add(weapon.stat, weapon.baseStat * weapon.statCurve[build.weaponLevel], weapon.sources);
    const ids = new Set<string>(), slots = new Set<string>(), setCounts = buildSetCounts(build);
    const allocation: InventoryAllocation = { actorId: id, artifacts: [] };
    for (const artifact of build.artifacts) {
      if (ids.has(artifact.id) || slots.has(artifact.slot)) report('invalid-range', pointer + '/artifacts', '同一队员的圣遗物身份或部位重复。');
      ids.add(artifact.id);
      slots.add(artifact.slot);
      if (!allowedMain[artifact.slot].includes(artifact.mainStat)) report('invalid-range', pointer + '/artifacts', '圣遗物主词条与部位不匹配。');
      const main = build.artifactMain[artifact.rarity][artifact.mainStat][artifact.level];
      if (!Number.isFinite(main) || main < 0) report('invalid-range', pointer + '/artifactMain', '主词条成长值非法。');
      add(artifact.mainStat, main, build.artifactMainSourceRefs);
      const stats = new Set<string>();
      const subLimits = artifactSubstatLimits[artifact.rarity];
      for (const sub of artifact.substats) {
        if (stats.has(sub.stat) || sub.stat === artifact.mainStat || subLimits[sub.stat] === undefined || sub.value > subLimits[sub.stat]! + 1e-8) report('invalid-range', pointer + '/artifacts', '圣遗物副词条重复、与主词条冲突或超出范围。');
        stats.add(sub.stat);
        add(sub.stat, sub.value, artifact.sourceRefs);
      }
      const set = build.sets.find(set => set.id === artifact.setId);
      if (set && (!set.rarities.includes(artifact.rarity) || !set.slots.includes(artifact.slot))) report('invalid-range', pointer + '/artifacts', '圣遗物星级或部位不在套装的合法集合中。');
      allocation.artifacts.push({ slot: artifact.slot, inventoryAccountId: artifact.inventory?.accountId ?? null, inventoryItemId: artifact.inventory?.itemId ?? null });
    }
    for (const slot of build.theoreticalSetSlots ?? []) {
      const set = build.sets.find(set => set.id === slot.setId);
      if (slots.has(slot.slot) || !set?.slots.includes(slot.slot)) report('invalid-range', pointer + '/theoreticalSetSlots', '理论套装须占用可用且未穿戴的部位。');
      slots.add(slot.slot);
    }
    if (new Set(build.sets.map(set => set.id)).size !== build.sets.length) report('conflicting-definition', pointer + '/sets', '套装身份重复或存在不明确的同名空间引用。');
    for (const setId of Object.keys(setCounts)) if (setId !== 'none' && !build.sets.some(set => set.id === setId)) report('missing-dependency', pointer + '/sets', '已装备圣遗物缺少对应套装快照。');
    for (const stat of statKeys) {
      const unit = ['hp', 'attack', 'defense', 'elementalMastery'].includes(stat) ? stat as 'hp' | 'attack' | 'defense' | 'elementalMastery' : 'scalar';
      const key = ['hp', 'attack', 'defense'].includes(stat) ? 'flat' + stat[0].toUpperCase() + stat.slice(1) : stat;
      if (!Number.isFinite(raw[stat])) report('invalid-range', pointer, '配装输入不是有限数值。');
      inputs[key] = derived(quantity(unit, raw[stat]), [...rawSources.get(stat) ?? []]);
    }
    inputs.level = derived(quantity('count', build.level), character.sources);
    const burst = character.talents.find(talent => talent.category === 'burst'), capacity = burst?.energyCapacity;
    const energy = !burst || capacity === 0 ? 0 : capacity && burst.parameters.find(p => p.id === capacity.parameter)?.values[0];
    if (energy !== undefined) inputs.energyCapacity = derived(quantity('energy', energy), character.sources);
    for (const key of ['defenseIgnore', 'amplifyingReactionBonus', 'additiveReactionBonus']) inputs[key] = derived(quantity('scalar', 0), []);
    const effects = grantedBuildEffects(build, setCounts).map(grant => grant.effect.identity);
    const talents: CombatActor['talents'] = character.talents.map(talent => {
      const rank = talentRank(build, talent.category);
      return { id: talent.id, category: talent.category, ...rank, sourceRefs: [...new Set([...talent.sources, ...rank.sourceRefs])],
      parameters: talent.parameters.map(parameter => {
        const unit = parameter.unit === 'ratio' || parameter.unit === 'scalar' ? 'scalar' : parameter.unit === 'seconds' ? 'milliseconds' : parameter.unit === 'unknown' ? null : parameter.unit;
        const type: ValueType | null = unit ? { kind: 'quantity', unit } : null;
        return { id: parameter.id, type, values: parameter.values.map(value => {
          if (!unit) return null;
          const number = parameter.unit === 'seconds' ? Number(String(value) + 'e3') : value;
          return unit === 'milliseconds' && (!Number.isSafeInteger(number) || number < 0) ? null : quantity(unit, number);
        }) };
      }) };
    });
    data.actors.push({
      id,
      identity: {
        element: character.identity.element,
        region: character.identity.region,
        weaponType: character.identity.weaponType,
        gameId: character.identity.gameId,
        suppliesMoonsign: suppliesMoonsign(build),
        hexerei: isHexerei(build),
        sourceRefs: character.sources,
      },
      inputs,
      facts: {},
      actorFacts: {},
      ascension: build.ascension,
      constellation: build.constellation,
      refinement: build.refinement,
      setCounts,
      effects,
      talents,
    });
    data.inventory.push(allocation);
  }
  if (diagnostics.length) return { ok: false, diagnostics };
  const resonance = grantedResonances(parsed.data);
  if (resonance) data.actors.find(actor => actor.id === resonance.ownerId)!.effects.push(...resonance.grants.map(grant => grant.effect.identity));
  const polarField = grantedPolarFieldEffects(parsed.data);
  if (polarField) data.actors.find(actor => actor.id === polarField.ownerId)!.effects.push(...polarField.grants.map(grant => grant.effect.identity));
  for(const [id,grants] of grantedGleamEffects(parsed.data)) data.actors.find(actor=>actor.id===id)!.effects.push(...grants.map(g=>g.effect.identity));
  const owner = data.actors.find(actor => data.builds.has(actor.id));
  const selectedScenes = new Map<string, string>();
  for (const { definition: { dependencies, ...definition } } of data.scenes) {
    const prior = selectedScenes.get(definition.id), normalized = canonicalJson(definition);
    if (prior && prior !== normalized) report('conflicting-definition', '/sceneEffects', '同一场景定义有相互冲突的版本。');
    if (!owner) continue;
    if (dependencies) {
      merged.attributes.push(...dependencies.attributes);
      merged.sources.push(...dependencies.sources);
    }
    if (prior) continue;
    selectedScenes.set(definition.id, normalized);
    for (const buff of definition.buffs) for (const family of buff.appliesTo?.families ?? []) families.add(family);
    merged.sources.push({ id: definition.id, kind: 'definition' });
    for (const { id, template } of definition.formulas ?? []) merged.formulas.push({
      identity: { namespace: definition.namespace, id }, sources: [definition.id], template });
    const sceneFacts = { ...definition.facts, [definition.id]: { scope: 'team', type: { kind: 'boolean' } } };
    const inScene = { fact:definition.id };
    for (const buff of definition.buffs) {
      const condition = buff.condition ? {call:'condition.all',output:'active',inputs:{term0:inScene,term1:buff.condition}} : inScene;
      const grant = { ...buff, condition, ...(buff.trigger ? {trigger:{...buff.trigger,duringTeamInterval:definition.id}} : {}) };
      const references = grantBuffs({ buffs:[grant] }, merged.effects, [definition.id], sceneFacts);
      const holders = buff.recipient === 'owner' ? data.actors.filter(actor => data.builds.has(actor.id)) : [owner];
      const effects = merged.effects.slice(-references.length);
      for (const holder of holders) {
        holder.effects.push(...references);
        const grants = data.sceneGrants.get(holder.id) ?? [];
        for (const effect of effects) grants.push({entity:data.builds.get(holder.id)!.character,effect,scene:{id:definition.id,name:definition.name}});
        data.sceneGrants.set(holder.id,grants);
      }
    }
  }
  const inventory = inventoryAllocationsSchema.safeParse(data.inventory);
  if (!inventory.success) {
    for (const issue of inventory.error.issues) report('invalid-range', '/inventory' + calculationJsonPointer(issue.path), issue.message);
    return { ok: false, diagnostics };
  }
  for (const key of ['sources', 'formulas', 'tables', 'attributes', 'effects', 'aggregates', 'stateMachines'] as const) {
    const seen = new Set<string>();
    (merged[key] as unknown[]) = merged[key].filter(definition => {
      const content = canonicalJson(definition);
      if (seen.has(content)) return false;
      seen.add(content);
      return true;
    });
  }
  merged.damageFamilies = [...families];
  const compiled = compileCalculation(merged);
  if (!compiled.ok) return compiled;
  const programData = compiledData(compiled.program)!;
  for (const build of data.builds.values()) {
    validateCharacterBindings(programData, build.character, report);
  }
  if (diagnostics.length) return { ok: false, diagnostics };
  data.actors = data.actors.map(actor => combatActorSchema.parse(actor));
  const team = Object.freeze({ program: compiled.program, actorCount: data.actors.length, talentRank }) as PreparedStructuredTeam;
  teams.set(team, data);
  if (cacheKey !== null) {
    if (preparedTeamCache.size >= preparedTeamCacheLimit) {
      const oldest = preparedTeamCache.keys().next().value;
      if (oldest !== undefined) preparedTeamCache.delete(oldest);
    }
    preparedTeamCache.set(cacheKey, team);
  }
  if (refActors && scenesSig !== null) {
    preparedTeamRefRing.push({ actors: refActors, deps: [...normalizedDeps], scenesSig, team });
    if (preparedTeamRefRing.length > preparedTeamRefRingLimit) preparedTeamRefRing.shift();
  }
  return { ok: true, team, diagnostics };
}

export function grantedSceneEffects(team: PreparedStructuredTeam) { return teams.get(team)!.sceneGrants; }

export function createStructuredCombatContext(team: PreparedStructuredTeam, setup: unknown): CombatContext {
  const data = teams.get(team);
  if (!data) throw new Error('配装程序无效。');
  const issues = inspectCalculationStructure(setup);
  if (issues.length) throw new Error(issues[0].message);
  if (!setup || typeof setup !== 'object' || Array.isArray(setup) || Object.hasOwn(setup, 'actors')) {
    throw new Error('战斗上下文配置无效。');
  }
  const raw = setup as Record<string, unknown>;
  const rawTeam = raw.team;
  if (!rawTeam || typeof rawTeam !== 'object' || Array.isArray(rawTeam)) {
    throw new Error('战斗上下文缺少队伍信息。');
  }
  const rawTeamFacts = (rawTeam as Record<string, unknown>).facts;
  if (!rawTeamFacts || typeof rawTeamFacts !== 'object' || Array.isArray(rawTeamFacts)) {
    throw new Error('战斗上下文队伍事实无效。');
  }
  if (!Array.isArray(raw.factIntervals)) {
    throw new Error('战斗上下文事实区间无效。');
  }
  const teamFacts: Record<string, unknown> = { ...(rawTeamFacts as Record<string, unknown>) };
  const factIntervals: unknown[] = [...raw.factIntervals];
  const bearers = [...data.builds.values()].filter(suppliesMoonsign);
  const elements = new Set(data.actors.flatMap(actor => actor.identity?.element && actor.identity.element !== 'physical' ? [actor.identity.element] : []));
  if (!Object.hasOwn(teamFacts, 'threeTeamElements')) {
    teamFacts.threeTeamElements = derived({ kind: 'boolean', value: elements.size >= 3 }, []);
  }
  for (const [key, required] of [['fullMoonsign', 2], ['firstMoonsign', 1]] as const) {
    if (Object.hasOwn(teamFacts, key)) continue;
    teamFacts[key] = derived({ kind: 'boolean', value: bearers.length >= required }, bearers.flatMap(build => build.character.sources));
  }
  const hexereiBearers = [...data.builds.values()].filter(isHexerei);
  if (!Object.hasOwn(teamFacts, 'hexereiSecretRite')) {
    teamFacts.hexereiSecretRite = derived({ kind: 'boolean', value: hexereiBearers.length >= 2 }, hexereiBearers.flatMap(build => build.character.sources));
  }
  for (const [i, { definition, startMs, endMs }] of data.scenes.entries()) {
    if (Object.hasOwn(teamFacts, definition.id)) {
      calculationFactSchema.parse(teamFacts[definition.id]);
    }
    const state = (value: boolean) => derived({ kind: 'boolean', value }, [definition.id]);
    teamFacts[definition.id] = state(false);
    factIntervals.push({ id: definition.id + '.' + i, subject: { kind: 'team' }, startMs, endMs, facts: { [definition.id]: state(true) } });
  }
  const actors = data.actors.map(actor => markValidatedCombatActor({
    ...actor,
    inputs: { ...actor.inputs },
    facts: { ...actor.facts },
    actorFacts: { ...actor.actorFacts },
    effects: [...actor.effects],
  }));
  return combatContextSchema.parse({
    ...raw,
    team: { ...(rawTeam as Record<string, unknown>), facts: teamFacts },
    factIntervals,
    actors,
  });
}

export function structuredTeamFeasibility(team: PreparedStructuredTeam) {
  const data = teams.get(team), result = checkInventoryFeasibility(data?.inventory);
  if (result.status === 'pass' && data && data.inventory.length !== data.actors.length) result.status = 'unknown';
  return result;
}

export function evaluateStructuredReactionPrepared(
  team: PreparedStructuredTeam,
  prepared: PreparedCombatContext,
  output: DamageOccurrence,
  options: { attributeReader?: BoundAttributeReader; feasibility?: CalculationFeasibility[] } = {},
): StructuredDamageEvaluation {
  const data = teams.get(team)!;
  return evaluateDamageQueryPrepared(
    prepared,
    { kind: 'event', eventId: output.eventId, outputs: [output], inventoryAllocations: data.inventory },
    { limits: { trace: calculationBudgets.trace - 2 }, attributeReader: options.attributeReader, feasibility: options.feasibility },
  );
}

export function evaluateStructuredReaction(team: PreparedStructuredTeam, context: CombatContext, output: DamageOccurrence, attributeReader?: BoundAttributeReader) {
  const data = teams.get(team)!;
  return evaluateDamageQuery(team.program, context, { kind: 'event', eventId: output.eventId, outputs: [output], inventoryAllocations: data.inventory },
    { limits: { trace: calculationBudgets.trace - 2 }, attributeReader });
}

type FieldFrame = Pick<CombatFrame, 'eventId' | 'targetId' | 'phase'> & Partial<Pick<CombatFrame, 'factOverrides'>>;

export function onFieldActor(team: PreparedStructuredTeam, context: CombatContext, frame: FieldFrame) {
  void team;
  const event = context.events.find(candidate => candidate.id === frame.eventId);
  if (!event || !context.targets.some(target => target.id === frame.targetId)) return undefined;
  const actors = new Map(context.actors.map(actor => [actor.id, actor]));
  if (frame.factOverrides?.some(override => {
    const { subject } = override;
    if (subject.kind === 'team') return false;
    return subject.kind === 'actor'
      ? !actors.has(subject.id)
      : !context.targets.some(target => target.id === subject.id);
  })) {
    return undefined;
  }
  const intervals = new Map<string, CombatContext['factIntervals']>();
  for (let i = 0; i < context.factIntervals.length; i++) {
    const interval = context.factIntervals[i];
    if (interval.subject.kind !== 'actor' || !Object.hasOwn(interval.facts, 'onField')) continue;
    const key = subjectKey(interval.subject, 'onField');
    let entries = intervals.get(key);
    if (!entries) {
      entries = [];
      intervals.set(key, entries);
    }
    entries.push(interval);
  }
  for (const entries of intervals.values()) entries.sort((a, b) => a.startMs - b.startMs);
  const overrides = new Map<string, CalculationFact>();
  for (const override of frame.factOverrides ?? []) {
    if (override.subject.kind !== 'actor' || !Object.hasOwn(override.facts, 'onField')) continue;
    overrides.set(subjectKey(override.subject, 'onField'), override.facts.onField);
  }
  const store: FactLookupStore = {
    events: new Map([[event.id, event]]),
    intervals,
    overrides,
    initialEventId: frame.eventId,
    subjects: { team: context.team, actors, targets: new Map() },
  };
  const readFrame: RuntimeReadFrame = {
    facts: {},
    actorFacts: {},
    factOverrides: [],
    applications: [],
    captures: {},
    ...frame,
    ownerId: '',
    recipientId: '',
    contributorId: null,
    sourceEventId: null,
    hit: null,
    excluded: emptyExcluded,
    instance: null,
  };
  let found: CombatContext['actors'][number] | undefined;
  for (let i = 0; i < context.actors.length; i++) {
    const actor = context.actors[i];
    const value = readScopedFact(store, { kind: 'actor', id: actor.id }, 'onField', readFrame)?.value;
    if (value?.kind === 'boolean' && value.value) {
      if (found) return undefined;
      found = actor;
    }
  }
  return found;
}

interface ResolveHitInvocationOptions {
  resolvedElement?: Element;
  collectAssumptions?: boolean;
}

type ResolvedHitInvocation =
  | {
      ok: true;
      evalContext: CombatContext;
      evalPrepared: PreparedCombatContext;
      invocation: BoundFormula;
      frame: CombatFrame;
      hitAssumptions: readonly CalculationAssumption[];
    }
  | {
      ok: false;
      kind: 'input-error';
      reserved: boolean;
      inputIssues: string[];
    }
  | {
      ok: false;
      kind: 'unavailable';
      build: StructuredBuild | undefined;
      hit: NonNullable<ReturnType<typeof findBuildHit>>['hit'] | undefined;
      missingBranch: string | undefined;
      pending: boolean;
      pendingBuild: boolean;
    };

const EMPTY_ASSUMPTIONS: readonly CalculationAssumption[] = [];

/**
 * Shared hit invocation resolver handling reserved facts, reaction constraints,
 * coordinated dealer resolution/event patching, element selection, and crit/reaction mode facts.
 */
export function resolveHitInvocation(
  team: PreparedStructuredTeam,
  prepared: PreparedCombatContext,
  query: StructuredHitRequest,
  options: ResolveHitInvocationOptions = {},
): ResolvedHitInvocation {
  const data = teams.get(team)!;
  let evalPrepared = prepared;
  let evalContext = prepared.context;
  const build = data.builds.get(query.actorId);
  const found = findBuildHit(build, query.hit), talent = found?.talent, hit = found?.hit;
  const reserved = Object.hasOwn(query.frame.facts, 'critMode') || Object.hasOwn(query.frame.facts, 'reactionMode');
  const inputIssues = found && build ? hitEventFactIssues(found.entity, talent, query.frame.facts, build.constellation, data.builds.values()) : [];
  if (hit?.reactions === false && query.reactionMode && query.reactionMode !== 'none') inputIssues.push('此命中不能触发元素反应。');
  if (reserved || inputIssues.length) {
    return { ok: false, kind: 'input-error', reserved, inputIssues };
  }
  const declaration = authoredHit(build?.character.metadata, talent?.id, hit?.id);
  const family = declaration?.family;
  const selectedFamily = typeof family === 'string' ? family : hit && !talent ? Object.keys(hit.damage)[0] : 'ordinary';
  let missingBranch: string | undefined;
  const observedFrame = { ...query.frame, ownerId: query.actorId, recipientId: query.actorId, contributorId: null, hit: null };
  const hitAssumptions: CalculationAssumption[] | null = options.collectAssumptions ? [] : null;
  let dealer = hit?.coordinated ? onFieldActor(team, evalContext, query.frame) : undefined;
  if (hit?.coordinated && !dealer?.identity) {
    dealer = evalContext.actors.find(actor => actor.id === query.actorId && actor.identity)
      ?? evalContext.actors.find(actor => actor.identity);
    if (dealer && hitAssumptions) {
      hitAssumptions.push({
        category: 'actor-state',
        subject: `actor:${dealer.id}`,
        key: 'onField',
        value: { kind: 'boolean', value: true },
        label: '协同攻击默认归属当前队员',
      });
    }
  }
  let resolvedElement = options.resolvedElement;
  if (hit && resolvedElement === undefined) {
    const selection = resolveCombatHitElement(evalPrepared, observedFrame, hit, selectedFamily, talent?.category === 'normal', build, data.builds.values());
    missingBranch ??= selection.missingInfusion;
    if (selection.missing) {
      const predicate = hit.damage.ordinary?.predicate;
      const gate = predicate && evaluatePreparedBindings(evalPrepared, { gate: predicate }, observedFrame).outputs.gate;
      if (!(gate?.state === 'known' && gate.value.kind === 'boolean' && !gate.value.value)) missingBranch = selection.missing;
    }
    resolvedElement = selection.element;
  }
  const output = !missingBranch ? hit?.damage[selectedFamily] : undefined;
  if (!build || !hit || !output) {
    const pending = !!hit && !output;
    const pendingBuild = !build && data.actors.some(actor => actor.id === query.actorId);
    return { ok: false, kind: 'unavailable', build, hit, missingBranch, pending, pendingBuild };
  }
  const element = dealer?.identity?.element ?? resolvedElement!;
  const invocation = selectedFamily === 'ordinary' && element !== hit.element ? ordinaryHitInvocation({ ...hit, element }, output.predicate) : output;
  const dealingActor = dealer?.id ?? query.actorId;
  if (hit.coordinated && dealer) {
    const currentEvent = evalContext.events.find(event => event.id === query.frame.eventId);
    if (currentEvent && currentEvent.actorId !== dealer.id && (currentEvent.actorId === query.actorId || currentEvent.actorId === null)) {
      evalContext = { ...evalContext, events: evalContext.events.map(event => event.id === query.frame.eventId ? { ...event, actorId: dealer.id } : event) };
      evalPrepared = { ...evalPrepared, context: evalContext };
    }
  }
  const defaultCrit = hit.critical !== 'always' && query.critMode === null;
  const critFact: CalculationFact = hit.critical === 'always'
    ? derived({ kind: 'enum', value: 'critical' }, hit.sources)
    : defaultCrit
      ? { value: { kind: 'enum', value: 'expected' }, provenance: 'preset', sourceRefs: [] }
      : { value: { kind: 'enum', value: query.critMode! }, provenance: 'explicit', sourceRefs: [] };
  if (defaultCrit && hitAssumptions) {
    hitAssumptions.push({ category: 'hit-setup', subject: 'event', key: 'critMode', value: { kind: 'enum', value: 'expected' }, label: '暴击口径按期望计算' });
  }
  const defaultReaction = query.reactionMode === null;
  const reactionFact: CalculationFact = defaultReaction
    ? { value: { kind: 'enum', value: 'none' }, provenance: 'preset', sourceRefs: [] }
    : { value: { kind: 'enum', value: query.reactionMode! }, provenance: 'explicit', sourceRefs: [] };
  if (defaultReaction && hit.reactions !== false && hitAssumptions) {
    hitAssumptions.push({ category: 'hit-setup', subject: 'event', key: 'reactionMode', value: { kind: 'enum', value: 'none' }, label: '元素反应按无反应计算' });
  }
  const frame: CombatFrame = {
    ...query.frame,
    ownerId: dealingActor,
    recipientId: dealingActor,
    contributorId: hit.coordinated ? query.actorId : null,
    facts: { ...query.frame.facts, critMode: critFact, reactionMode: reactionFact },
    hit: {
      skillId: talent?.id ?? null,
      hitId: hit.id,
      element,
      category: hit.category,
      family: selectedFamily,
      origin: hit.origin,
      reactionId: query.reactionMode && query.reactionMode !== 'none' ? query.reactionMode : null,
    },
  };
  return {
    ok: true,
    evalContext,
    evalPrepared,
    invocation,
    frame,
    hitAssumptions: hitAssumptions ?? EMPTY_ASSUMPTIONS,
  };
}

export function evaluateStructuredHitPrepared(
  team: PreparedStructuredTeam,
  prepared: PreparedCombatContext,
  query: StructuredHitRequest,
  options: { attributeReader?: BoundAttributeReader; resolvedElement?: Element; feasibility?: CalculationFeasibility[] } = {},
): StructuredDamageEvaluation {
  const data = teams.get(team)!;
  const resolved = resolveHitInvocation(team, prepared, query, {
    resolvedElement: options.resolvedElement,
    collectAssumptions: true,
  });
  if (!resolved.ok) {
    if (resolved.kind === 'input-error') {
      const invalid = evaluateDamageQuery(team.program, prepared.context, { kind: 'hit', output: null });
      for (const message of [...resolved.inputIssues, ...resolved.reserved ? ['伤害模式事实重复定义。'] : []]) {
        invalid.diagnostics.push({
          code: resolved.reserved ? 'conflicting-definition' : 'invalid-range',
          severity: 'error',
          jsonPointer: '/frame/facts',
          affectedOutputIds: [],
          message,
        });
      }
      return invalid;
    }
    const { build, hit, missingBranch, pending, pendingBuild } = resolved;
    const result = evaluateDamageQueryPrepared(prepared, { kind: 'event', eventId: query.frame.eventId, outputs: [] }, { feasibility: options.feasibility });
    const reason = `diagnostic-${result.diagnostics.length + 1}`;
    result.diagnostics.push({
      code: missingBranch ? 'missing-fact' : pending ? 'unreviewed-mechanism' : pendingBuild ? 'missing-fact' : 'stale-reference',
      severity: 'error',
      jsonPointer: '/hitId',
      affectedOutputIds: hit ? [hit.id] : [],
      message: missingBranch ? query.hit.hitId + ' 缺少分支条件 ' + missingBranch : pending ? query.hit.hitId + ' 尚缺伤害公式。' : pendingBuild ? '命中归属队员的配装尚未提供。' : '角色、技能、命中或输出引用已失效。',
    });
    const state = (pending || pendingBuild) && result.execution !== 'invalid' ? 'unknown' : 'invalid';
    const traceId = `trace-${result.trace.length + 1}`;
    result.trace.push({
      id: traceId,
      kind: 'node',
      definition: reference({ namespace: 'builtin', id: 'runtime.damage-query' }),
      nodeId: 'unavailable-output',
      dependencies: [result.totals.all.traceId],
      value: null,
      state,
      sourceRefs: hit?.sources ?? [],
    });
    if (missingBranch && build) {
      result.requiredInputs.push({
        key: missingBranch,
        type: combatFactDeclaration(build.character.metadata.facts, missingBranch)?.type ?? { kind: 'enum', values: ['anemo', 'pyro', 'hydro', 'electro', 'cryo'] },
        scope: missingBranch === 'partyPriorityElement' || combatFactDeclaration(build.character.metadata.facts, missingBranch)?.scope === 'team'
          ? 'team'
          : combatFactDeclaration(build.character.metadata.facts, missingBranch)?.scope === 'query'
            ? 'query'
            : 'actor:' + query.actorId,
        requiredBy: [query.hit.hitId],
        sourceRefs: hit?.sources ?? [],
      });
    }
    const value: EvaluatedValue = { state, reasons: [reason], traceId };
    result.work.traceNodes = result.trace.length;
    result.execution = state === 'unknown' ? 'partial' : 'invalid';
    result.totals = { all: value, objective: value };
    result.events.forEach(event => { event.total = value; });
    return result;
  }
  const { evalPrepared, invocation, frame, hitAssumptions } = resolved;
  const evaluated = evaluateDamageQueryPrepared(
    evalPrepared,
    {
      kind: 'hit',
      output: {
        eventId: frame.eventId,
        outputId: frame.hit!.hitId!,
        actorId: frame.ownerId,
        contributorIds: frame.contributorId ? [frame.contributorId] : [],
        family: frame.hit!.family,
        computation: { kind: 'formula', invocation, frame },
      },
      inventoryAllocations: data.inventory,
    },
    { limits: { trace: calculationBudgets.trace - 2 }, attributeReader: options.attributeReader, feasibility: options.feasibility },
  );
  if (hitAssumptions.length) {
    return { ...evaluated, assumptions: [...hitAssumptions, ...(evaluated.assumptions ?? [])] };
  }
  return evaluated;
}

export function evaluateStructuredHit(team: PreparedStructuredTeam, setup: unknown, requestInput: unknown, options: { attributeReader?: BoundAttributeReader; context?: CombatContext } = {}): StructuredDamageEvaluation {
  const data = teams.get(team), request = inspectCalculationStructure(requestInput).length ? null : structuredHitRequestSchema.safeParse(requestInput);
  if (!data || !request?.success) return evaluateDamageQuery(team?.program, {}, {});
  const programData = compiledData(team.program);
  if (!programData) return evaluateDamageQuery(team.program, {}, {});
  let context: CombatContext;
  try {
    context = options.context ? combatContextSchema.parse(options.context) : createStructuredCombatContext(team, setup);
  } catch {
    return evaluateDamageQuery(team.program, {}, {});
  }
  const prepared: PreparedCombatContext = {
    program: team.program,
    data: programData,
    context,
    validation: validateContextDefinitions(programData, context),
  };
  return evaluateStructuredHitPrepared(team, prepared, request.data, { attributeReader: options.attributeReader });
}
