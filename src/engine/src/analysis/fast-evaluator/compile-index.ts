import {
  DEFAULT_COMBAT_BASELINE,
  buildSetCounts,
  combatContextSchema,
  definitionKey,
  findBuildHit,
  statKeys,
  type ArtifactSetDefinition,
  type BoundFormula,
  type Build,
  type CalculationBinding,
  type CalculationBundle,
  type EffectDefinition,
  type FormulaDefinition,
  type Project,
  type QuantityUnit,
  type StatKey,
  type TimelineBuff,
  type Value,
} from '@leyline/schema';
import { grantBuffs } from '@leyline/schema/buffs';
import { calculationBudgets, compiledData } from '../../calculation/core/compile';
import { prepareProjectRuntime } from '../../calculation/project/project';
import { buildProjectFrame } from '../../calculation/project/project-frame';
import {
  prepareBoundEvaluator,
  type PreparedBoundEvaluation,
} from '../../calculation/runtime/context';
import { validateContextDefinitions } from '../../calculation/runtime/context-validation';
import { effectUnlocked } from '../../calculation/runtime/effects';
import { spawnBuffsForRecords } from '../../timeline/buff-spawner';
import type { RecordEntry } from './types';

export const STAT_COUNT = statKeys.length;
export const STAT_INDEX_MAP = Object.fromEntries(statKeys.map((key, index) => [key, index])) as Record<StatKey, number>;
export const STAT_INPUT_KEYS: readonly string[] = statKeys.map(stat =>
  stat === 'hp' ? 'flatHp' : stat === 'attack' ? 'flatAttack' : stat === 'defense' ? 'flatDefense' : stat,
);
export const STAT_UNITS: readonly QuantityUnit[] = statKeys.map(stat =>
  stat === 'hp' || stat === 'attack' || stat === 'defense' || stat === 'elementalMastery' ? stat : 'scalar',
);
export const PANEL_STAT_KEYS = ['hp', 'attack', 'defense', 'elementalMastery', 'energyRecharge', 'critRate', 'critDamage'] as const;

export function computeNonArtifactStats(build: Build): Float64Array | null {
  const promotion = build.character.progression.promotion[build.ascension];
  if (!promotion) return null;
  const nonArtifactStats = new Float64Array(STAT_COUNT);
  nonArtifactStats[STAT_INDEX_MAP.critRate] += build.character.attributes.base.critRate;
  nonArtifactStats[STAT_INDEX_MAP.critDamage] += build.character.attributes.base.critDamage;
  nonArtifactStats[STAT_INDEX_MAP.energyRecharge] += 1;
  if (build.character.attributes.base.elementalMastery) {
    nonArtifactStats[STAT_INDEX_MAP.elementalMastery] += build.character.attributes.base.elementalMastery;
  }
  nonArtifactStats[STAT_INDEX_MAP[build.character.attributes.specialized]] += promotion.specialized;
  if (build.weapon) {
    const curveVal = build.weapon.statCurve[build.weaponLevel];
    if (curveVal === undefined || !Number.isFinite(curveVal)) return null;
    nonArtifactStats[STAT_INDEX_MAP[build.weapon.stat]] += build.weapon.baseStat * curveVal;
  }
  for (let i = 0; i < STAT_COUNT; i++) {
    if (!Number.isFinite(nonArtifactStats[i])) return null;
  }
  return nonArtifactStats;
}

function needsCombatContextForStaticPanel(binding: CalculationBinding): boolean {
  switch (binding.kind) {
    case 'constant':
    case 'refinement-parameter':
      return false;
    case 'attribute':
      if (binding.at.kind !== 'current') return true;
      return binding.actor.role !== 'owner' && binding.actor.role !== 'recipient';
    case 'actor-state':
    case 'talent-parameter':
      return binding.actor.role !== 'owner' && binding.actor.role !== 'recipient';
    case 'formula':
      return Object.values(binding.inputs).some(needsCombatContextForStaticPanel);
    default:
      return true;
  }
}

