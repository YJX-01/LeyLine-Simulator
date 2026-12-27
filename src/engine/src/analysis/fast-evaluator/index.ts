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
  projectSchema,
} from '@leyline/schema';
import { grantBuffs } from '@leyline/schema/buffs';
import { calculationBudgets, compiledData } from '../../calculation/core/compile';
import {
  prepareProjectRuntime,
  evaluateProjectStates,
} from '../../calculation/project/project';
import {
  buildProjectFrame,
  updateHitOccurrences,
  type ProjectRuntime,
} from '../../calculation/project/project-eval';
import {
  prepareBoundEvaluator,
  validateContextDefinitions,
  type PreparedBoundEvaluation,
} from '../../calculation/runtime/context';
import { effectUnlocked, collectEffectInstances } from '../../calculation/runtime/effects';
import { spawnBuffsForRecords } from '../../timeline/buff-spawner';
import {
  type RecordEntry,
  applyForcedCritMode,
  buildHitEvaluator,
  type AnalysisCritMode,
  type ArtifactSlot,
  type FastArtifactEvaluatorOptions,
  type FastArtifactPiece,
  type FastEvaluatorHandle,
  type FastTeamArtifactEvaluatorOptions,
  type FastTeamEvaluatorHandle,
  type OptimizerStatConstraints,
  type PanelConstraintMode,
  type PanelStats,
  type SetComboEvaluator,
  type TeamComboEvaluator,
} from './hit-evaluator';

const STAT_COUNT = statKeys.length;
const STAT_INDEX_MAP = Object.fromEntries(statKeys.map((key, index) => [key, index])) as Record<StatKey, number>;
const STAT_INPUT_KEYS: readonly string[] = statKeys.map(stat =>
  stat === 'hp' ? 'flatHp' : stat === 'attack' ? 'flatAttack' : stat === 'defense' ? 'flatDefense' : stat,
);
const STAT_UNITS: readonly QuantityUnit[] = statKeys.map(stat =>
  stat === 'hp' || stat === 'attack' || stat === 'defense' || stat === 'elementalMastery' ? stat : 'scalar',
);
const PANEL_STAT_KEYS = ['hp', 'attack', 'defense', 'elementalMastery', 'energyRecharge', 'critRate', 'critDamage'] as const;

