import { calculationBundleSchema, calculationJsonPointer, calculationLibraryValueLimit, characterActionsDefinitionSchema, definitionKey, inspectCalculationStructure,
  type CalculationBundle, type CalculationDiagnostic, type CharacterActionsDefinition, type StructuredCharacterDefinition } from '@leyline/schema';
import { compileStructuredCharacter } from '../build/character';
import { compiledData, deduplicateCalculationBundle, type CompiledCalculation } from '../core/compile';
import { collectCalculationRoots } from '../build/closure';

export type CompiledCharacterActions = { ok: true; actions: CharacterActionsDefinition; character: StructuredCharacterDefinition;
  bundle: CalculationBundle; program: CompiledCalculation; diagnostics: CalculationDiagnostic[] } | { ok: false; diagnostics: CalculationDiagnostic[] };

const compiledActionsRefCache = new WeakMap<object, WeakMap<object, CompiledCharacterActions>>();
const compiledActionsJsonCache = new Map<string, CompiledCharacterActions>();
const compiledActionsJsonCacheLimit = 32;

function isPlainCacheable(value: unknown): boolean {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value !== 'object') return false;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) if (!isPlainCacheable(value[i])) return false;
    return true;
  }
  for (const key of Object.keys(value)) {
    const prop = (value as Record<string, unknown>)[key];
    if (prop !== undefined && !isPlainCacheable(prop)) return false;
  }
  return true;
}