/**
 * Compile a fast static equipment panel evaluator matching `resolveEquipmentPanel` semantics
 * (permanent character/weapon/set passives only, excluding temporary timeline/combat buffs),
 * sharing the exact mutable `statValueSlots` array with the combat runtime.
 */
export function buildStaticPanelEvaluator(
  build: Build,
  statValueSlots: readonly Extract<Value, { kind: 'quantity' }>[],
): PreparedBoundEvaluation | null {
  const queryRecord: RecordEntry = {
    id: 'static-panel-query',
    actor: 'owner',
    kind: 'capture',
    definition: 'query',
    timeMs: 0,
    order: 0,
  };
  const prepared = prepareProjectRuntime({
    combatBaseline: { ...DEFAULT_COMBAT_BASELINE, mode: 'strict' },
    candidate: {
      id: 'static-panel-query',
      actors: [{ id: 'owner', character: 'character', weapon: 'weapon', inputs: {}, build }],
    },
    timeline: [queryRecord],
  });
  if (!prepared.ok) return null;
  const { runtime } = prepared;
  const data = compiledData(runtime.team.program);
  if (!data) return null;

  for (const actor of runtime.context.actors) {
    actor.effects = actor.effects.filter(reference => {
      const effect = data.effects.get(definitionKey(reference));
      return Boolean(
        effect
        && !effect.offPanel
        && effect.trigger.kind === 'permanent'
        && effect.application === 'always'
        && !Object.keys(effect.appliesTo).length
        && effect.recipient.role !== 'fact-actor'
        && (!effect.predicate || !needsCombatContextForStaticPanel(effect.predicate))
        && !needsCombatContextForStaticPanel(effect.value),
      );
    });
  }

  const parsedContext = combatContextSchema.safeParse(runtime.context);
  if (!parsedContext.success) return null;
  runtime.context = parsedContext.data;
  const validation = validateContextDefinitions(data, runtime.context);
  if (validation.diagnostics.length) return null;

  const ownerActor = runtime.context.actors.find(actor => actor.id === 'owner');
  if (!ownerActor) return null;
  for (let i = 0; i < STAT_COUNT; i++) {
    const inputKey = STAT_INPUT_KEYS[i];
    const prevFact = ownerActor.inputs[inputKey];
    ownerActor.inputs[inputKey] = {
      value: statValueSlots[i],
      provenance: prevFact?.provenance ?? 'derived',
      sourceRefs: prevFact?.sourceRefs ?? [],
    };
  }

  const { frame } = buildProjectFrame(runtime, 'owner', queryRecord, {}, undefined, 'before');
  const panelAttrRefs = PANEL_STAT_KEYS.map(
    key => build.character.attributes.outputs[key] ?? { namespace: 'builtin' as const, id: `attribute.${key}` },
  );
  return prepareBoundEvaluator(
    runtime.team.program,
    runtime.context,
    null,
    frame,
    { limits: { trace: calculationBudgets.trace - 2 }, checkAttributes: panelAttrRefs, excludeOffPanel: true },
    validation,
  );
}

function activeSetSignature(setCounts: Readonly<Record<string, number>>): string {
  return Object.entries(setCounts)
    .filter(([setId, count]) => setId !== 'none' && count >= 2)
    .map(([setId, count]) => `${setId}:${count >= 4 ? 4 : 2}`)
    .sort()
    .join('|');
}

function collectAllSetBuffKeys(sets: readonly ArtifactSetDefinition[]): Set<string> {
  const keys = new Set<string>();
  for (const set of sets) {
    for (const effect of set.calculation.bundle.effects) {
      keys.add(definitionKey(effect.buff ?? effect.identity));
    }
    for (const piece of set.metadata.effects) {
      for (const buff of piece.buffs ?? []) {
        keys.add(definitionKey({ namespace: set.namespace, id: buff.id }));
      }
    }
  }
  return keys;
}