function computeNonArtifactStats(build: Build): Float64Array | null {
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
function buildStaticPanelEvaluator(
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
    { limits: { trace: calculationBudgets.trace - 2 }, checkAttributes: panelAttrRefs, excludeOffPanel: true, trusted: true },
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

function detectNonMonotonicWarning(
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

const ARTIFACT_SLOTS: readonly ArtifactSlot[] = ['flower', 'plume', 'sands', 'goblet', 'circlet'];

function normalizeSetCounts(
  setCounts: Readonly<Record<string, number>>,
): { key: string; entries: [string, number][] } | null {
  const entries: [string, number][] = [];
  let totalPieces = 0;
  for (const [setId, count] of Object.entries(setCounts)) {
    if (!Number.isSafeInteger(count) || count < 0) return null;
    if (count === 0 || setId === 'none') continue;
    totalPieces += count;
    if (totalPieces > 5) return null;
    entries.push([setId, count]);
  }
  entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return {
    key: entries.map(([id, count]) => `${id}:${count}`).join('|'),
    entries,
  };
}

function assignTheoreticalSetSlots(
  entries: readonly [string, number][],
  availableSets: ReadonlyMap<string, ArtifactSetDefinition>,
): { selectedSets: ArtifactSetDefinition[]; slots: NonNullable<Build['theoreticalSetSlots']> } | null {
  const resolved: { set: ArtifactSetDefinition; count: number }[] = [];
  for (const [setId, count] of entries) {
    const set = availableSets.get(setId);
    if (!set) return null;
    resolved.push({ set, count });
  }
  resolved.sort((a, b) => a.set.slots.length - b.set.slots.length || (a.set.id < b.set.id ? -1 : a.set.id > b.set.id ? 1 : 0));

  const usedSlots = new Set<ArtifactSlot>();
  const slots: NonNullable<Build['theoreticalSetSlots']> = [];
  for (const { set, count } of resolved) {
    let assigned = 0;
    for (const slot of ARTIFACT_SLOTS) {
      if (assigned >= count) break;
      if (!usedSlots.has(slot) && set.slots.includes(slot)) {
        usedSlots.add(slot);
        slots.push({ slot, setId: set.id });
        assigned++;
      }
    }
    if (assigned < count) return null;
  }
  return { selectedSets: resolved.map(item => item.set), slots };
}

function resolveTargetRecordIds(recordId?: string, recordIds?: readonly string[]): string[] {
  const raw = recordIds !== undefined ? recordIds : (recordId ? [recordId] : []);
  return [...new Set(raw)];
}

function resolveTargetRecords(project: Project, targetRecordIds: readonly string[]): RecordEntry[] | null {
  if (!targetRecordIds.length) return null;
  const byId = new Map(project.timeline.map(entry => [entry.id, entry]));
  const records: RecordEntry[] = [];
  for (const id of targetRecordIds) {
    const record = byId.get(id);
    if (!record || record.kind !== 'damage' || (!record.damage && !record.sceneHit && !record.reactionEvent)) {
      return null;
    }
    records.push(record);
  }
  return records;
}

function collectAvailableSets(
  project: Project,
  candidateSets: readonly ArtifactSetDefinition[],
): Map<string, ArtifactSetDefinition> {
  const map = new Map<string, ArtifactSetDefinition>();
  for (const actor of project.candidate.actors) {
    if (!actor.build) continue;
    for (const set of actor.build.sets) map.set(set.id, set);
  }
  for (const set of candidateSets) map.set(set.id, set);
  return map;
}

function accumulatePieces(pieces: readonly FastArtifactPiece[], out: Float64Array): void {
  out.fill(0);
  for (let i = 0; i < pieces.length; i++) {
    const piece = pieces[i];
    const mainIdx = STAT_INDEX_MAP[piece.mainStat];
    if (mainIdx !== undefined && Number.isFinite(piece.mainValue)) out[mainIdx] += piece.mainValue;
    const subs = piece.substats;
    for (let j = 0; j < subs.length; j++) {
      const sub = subs[j];
      const subIdx = STAT_INDEX_MAP[sub.stat];
      if (subIdx !== undefined && Number.isFinite(sub.value)) out[subIdx] += sub.value;
    }
  }
}

interface ActorReplacementSpec {
  actorId: string;
  entries: readonly [string, number][];
  nonArtifactStats: Float64Array;
  initialDelta?: Float64Array;
}

interface PreparedSharedCombo {
  runtime: ProjectRuntime;
  targetRecords: RecordEntry[];
  validation: ReturnType<typeof validateContextDefinitions>;
  slotsByActorId: Map<string, Extract<Value, { kind: 'quantity' }>[]>;
  nextBuildByActorId: Map<string, Build>;
  damageEvaluators: (() => number | null)[];
}

function prepareSharedComboRuntime(
  baseProject: Project,
  replacements: readonly ActorReplacementSpec[],
  targetRecordIds: readonly string[],
  forceCritMode: AnalysisCritMode | undefined,
  availableSets: ReadonlyMap<string, ArtifactSetDefinition>,
): PreparedSharedCombo | null {
  const replacementByActorId = new Map<string, { spec: ActorReplacementSpec; nextBuild: Build; origBuild: Build }>();
  const replacedActorsForBuffs: { actorId: string; origBuild: Build; nextBuild: Build }[] = [];

  for (const spec of replacements) {
    const actor = baseProject.candidate.actors.find(entry => entry.id === spec.actorId);
    if (!actor?.build) return null;
    const assigned = assignTheoreticalSetSlots(spec.entries, availableSets);
    if (!assigned) return null;
    const nextBuild: Build = {
      ...actor.build,
      artifacts: [],
      sets: assigned.selectedSets,
      theoreticalSetSlots: assigned.slots,
    };
    replacementByActorId.set(spec.actorId, { spec, nextBuild, origBuild: actor.build });
    replacedActorsForBuffs.push({ actorId: spec.actorId, origBuild: actor.build, nextBuild });
  }

  const comboActors = baseProject.candidate.actors.map(actor => {
    const rep = replacementByActorId.get(actor.id);
    return rep ? { ...actor, build: rep.nextBuild } : actor;
  });

  const draftProject: Project = {
    ...baseProject,
    candidate: { ...baseProject.candidate, actors: comboActors },
  };
  const syncedBuffs = syncReplacedActorSetBuffs(baseProject, draftProject, replacedActorsForBuffs);
  const comboProject: Project = syncedBuffs !== undefined
    ? { ...draftProject, buffs: syncedBuffs }
    : draftProject;

  const rawRecords = resolveTargetRecords(comboProject, targetRecordIds);
  if (!rawRecords) return null;
  const targetRecords = rawRecords.map(record => applyForcedCritMode(record, forceCritMode));

  const prepared = prepareProjectRuntime(comboProject);
  if (!prepared.ok) return null;
  const { runtime } = prepared;
  if (comboProject.actionStates?.length) {
    evaluateProjectStates(runtime, comboProject.actionStates);
    updateHitOccurrences(runtime, comboProject.timeline);
  }

  const data = compiledData(runtime.team.program);
  if (!data) return null;

  const availableInstanceIds = new Set(
    collectEffectInstances(data, runtime.context, 'target', () => true).map(instance => instance.id),
  );
  if (runtime.context.effectRevisions?.length) {
    runtime.context.effectRevisions = runtime.context.effectRevisions.filter(revision =>
      availableInstanceIds.has(revision.instanceId),
    );
  }

  const parsedContext = combatContextSchema.safeParse(runtime.context);
  if (!parsedContext.success) return null;
  runtime.context = parsedContext.data;
  const validation = validateContextDefinitions(data, runtime.context);
  if (validation.diagnostics.length) return null;

  const slotsByActorId = new Map<string, Extract<Value, { kind: 'quantity' }>[]>();
  const nextBuildByActorId = new Map<string, Build>();

  for (const [actorId, { spec, nextBuild }] of replacementByActorId.entries()) {
    const runtimeActor = runtime.context.actors.find(entry => entry.id === actorId);
    if (!runtimeActor || !runtime.builds.has(actorId)) return null;
    const statValueSlots: Extract<Value, { kind: 'quantity' }>[] = new Array(STAT_COUNT);
    const delta = spec.initialDelta;
    for (let i = 0; i < STAT_COUNT; i++) {
      const inputKey = STAT_INPUT_KEYS[i];
      const unit = STAT_UNITS[i];
      const prevFact = runtimeActor.inputs[inputKey];
      const initialVal = spec.nonArtifactStats[i] + (delta && i < delta.length ? delta[i] : 0);
      const valueObj: Extract<Value, { kind: 'quantity' }> = { kind: 'quantity', unit, value: initialVal };
      runtimeActor.inputs[inputKey] = {
        value: valueObj,
        provenance: prevFact?.provenance ?? 'derived',
        sourceRefs: prevFact?.sourceRefs ?? [],
      };
      statValueSlots[i] = valueObj;
    }
    slotsByActorId.set(actorId, statValueSlots);
    nextBuildByActorId.set(actorId, nextBuild);
  }

  const damageEvaluators: (() => number | null)[] = [];
  for (const record of targetRecords) {
    const evaluateDamage = buildHitEvaluator(runtime, data, record, validation);
    if (!evaluateDamage) return null;
    damageEvaluators.push(evaluateDamage);
  }

  return {
    runtime,
    targetRecords,
    validation,
    slotsByActorId,
    nextBuildByActorId,
    damageEvaluators,
  };
}

interface ActorPanelBinding {
  readPanel(): PanelStats;
  passesConstraints(constraints?: OptimizerStatConstraints): boolean;
}

function prepareActorPanelBinding(
  shared: PreparedSharedCombo,
  actorId: string,
  panelConstraintMode: PanelConstraintMode,
): ActorPanelBinding | null {
  const nextBuild = shared.nextBuildByActorId.get(actorId);
  const statValueSlots = shared.slotsByActorId.get(actorId);
  if (!nextBuild || !statValueSlots) return null;

  const panelAttrRefs = PANEL_STAT_KEYS.map(
    key => nextBuild.character.attributes.outputs[key] ?? { namespace: 'builtin' as const, id: `attribute.${key}` },
  );

  let panelEvaluator: PreparedBoundEvaluation | null;
  let panelActorId: string;

  if (panelConstraintMode === 'static') {
    panelEvaluator = buildStaticPanelEvaluator(nextBuild, statValueSlots);
    panelActorId = 'owner';
  } else {
    const anchorRecord = shared.targetRecords.find(record => record.actor === actorId) ?? shared.targetRecords[0];
    const { frame: panelFrame } = buildProjectFrame(
      shared.runtime,
      actorId,
      anchorRecord,
      {},
      actorId === anchorRecord.actor ? anchorRecord.damage : undefined,
      'before',
    );
    panelEvaluator = prepareBoundEvaluator(
      shared.runtime.team.program,
      shared.runtime.context,
      null,
      panelFrame,
      {
        limits: { trace: calculationBudgets.trace - 2 },
        checkAttributes: panelAttrRefs,
        excludeOffPanel: !panelFrame.hit,
        trusted: true,
      },
      shared.validation,
    );
    panelActorId = actorId;
  }

  if (!panelEvaluator) return null;
  const boundPanel = panelEvaluator;

  const readPanelAttr = (index: number): number => {
    const res = boundPanel.evaluateAttribute(panelAttrRefs[index], panelActorId);
    return res.state === 'known' && res.value.kind === 'quantity' ? res.value.value : NaN;
  };

  return {
    readPanel(): PanelStats {
      boundPanel.reset();
      return {
        hp: readPanelAttr(0),
        attack: readPanelAttr(1),
        defense: readPanelAttr(2),
        elementalMastery: readPanelAttr(3),
        energyRecharge: readPanelAttr(4),
        critRate: readPanelAttr(5),
        critDamage: readPanelAttr(6),
      };
    },
    passesConstraints(constraints?: OptimizerStatConstraints): boolean {
      if (!constraints) return true;
      const { minHp, minAttack, minDefense, minElementalMastery, minEnergyRecharge, minCritRate, minCritDamage } = constraints;
      if (
        minHp === undefined && minAttack === undefined && minDefense === undefined
        && minElementalMastery === undefined && minEnergyRecharge === undefined
        && minCritRate === undefined && minCritDamage === undefined
      ) {
        return true;
      }
      boundPanel.reset();
      if (minHp !== undefined && !(readPanelAttr(0) >= minHp)) return false;
      if (minAttack !== undefined && !(readPanelAttr(1) >= minAttack)) return false;
      if (minDefense !== undefined && !(readPanelAttr(2) >= minDefense)) return false;
      if (minElementalMastery !== undefined && !(readPanelAttr(3) >= minElementalMastery)) return false;
      if (minEnergyRecharge !== undefined && !(readPanelAttr(4) >= minEnergyRecharge)) return false;
      if (minCritRate !== undefined && !(readPanelAttr(5) >= minCritRate)) return false;
      if (minCritDamage !== undefined && !(readPanelAttr(6) >= minCritDamage)) return false;
      return true;
    },
  };
}

/**
 * Create a high-frequency artifact evaluator bound to a timeline project, target actor, and one or more damage records.
 * Pre-compiles set combinations into reusable trace-free evaluators for branch-and-bound optimization.
 */
export function createFastArtifactEvaluator(options: FastArtifactEvaluatorOptions): FastEvaluatorHandle | null {
  const parsed = projectSchema.safeParse(options.project);
  if (!parsed.success) return null;
  const baseProject = parsed.data;

  const targetRecordIds = resolveTargetRecordIds(options.recordId, options.recordIds);
  const baseRecords = resolveTargetRecords(baseProject, targetRecordIds);
  if (!baseRecords) return null;

  const actorEntry = baseProject.candidate.actors.find(actor => actor.id === options.actorId);
  if (!actorEntry?.build) return null;
  const nonArtifactStats = computeNonArtifactStats(actorEntry.build);
  if (!nonArtifactStats) return null;

  const overrideSpecs: ActorReplacementSpec[] = [];
  if (options.actorOverrides) {
    for (const [overrideActorId, override] of Object.entries(options.actorOverrides)) {
      if (overrideActorId === options.actorId) continue;
      const teammate = baseProject.candidate.actors.find(actor => actor.id === overrideActorId);
      if (!teammate?.build) return null;
      const teammateNonArt = computeNonArtifactStats(teammate.build);
      if (!teammateNonArt) return null;
      const normalized = normalizeSetCounts(override.setCounts);
      if (!normalized) return null;
      overrideSpecs.push({
        actorId: overrideActorId,
        entries: normalized.entries,
        nonArtifactStats: teammateNonArt,
        initialDelta: override.statTotals,
      });
    }
  }

  const availableSets = collectAvailableSets(baseProject, options.candidateSets);
  const availableSetIds = new Set(availableSets.keys());
  const hasNonMonotonicWarning = detectNonMonotonicWarning(baseProject, options.candidateSets, baseRecords);
  const panelConstraintMode: PanelConstraintMode = options.panelConstraintMode ?? 'hit';
  const comboCache = new Map<string, SetComboEvaluator | null>();

  const prepareSetCombo = (setCounts: Readonly<Record<string, number>>): SetComboEvaluator | null => {
    const normalized = normalizeSetCounts(setCounts);
    if (!normalized) return null;
    if (comboCache.has(normalized.key)) return comboCache.get(normalized.key)!;

    const replacements: ActorReplacementSpec[] = [
      { actorId: options.actorId, entries: normalized.entries, nonArtifactStats },
      ...overrideSpecs,
    ];
    const shared = prepareSharedComboRuntime(
      baseProject,
      replacements,
      targetRecordIds,
      options.forceCritMode,
      availableSets,
    );
    if (!shared) {
      comboCache.set(normalized.key, null);
      return null;
    }

    const panelBinding = prepareActorPanelBinding(shared, options.actorId, panelConstraintMode);
    const statValueSlots = shared.slotsByActorId.get(options.actorId);
    if (!panelBinding || !statValueSlots) {
      comboCache.set(normalized.key, null);
      return null;
    }

    const reusablePieceStats = new Float64Array(STAT_COUNT);
    const damageEvaluators = shared.damageEvaluators;

    const injectStats = (statTotals: Float64Array): void => {
      const len = statTotals.length;
      for (let i = 0; i < STAT_COUNT; i++) {
        statValueSlots[i].value = nonArtifactStats[i] + (i < len ? statTotals[i] : 0);
      }
    };

    const evaluateStats = (statTotals: Float64Array, constraints?: OptimizerStatConstraints): { pass: boolean; score: number } => {
      injectStats(statTotals);
      if (!panelBinding.passesConstraints(constraints)) return { pass: false, score: 0 };
      let totalScore = 0;
      for (let i = 0; i < damageEvaluators.length; i++) {
        const score = damageEvaluators[i]();
        if (score === null || !Number.isFinite(score)) return { pass: false, score: 0 };
        totalScore += score;
      }
      if (!Number.isFinite(totalScore)) return { pass: false, score: 0 };
      return { pass: true, score: totalScore };
    };

    const evaluator: SetComboEvaluator = {
      evaluateStats,
      evaluatePieces(pieces: readonly FastArtifactPiece[], constraints?: OptimizerStatConstraints): { pass: boolean; score: number } {
        accumulatePieces(pieces, reusablePieceStats);
        return evaluateStats(reusablePieceStats, constraints);
      },
      readPanel(statTotals: Float64Array): PanelStats {
        injectStats(statTotals);
        return panelBinding.readPanel();
      },
    };

    comboCache.set(normalized.key, evaluator);
    return evaluator;
  };

  return {
    prepareSetCombo,
    statKeys,
    nonArtifactStats,
    availableSetIds,
    hasNonMonotonicWarning,
  };
}

/**
 * Create a high-frequency multi-actor artifact evaluator sharing a single compiled ProjectRuntime.
 * Evaluates simultaneous artifact changes across participating team members to capture exact cross-actor synergy.
 */
export function createFastTeamArtifactEvaluator(options: FastTeamArtifactEvaluatorOptions): FastTeamEvaluatorHandle | null {
  const parsed = projectSchema.safeParse(options.project);
  if (!parsed.success) return null;
  const baseProject = parsed.data;

  const actorIds = [...new Set(options.actorIds)];
  if (!actorIds.length) return null;

  const targetRecordIds = resolveTargetRecordIds(undefined, options.recordIds);
  const baseRecords = resolveTargetRecords(baseProject, targetRecordIds);
  if (!baseRecords) return null;

  const nonArtifactStatsByActor: Record<string, Float64Array> = {};
  const nonArtifactList: Float64Array[] = [];
  for (const actorId of actorIds) {
    const actorEntry = baseProject.candidate.actors.find(actor => actor.id === actorId);
    if (!actorEntry?.build) return null;
    const stats = computeNonArtifactStats(actorEntry.build);
    if (!stats) return null;
    nonArtifactStatsByActor[actorId] = stats;
    nonArtifactList.push(stats);
  }

  const availableSets = collectAvailableSets(baseProject, options.candidateSets);
  const availableSetIds = new Set(availableSets.keys());
  const hasNonMonotonicWarning = detectNonMonotonicWarning(baseProject, options.candidateSets, baseRecords);
  const panelConstraintMode: PanelConstraintMode = options.panelConstraintMode ?? 'static';
  const comboCache = new Map<string, TeamComboEvaluator | null>();

  const prepareTeamSetCombos = (
    setCountsByActor: Readonly<Record<string, Readonly<Record<string, number>>>>,
  ): TeamComboEvaluator | null => {
    const replacements: ActorReplacementSpec[] = [];
    const keyParts: string[] = [];

    for (let a = 0; a < actorIds.length; a++) {
      const actorId = actorIds[a];
      const normalized = normalizeSetCounts(setCountsByActor[actorId] ?? {});
      if (!normalized) return null;
      keyParts.push(`${actorId}=${normalized.key}`);
      replacements.push({
        actorId,
        entries: normalized.entries,
        nonArtifactStats: nonArtifactList[a],
      });
    }

    const comboKey = keyParts.join(';;');
    if (comboCache.has(comboKey)) return comboCache.get(comboKey)!;

    const shared = prepareSharedComboRuntime(
      baseProject,
      replacements,
      targetRecordIds,
      options.forceCritMode,
      availableSets,
    );
    if (!shared) {
      comboCache.set(comboKey, null);
      return null;
    }

    const slotsPerActor: Extract<Value, { kind: 'quantity' }>[][] = [];
    const panelsPerActor: ActorPanelBinding[] = [];
    for (let a = 0; a < actorIds.length; a++) {
      const actorId = actorIds[a];
      const slots = shared.slotsByActorId.get(actorId);
      const panelBinding = prepareActorPanelBinding(shared, actorId, panelConstraintMode);
      if (!slots || !panelBinding) {
        comboCache.set(comboKey, null);
        return null;
      }
      slotsPerActor.push(slots);
      panelsPerActor.push(panelBinding);
    }

    const damageEvaluators = shared.damageEvaluators;
    const reusableBuffers = actorIds.map(() => new Float64Array(STAT_COUNT));

    const injectActorStats = (actorIndex: number, statTotals: Float64Array): void => {
      const slots = slotsPerActor[actorIndex];
      const base = nonArtifactList[actorIndex];
      const len = statTotals.length;
      for (let i = 0; i < STAT_COUNT; i++) {
        slots[i].value = base[i] + (i < len ? statTotals[i] : 0);
      }
    };

    const evaluateTeamStats = (
      statsByActor: readonly Float64Array[],
      constraintsByActor?: readonly (OptimizerStatConstraints | undefined)[],
    ): { pass: boolean; score: number } => {
      if (statsByActor.length !== actorIds.length) return { pass: false, score: 0 };
      for (let a = 0; a < actorIds.length; a++) {
        injectActorStats(a, statsByActor[a]);
      }
      if (constraintsByActor) {
        for (let a = 0; a < actorIds.length; a++) {
          if (!panelsPerActor[a].passesConstraints(constraintsByActor[a])) {
            return { pass: false, score: 0 };
          }
        }
      }
      let totalScore = 0;
      for (let i = 0; i < damageEvaluators.length; i++) {
        const score = damageEvaluators[i]();
        if (score === null || !Number.isFinite(score)) return { pass: false, score: 0 };
        totalScore += score;
      }
      if (!Number.isFinite(totalScore)) return { pass: false, score: 0 };
      return { pass: true, score: totalScore };
    };

    const evaluator: TeamComboEvaluator = {
      actorIds,
      evaluateTeamStats,
      evaluateTeamPieces(
        piecesByActor: readonly (readonly FastArtifactPiece[])[],
        constraintsByActor?: readonly (OptimizerStatConstraints | undefined)[],
      ): { pass: boolean; score: number } {
        if (piecesByActor.length !== actorIds.length) return { pass: false, score: 0 };
        for (let a = 0; a < actorIds.length; a++) {
          accumulatePieces(piecesByActor[a], reusableBuffers[a]);
        }
        return evaluateTeamStats(reusableBuffers, constraintsByActor);
      },
      readActorPanel(actorIndex: number, statTotals: Float64Array): PanelStats {
        if (!Number.isInteger(actorIndex) || actorIndex < 0 || actorIndex >= actorIds.length) {
          throw new RangeError(`actorIndex ${actorIndex} out of bounds [0, ${actorIds.length})`);
        }
        injectActorStats(actorIndex, statTotals);
        return panelsPerActor[actorIndex].readPanel();
      },
      readTeamPanels(statsByActor: readonly Float64Array[]): PanelStats[] {
        for (let a = 0; a < actorIds.length; a++) {
          if (statsByActor[a]) injectActorStats(a, statsByActor[a]);
        }
        return panelsPerActor.map(binding => binding.readPanel());
      },
    };

    comboCache.set(comboKey, evaluator);
    return evaluator;
  };

  return {
    prepareTeamSetCombos,
    actorIds,
    statKeys,
    nonArtifactStatsByActor,
    availableSetIds,
    hasNonMonotonicWarning,
  };
}

export {
  applyForcedCritMode,
  type AnalysisCritMode,
  type FastActorStatOverride,
  type FastArtifactEvaluatorOptions,
  type FastArtifactPiece,
  type FastEvaluatorHandle,
  type FastTeamArtifactEvaluatorOptions,
  type FastTeamEvaluatorHandle,
  type OptimizerSetConstraint,
  type OptimizerStatConstraints,
  type PanelConstraintMode,
  type PanelStats,
  type SetComboEvaluator,
  type TeamComboEvaluator,
} from './hit-evaluator';