/** All dependencies come from these two supplied snapshots. An action file cannot replace its character. */
export function compileCharacterActions(input: unknown, characterInput: unknown, dependenciesInput?: unknown): CompiledCharacterActions {
  const canRefCache = dependenciesInput === undefined
    && input !== null && typeof input === 'object'
    && characterInput !== null && typeof characterInput === 'object';
  if (canRefCache) {
    const byChar = compiledActionsRefCache.get(input as object);
    const hit = byChar?.get(characterInput as object);
    if (hit) return hit;
  }
  const cacheKey = isPlainCacheable(input) && isPlainCacheable(characterInput)
    && (dependenciesInput === undefined || isPlainCacheable(dependenciesInput))
    ? JSON.stringify([input, characterInput, dependenciesInput ?? null])
    : null;
  if (cacheKey !== null) {
    const hit = compiledActionsJsonCache.get(cacheKey);
    if (hit) {
      compiledActionsJsonCache.delete(cacheKey);
      compiledActionsJsonCache.set(cacheKey, hit);
      if (canRefCache) {
        let byChar = compiledActionsRefCache.get(input as object);
        if (!byChar) { byChar = new WeakMap(); compiledActionsRefCache.set(input as object, byChar); }
        byChar.set(characterInput as object, hit);
      }
      return hit;
    }
  }
  const diagnostics = [...inspectCalculationStructure(input), ...dependenciesInput === undefined ? [] : inspectCalculationStructure(dependenciesInput, calculationLibraryValueLimit)];
  if (diagnostics.length) return { ok: false, diagnostics };
  const parsed = characterActionsDefinitionSchema.safeParse(input);
  if (!parsed.success) return { ok: false, diagnostics: parsed.error.issues.map(issue => ({ code: 'invalid-range', severity: 'error',
    jsonPointer: calculationJsonPointer(issue.path), message: issue.message, affectedOutputIds: [] })) };
  const checked = compileStructuredCharacter(characterInput);
  if (!checked.ok) return checked;
  const actions = parsed.data, character = checked.character;
  const report = (code: CalculationDiagnostic['code'], jsonPointer: string, message: string) => diagnostics.push({ code, severity: 'error', jsonPointer, message, affectedOutputIds: [] });
  if (definitionKey(actions.character) !== definitionKey(character)) report('stale-reference', '/character', '动作文件与所选角色的命名空间、身份或修订不匹配。');
  const dependencies = dependenciesInput === undefined ? null : calculationBundleSchema.safeParse(dependenciesInput);
  if (dependencies && !dependencies.success) return { ok: false, diagnostics: dependencies.error.issues.map(issue => ({ code: 'invalid-range', severity: 'error', jsonPointer: '/dependencies' + calculationJsonPointer(issue.path), message: issue.message, affectedOutputIds: [] })) };
  let bundle: CalculationBundle = structuredClone(character.calculation.bundle);
  for (const additions of [actions.calculation.bundle, ...dependencies?.success ? [dependencies.data] : []]) {
    bundle.damageFamilies = [...new Set([...bundle.damageFamilies ?? [], ...additions.damageFamilies ?? []])];
    for (const key of ['sources', 'formulas', 'tables', 'attributes', 'effects', 'aggregates', 'stateMachines'] as const) (bundle[key] as unknown[]).push(...additions[key]);
  }
  const sourceIds = [...new Set([...actions.sources, ...actions.actions.flatMap(action => action.sources), ...actions.gaps.flatMap(gap => gap.sources)])];
  const closure = collectCalculationRoots(deduplicateCalculationBundle(bundle), { roots: [actions.calculation.stateMachine], sourceIds, families: [] });
  if (!closure.ok) return { ok: false, diagnostics: [...diagnostics, ...closure.diagnostics] };
  bundle = structuredClone(character.calculation.bundle);
  bundle.damageFamilies = [...new Set([...bundle.damageFamilies ?? [], ...closure.bundle.damageFamilies ?? []])];
  for (const key of ['sources', 'formulas', 'tables', 'attributes', 'effects', 'aggregates', 'stateMachines'] as const) (bundle[key] as unknown[]).push(...closure.bundle[key]);
  bundle = deduplicateCalculationBundle(bundle);
  const compiled = compileStructuredCharacter({ ...character, calculation: { ...character.calculation, bundle } });
  if (!compiled.ok) return { ok: false, diagnostics: [...diagnostics, ...compiled.diagnostics] };
  const data = compiledData(compiled.program)!, machine = data.stateMachines.get(definitionKey(actions.calculation.stateMachine));
  if (!machine) report('missing-dependency', '/calculation/stateMachine', '动作文件缺少状态机的精确版本。');
  for (const [index, action] of actions.actions.entries()) {
    if (action.skillId !== null && !character.talents.some(talent => talent.id === action.skillId)) report('stale-reference', `/actions/${index}/skillId`, '动作引用的技能不存在。');
    for (const [hitIndex, reference] of action.hits.entries()) {
      const exists = character.talents.some(talent => talent.hits.some(hit => hit.id === reference.hitId));
      if (!exists) report('stale-reference', `/actions/${index}/hits/${hitIndex}`, '动作引用的命中已失效。');
    }
    if (action.summonCadence?.hitId) {
      const exists = character.talents.some(talent => talent.hits.some(hit => hit.id === action.summonCadence!.hitId));
      if (!exists) report('stale-reference', `/actions/${index}/summonCadence/hitId`, '动作召唤节拍引用的命中已失效。');
    }
    for (const [cadenceIndex, cadence] of (action.summonCadences ?? []).entries()) {
      if (cadence.hitId) {
        const exists = character.talents.some(talent => talent.hits.some(hit => hit.id === cadence.hitId));
        if (!exists) report('stale-reference', `/actions/${index}/summonCadences/${cadenceIndex}/hitId`, '动作召唤节拍引用的命中已失效。');
      }
    }
    if (action.channel) {
      if (!character.talents.some(talent => talent.hits.some(hit => hit.id === action.channel!.tickHitId))) {
        report('stale-reference', `/actions/${index}/channel/tickHitId`, '持续引导动作引用的循环命中已失效。');
      }
      if (action.channel.finishHitId && !character.talents.some(talent => talent.hits.some(hit => hit.id === action.channel!.finishHitId))) {
        report('stale-reference', `/actions/${index}/channel/finishHitId`, '持续引导动作引用的收尾命中已失效。');
      }
    }
    for (const [variantKey, variant] of Object.entries(action.variants ?? {})) {
      if (variant.channel) {
        if (!character.talents.some(talent => talent.hits.some(hit => hit.id === variant.channel!.tickHitId))) {
          report('stale-reference', `/actions/${index}/variants/${variantKey}/channel/tickHitId`, '动作变体持续引导引用的循环命中已失效。');
        }
        if (variant.channel.finishHitId && !character.talents.some(talent => talent.hits.some(hit => hit.id === variant.channel!.finishHitId))) {
          report('stale-reference', `/actions/${index}/variants/${variantKey}/channel/finishHitId`, '动作变体持续引导引用的收尾命中已失效。');
        }
      }
      for (const [hitIndex, reference] of (variant.hits ?? []).entries()) {
        const exists = character.talents.some(talent => talent.hits.some(hit => hit.id === reference.hitId));
        if (!exists) report('stale-reference', `/actions/${index}/variants/${variantKey}/hits/${hitIndex}`, '动作变体引用的命中已失效。');
      }
      if (variant.summonCadence?.hitId) {
        const exists = character.talents.some(talent => talent.hits.some(hit => hit.id === variant.summonCadence!.hitId));
        if (!exists) report('stale-reference', `/actions/${index}/variants/${variantKey}/summonCadence/hitId`, '动作变体召唤节拍引用的命中已失效。');
      }
      for (const [cadenceIndex, cadence] of (variant.summonCadences ?? []).entries()) {
        if (cadence.hitId) {
          const exists = character.talents.some(talent => talent.hits.some(hit => hit.id === cadence.hitId));
          if (!exists) report('stale-reference', `/actions/${index}/variants/${variantKey}/summonCadences/${cadenceIndex}/hitId`, '动作变体召唤节拍引用的命中已失效。');
        }
      }
    }
  }
  if (machine) for (const selector of [...machine.requirements.map(rule => rule.selector), ...machine.transitions.map(rule => rule.selector)]) {
    if (selector.actionIds?.some(id => !actions.actions.some(action => action.id === id))) report('stale-reference', '/calculation/stateMachine', '状态规则引用了未声明的动作。');
    if (selector.skillIds?.some(id => !character.talents.some(talent => talent.id === id))) report('stale-reference', '/calculation/stateMachine', '状态规则引用了不存在的技能。');
    if (selector.hitIds?.some(id => !character.talents.some(talent => talent.hits.some(hit => hit.id === id)))) report('stale-reference', '/calculation/stateMachine', '状态规则引用了不存在的命中。');
  }
  const outcome: CompiledCharacterActions = diagnostics.length
    ? { ok: false, diagnostics }
    : { ok: true, actions, character, bundle, program: compiled.program, diagnostics };
  if (outcome.ok) {
    if (cacheKey !== null) {
      compiledActionsJsonCache.set(cacheKey, outcome);
      if (compiledActionsJsonCache.size > compiledActionsJsonCacheLimit) {
        const oldest = compiledActionsJsonCache.keys().next().value;
        if (oldest !== undefined) compiledActionsJsonCache.delete(oldest);
      }
    }
    if (canRefCache) {
      let byChar = compiledActionsRefCache.get(input as object);
      if (!byChar) { byChar = new WeakMap(); compiledActionsRefCache.set(input as object, byChar); }
      byChar.set(characterInput as object, outcome);
    }
  }
  return outcome;
}