function collectActiveSetBuffKeys(build: Build): Set<string> {
  const keys = new Set<string>();
  const setCounts = buildSetCounts(build);
  const unlock = {
    ascension: build.ascension,
    constellation: build.constellation,
    refinement: build.refinement,
    setCounts,
    identity: {
      element: build.character.identity.element,
      weaponType: build.character.identity.weaponType,
      gameId: build.character.identity.gameId,
    },
  };
  for (const set of build.sets) {
    const count = setCounts[set.id] ?? 0;
    for (const effect of set.calculation.bundle.effects) {
      if (effectUnlocked(effect.activation, unlock)) {
        keys.add(definitionKey(effect.buff ?? effect.identity));
      }
    }
    for (const piece of set.metadata.effects) {
      if (count < piece.pieces) continue;
      for (const buff of piece.buffs ?? []) {
        keys.add(definitionKey({ namespace: set.namespace, id: buff.id }));
      }
    }
  }
  return keys;
}

/**
 * When evaluating a timeline project with explicit `project.buffs`, prune stale artifact-set buffs
 * and spawn newly active artifact-set buffs ONLY for actors whose active 2pc/4pc bonuses changed.
 */
export function syncReplacedActorSetBuffs(
  baseProject: Project,
  comboProject: Project,
  replacedActors: readonly { actorId: string; origBuild: Build; nextBuild: Build }[],
): TimelineBuff[] | undefined {
  if (baseProject.buffs === undefined) return undefined;
  const changed = replacedActors.filter(
    item => activeSetSignature(buildSetCounts(item.origBuild)) !== activeSetSignature(buildSetCounts(item.nextBuild)),
  );
  if (changed.length === 0) return baseProject.buffs;

  const removeByActor = new Map<string, Set<string>>();
  const activeByActor = new Map<string, Set<string>>();
  for (const { actorId, origBuild, nextBuild } of changed) {
    const oldKeys = collectAllSetBuffKeys(origBuild.sets);
    const oldActiveKeys = collectActiveSetBuffKeys(origBuild);
    const nextKeys = collectActiveSetBuffKeys(nextBuild);
    const staleKeys = new Set<string>();
    for (const key of oldKeys) {
      if (!nextKeys.has(key)) staleKeys.add(key);
    }
    const newlyActivatedKeys = new Set<string>();
    for (const key of nextKeys) {
      if (!oldActiveKeys.has(key)) newlyActivatedKeys.add(key);
    }
    if (staleKeys.size) removeByActor.set(actorId, staleKeys);
    if (newlyActivatedKeys.size) activeByActor.set(actorId, newlyActivatedKeys);
  }

  const nextBuffs = baseProject.buffs.filter(interval => {
    const stale = removeByActor.get(interval.actorId);
    if (!stale) return true;
    return !stale.has(definitionKey(interval.buff));
  });

  if (activeByActor.size > 0) {
    const actionIds = comboProject.timeline
      .filter(record => record.kind === 'action' && activeByActor.has(record.actor))
      .map(record => record.id);
    if (actionIds.length > 0) {
      const scratch: Project = { ...comboProject, buffs: [...nextBuffs] };
      const spawned = spawnBuffsForRecords(scratch, actionIds).filter(interval => {
        const active = activeByActor.get(interval.actorId);
        return Boolean(active && active.has(definitionKey(interval.buff)));
      });
      nextBuffs.push(...spawned);
    }
  }

  return nextBuffs;
}

function constantNumericValue(binding: CalculationBinding | undefined): number | undefined {
  return binding?.kind === 'constant' && binding.value.kind === 'quantity' ? binding.value.value : undefined;
}

function bindingDependsOnAttribute(
  binding: CalculationBinding | undefined,
  active = new Set<CalculationBinding>(),
): boolean {
  if (!binding || active.has(binding)) return false;
  if (binding.kind === 'attribute' || binding.kind === 'team-attribute') return true;
  if (binding.kind !== 'formula') return false;
  active.add(binding);
  for (const input of Object.values(binding.inputs)) {
    if (bindingDependsOnAttribute(input, active)) return true;
  }
  active.delete(binding);
  return false;
}

function bindingMayBreakMonotonicity(
  binding: CalculationBinding | undefined,
  formulas: ReadonlyMap<string, FormulaDefinition>,
  inverseTarget: boolean,
  active = new Set<CalculationBinding>(),
): boolean {
  if (!binding || active.has(binding)) return false;
  if (binding.kind !== 'formula') return false;
  active.add(binding);
  const formula = formulas.get(definitionKey(binding.formula));
  if (formula) {
    const t = formula.template;
    if (t.id === 'linear-bonus') {
      if (bindingDependsOnAttribute(binding.inputs[t.input])) {
        if ((!inverseTarget && t.rate < 0) || (inverseTarget && t.rate > 0)) return true;
      }
      if (inverseTarget && t.capInput && bindingDependsOnAttribute(binding.inputs[t.capInput])) return true;
      if (inverseTarget && t.capIncreases?.some(item => bindingDependsOnAttribute(binding.inputs[item.input]))) return true;
    } else if (t.id === 'conditional-bonus') {
      if (bindingDependsOnAttribute(binding.inputs[t.input])) {
        const lt = t.relation === 'lt' || t.relation === 'lte';
        const gt = t.relation === 'gt' || t.relation === 'gte';
        const inc = t.value > t.otherwise;
        const dec = t.value < t.otherwise;
        if (t.relation === 'eq' && t.value !== t.otherwise) return true;
        if (!inverseTarget && ((lt && inc) || (gt && dec))) return true;
        if (inverseTarget && ((lt && dec) || (gt && inc))) return true;
      }
    } else if (t.id === 'threshold-condition' || t.id === 'quantity-condition') {
      if (bindingDependsOnAttribute(binding.inputs[t.input])) {
        if (!inverseTarget && (t.relation === 'lt' || t.relation === 'lte' || t.relation === 'eq')) return true;
        if (inverseTarget && (t.relation === 'gt' || t.relation === 'gte' || t.relation === 'eq')) return true;
      }
      if (t.id === 'quantity-condition' && t.thresholdInput && bindingDependsOnAttribute(binding.inputs[t.thresholdInput])) {
        if (!inverseTarget && (t.relation === 'gt' || t.relation === 'gte' || t.relation === 'eq')) return true;
        if (inverseTarget && (t.relation === 'lt' || t.relation === 'lte' || t.relation === 'eq')) return true;
      }
    } else if (t.id === 'condition-group') {
      if (t.negate && Object.values(binding.inputs).some(input => bindingDependsOnAttribute(input))) return true;
    } else if (t.id === 'attribute-conversion') {
      if (inverseTarget) return true;
      if (t.conditionalRate && bindingDependsOnAttribute(binding.inputs[t.conditionalRate.input])) {
        if (['lt', 'lte', 'eq'].includes(t.conditionalRate.relation)) return true;
        const condRate = constantNumericValue(binding.inputs[t.conditionalRate.rate]);
        const baseRate = constantNumericValue(binding.inputs[t.rate]);
        if (condRate === undefined || baseRate === undefined || condRate < baseRate) return true;
      }
    } else if (t.id === 'stat-product') {
      const rateConst = constantNumericValue(binding.inputs.rate);
      const basisConst = constantNumericValue(binding.inputs.basis);
      if (rateConst !== undefined && ((!inverseTarget && rateConst < 0) || (inverseTarget && rateConst > 0))
        && bindingDependsOnAttribute(binding.inputs.basis)) return true;
      if (basisConst !== undefined && ((!inverseTarget && basisConst < 0) || (inverseTarget && basisConst > 0))
        && bindingDependsOnAttribute(binding.inputs.rate)) return true;
    } else if (t.id === 'bounded-stat-bonus') {
      if (inverseTarget && bindingDependsOnAttribute(binding.inputs[t.input]) && t.channels.some(channel => channel.rate > 0)) {
        return true;
      }
    } else if (t.id === 'capped-conversion') {
      if (inverseTarget && bindingDependsOnAttribute(binding.inputs.basis)) return true;
    }
  }
  for (const input of Object.values(binding.inputs)) {
    if (bindingMayBreakMonotonicity(input, formulas, inverseTarget, active)) return true;
  }
  active.delete(binding);
  return false;
}

export function detectNonMonotonicWarning(
  project: Project,
  candidateSets: readonly ArtifactSetDefinition[],
  recordOrRecords?: RecordEntry | readonly RecordEntry[],
): boolean {
  const bundles: CalculationBundle[] = [];
  for (const actor of project.candidate.actors) {
    if (!actor.build) continue;
    bundles.push(actor.build.character.calculation.bundle);
    if (actor.build.weapon) bundles.push(actor.build.weapon.calculation.bundle);
    for (const set of actor.build.sets) bundles.push(set.calculation.bundle);
  }
  for (const set of candidateSets) bundles.push(set.calculation.bundle);
  if (project.reactionRules) bundles.push(project.reactionRules);

  const formulas = new Map<string, FormulaDefinition>();
  const effects: EffectDefinition[] = [];
  for (const bundle of bundles) {
    for (const formula of bundle.formulas) formulas.set(definitionKey(formula.identity), formula);
    for (const effect of bundle.effects) effects.push(effect);
  }
  for (const { definition } of project.sceneEffects ?? []) {
    for (const { id, template } of definition.formulas ?? []) {
      const formula: FormulaDefinition = {
        identity: { namespace: definition.namespace, id },
        sources: [definition.id],
        template,
      };
      formulas.set(definitionKey(formula.identity), formula);
    }
    const sceneFacts = { ...definition.facts, [definition.id]: { scope: 'team' as const, type: { kind: 'boolean' as const } } };
    const inScene = { fact: definition.id };
    for (const buff of definition.buffs) {
      const condition = buff.condition ? { call: 'condition.all', output: 'active', inputs: { term0: inScene, term1: buff.condition } } : inScene;
      const grant = { ...buff, condition, ...(buff.trigger ? { trigger: { ...buff.trigger, duringTeamInterval: definition.id } } : {}) };
      grantBuffs({ buffs: [grant] }, effects, [definition.id], sceneFacts);
    }
  }

  for (const effect of effects) {
    const inverseTarget = effect.target.kind === 'attribute'
      && (effect.target.attribute.id.startsWith('target.resistance.') || effect.target.attribute.id === 'target.ordinaryDamageReduction');
    if (bindingMayBreakMonotonicity(effect.value, formulas, inverseTarget)) return true;
    if (effect.predicate) {
      if (bindingMayBreakMonotonicity(effect.predicate, formulas, false)) return true;
      const valConst = constantNumericValue(effect.value);
      if (valConst !== undefined && ((!inverseTarget && valConst < 0) || (inverseTarget && valConst > 0))
        && bindingDependsOnAttribute(effect.predicate)) return true;
    }
  }

  const records = !recordOrRecords
    ? []
    : Array.isArray(recordOrRecords)
      ? recordOrRecords
      : [recordOrRecords];

  for (const record of records) {
    if (!record?.damage) continue;
    const actor = project.candidate.actors.find(entry => entry.id === record.actor);
    const hit = findBuildHit(actor?.build, record.damage.hit)?.hit;
    if (hit) {
      const invocations: BoundFormula[] = [hit.base, ...Object.values(hit.damage)];
      for (const invocation of invocations) {
        if (invocation.predicate && bindingMayBreakMonotonicity(invocation.predicate, formulas, false)) return true;
        for (const binding of Object.values(invocation.bindings)) {
          if (bindingMayBreakMonotonicity(binding, formulas, false)) return true;
        }
      }
    }
  }
  return false;
}
