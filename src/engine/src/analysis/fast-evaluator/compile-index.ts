import {
  DEFAULT_COMBAT_BASELINE,
  buildSetCounts,
  combatContextSchema,
  definitionKey,
  findBuildHit,
  hitEventFactIssues,
  isTransformative,
  statKeys,
  subjectFacts,
  type ArtifactSetDefinition,
  type AttributePanel,
  type BoundFormula,
  type Build,
  type CalculationBinding,
  type CalculationBundle,
  type CalculationFact,
  type CombatConditions,
  type CombatFrame,
  type EffectDefinition,
  type FormulaDefinition,
  type Project,
  type QuantityUnit,
  type StatKey,
  type TimelineBuff,
  type Value,
} from '@leyline/schema';
import { authoredHit, ordinaryHitInvocation } from '@leyline/schema/hit-bindings';
import { onFieldActor } from '../../calculation/build/build-context';
import { calculationBudgets, compiledData, type CompiledData } from '../../calculation/core/compile';
import {
  prepareProjectRuntime,
  resolveSnapshotCaptures,
  type ProjectRuntime,
} from '../../calculation/project/project';
import { reactionOccurrence } from '../../calculation/project/project-reaction';
import { evaluateSceneHit } from '../../calculation/project/project-scene-hit';
import { evaluateBoundAggregate } from '../../calculation/runtime/bound-aggregate';
import {
  evaluateCombatBindings,
  prepareBoundEvaluator,
  type PreparedBoundEvaluation,
} from '../../calculation/runtime/context';
import { validateContextDefinitions } from '../../calculation/runtime/context-validation';
import { effectUnlocked } from '../../calculation/runtime/effects';
import { resolveCombatHitElement } from '../../calculation/runtime/party-infusion';
import { spawnBuffsForRecords } from '../../timeline/buff-spawner';
import type { AnalysisCritMode } from '../damage';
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

function conditionsFacts(conditions: CombatConditions = {}): Record<string, CalculationFact> {
  const result: Record<string, CalculationFact> = {};
  for (const [key, value] of Object.entries(conditions)) {
    if (value === undefined) continue;
    result[key] = {
      value: value === null
        ? null
        : typeof value === 'boolean'
          ? { kind: 'boolean', value }
          : { kind: 'quantity', unit: 'scalar', value },
      provenance: 'explicit',
      sourceRefs: [],
    };
  }
  return result;
}

function emptyPanel(): AttributePanel {
  return {
    status: 'complete',
    stats: Object.fromEntries(statKeys.map(key => [key, null])) as AttributePanel['stats'],
    contributions: [],
    categoryModifiers: [],
    diagnostics: [],
    issues: [],
  };
}

export function expandProject(project: Project): Project {
  return project;
}

export function applyForcedCritMode(record: RecordEntry, mode: AnalysisCritMode | undefined): RecordEntry {
  if (!mode) return record;
  if (record.damage) {
    if (record.damage.crit === mode) return record;
    return {
      ...record,
      damage: {
        ...record.damage,
        crit: mode,
      },
    };
  }
  if (record.reactionEvent) {
    const reaction = record.reactionEvent;
    if (mode === 'expected' && reaction.jointCrit && reaction.contributors.every(owner => owner.crit === 'expected')) {
      return record;
    }
    if (!reaction.jointCrit && reaction.contributors.every(owner => owner.crit === mode)) return record;
    return {
      ...record,
      reactionEvent: {
        ...reaction,
        jointCrit: undefined,
        contributors: reaction.contributors.map(owner => ({ ...owner, crit: mode })),
      },
    };
  }
  return record;
}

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

  const frame = buildCombatFrame(runtime, 'owner', queryRecord, {}, undefined, 'before');
  const panelAttrRefs = PANEL_STAT_KEYS.map(
    key => build.character.attributes.outputs[key] ?? { namespace: 'builtin' as const, id: `attribute.${key}` },
  );
  return prepareBoundEvaluator(
    runtime.team.program,
    runtime.context,
    null,
    frame,
    { limits: { trace: calculationBudgets.trace - 2 }, checkAttributes: panelAttrRefs },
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
    const nextKeys = collectActiveSetBuffKeys(nextBuild);
    const staleKeys = new Set<string>();
    for (const key of oldKeys) {
      if (!nextKeys.has(key)) staleKeys.add(key);
    }
    if (staleKeys.size) removeByActor.set(actorId, staleKeys);
    if (nextKeys.size) activeByActor.set(actorId, nextKeys);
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

function checkHitOutcome(record: RecordEntry): 'proceed' | 'zero' | 'unknown' {
  if (!record.damage) return 'proceed';
  const eventFacts = { ...record.facts, ...subjectFacts(record.damage.facts, { kind: 'event' }) };
  const hitCount = eventFacts.targetsHit?.value;
  const damaged = eventFacts.targetsDamaged?.value;
  const zero = (hitCount?.kind === 'quantity' && hitCount.value === 0)
    || (damaged?.kind === 'quantity' && damaged.value === 0);
  if (zero) return 'zero';
  const unknown = (eventFacts.targetsHit && hitCount === null && !(damaged?.kind === 'quantity' && damaged.value > 0))
    || (eventFacts.targetsDamaged && damaged === null);
  return unknown ? 'unknown' : 'proceed';
}

export function buildCombatFrame(
  runtime: ProjectRuntime,
  actorId: string,
  record: RecordEntry,
  conditions: CombatConditions = {},
  query = record.damage,
  phase: CombatFrame['phase'] = 'before',
): CombatFrame {
  const build = runtime.builds.get(actorId);
  const source = record.actor === actorId ? undefined : findBuildHit(runtime.builds.get(record.actor), query?.hit);
  const selected = findBuildHit(build, query?.hit) ?? (source?.hit.coordinated ? source : undefined);
  const skill = selected?.talent;
  const hit = selected?.hit;
  const dealer = hit?.coordinated ? runtime.context.events.find(event => event.id === record.id)?.actorId : undefined;
  const dealerElement = dealer ? runtime.builds.get(dealer)?.character.identity.element : undefined;
  const rows = query?.facts ?? record.reactionEvent?.facts ?? [];
  const factOverrides: CombatFrame['factOverrides'] = rows.flatMap(row =>
    row.subject.kind === 'event' ? [] : [{ subject: row.subject, facts: { ...row.values } }],
  );
  const current = factOverrides.find(entry => entry.subject.kind === 'actor' && entry.subject.id === actorId);
  const inherited = conditionsFacts(conditions);
  if (current) current.facts = { ...inherited, ...current.facts };
  else factOverrides.push({ subject: { kind: 'actor', id: actorId }, facts: inherited });

  const captureSlots = hit ? [...hit.base.captures, ...Object.values(hit.damage).flatMap(branch => branch.captures)] : [];
  const captures: CombatFrame['captures'] = Object.fromEntries(
    captureSlots.flatMap(slot =>
      record.damage?.capture?.recordId && record.damage.capture.phase
        ? [[slot.id, { eventId: record.damage.capture.recordId, phase: record.damage.capture.phase }]]
        : [],
    ),
  );
  let sourceEventId: string | null = record.damage?.capture?.recordId ?? null;
  if (hit) {
    sourceEventId = resolveSnapshotCaptures(hit, actorId, runtime.context, record, captures).sourceEventId;
  }
  const facts = { ...subjectFacts(rows, { kind: 'event' }) };

  const frame: CombatFrame = {
    ownerId: actorId,
    recipientId: actorId,
    contributorId: null,
    targetId: 'target',
    eventId: record.id,
    sourceEventId,
    phase,
    facts,
    actorFacts: {},
    captures,
    applications: (record.damage?.effectApplications ?? record.reactionEvent?.effectApplications ?? [])
      .filter(application => !runtime.projectApplications.has(application.instanceId)),
    factOverrides,
    hit: null,
  };

  if (hit) {
    const owner = runtime.builds.get(record.actor)?.character;
    const selector = authoredHit(owner?.metadata, skill?.id, hit.id)?.family;
    const family = typeof selector === 'string' ? selector : Object.keys(hit.damage)[0] ?? 'ordinary';
    frame.hit = {
      skillId: skill?.id ?? null,
      hitId: hit.id,
      category: hit.category,
      element: dealerElement ?? resolveCombatHitElement(
        runtime.team.program,
        runtime.context,
        frame,
        hit,
        family,
        skill?.category === 'normal',
        build,
        runtime.builds.values(),
      ).element,
      family,
      origin: hit.origin,
      reactionId: query?.reaction && query.reaction !== 'none' && query.reaction.trigger ? query.reaction.type : null,
    };
  } else if (record.reactionEvent) {
    frame.hit = {
      skillId: null,
      hitId: null,
      category: null,
      element: record.reactionEvent.element,
      origin: 'reaction',
      family: isTransformative(record.reactionEvent.family) ? 'transformative' : record.reactionEvent.family,
      reactionId: record.reactionEvent.family,
    };
  }
  return frame;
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
    } else if (t.id === 'attribute-conversion' && t.conditionalRate) {
      if (bindingDependsOnAttribute(binding.inputs[t.conditionalRate.input])
        && ['lt', 'lte', 'eq'].includes(t.conditionalRate.relation)) return true;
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

export function buildScoreEvaluator(
  runtime: ProjectRuntime,
  data: CompiledData,
  record: RecordEntry,
  conditions: CombatConditions,
  validation: ReturnType<typeof validateContextDefinitions>,
): (() => number | null) | null {
  if (record.sceneHit) {
    const sceneHit = record.sceneHit;
    const timeMs = record.timeMs;
    const panel = emptyPanel();
    const fixed = evaluateSceneHit(runtime.sceneEffects, sceneHit, timeMs, panel).value;
    if (fixed === null || !Number.isFinite(fixed)) return null;
    return () => fixed;
  }

  const outcome = checkHitOutcome(record);
  if (outcome === 'zero') return () => 0;
  if (outcome === 'unknown') return null;

  if (record.reactionEvent) {
    const family = record.reactionEvent.family;
    const supported = isTransformative(family)
      ? data.attributes.has(definitionKey({ namespace: 'builtin', id: `attribute.reaction.${family}.coefficient` }))
      : data.aggregates.has(definitionKey({ namespace: 'builtin', id: family }));
    if (!supported) return null;
    const output = reactionOccurrence(
      record.id,
      record.reactionEvent,
      id => buildCombatFrame(runtime, id, record, id === record.actor ? conditions : {}),
      id => data.attributes.has(definitionKey({ namespace: 'builtin', id: `attribute.${id}` })),
    );
    const computation = output.computation;
    if (computation.kind === 'formula') {
      const preparedEval = prepareBoundEvaluator(
        runtime.team.program,
        runtime.context,
        computation.invocation,
        computation.frame,
        { limits: { trace: calculationBudgets.trace - 2 } },
        validation,
      );
      if (!preparedEval) return null;
      return () => {
        const total = preparedEval.evaluateFormula();
        return total.state === 'known' && total.value.kind === 'quantity' ? total.value.value : null;
      };
    }
    if (computation.kind === 'bound-aggregate') {
      return () => {
        const result = evaluateBoundAggregate(
          runtime.team.program,
          runtime.context,
          computation.request,
          { limits: { trace: calculationBudgets.trace - 2 } },
        );
        return result.value.state === 'known' && result.value.value.kind === 'quantity'
          ? result.value.value.value
          : null;
      };
    }
    return null;
  }

  const damage = record.damage;
  const build = runtime.builds.get(record.actor);
  if (!damage || !build) return null;

  const selected = findBuildHit(build, damage.hit);
  const skill = selected?.talent;
  const hit = selected?.hit;
  if (!hit) return null;

  if (hit.snapshot?.sourceKind && damage.capture?.recordId) {
    const source = runtime.context.events.find(event => event.id === damage.capture!.recordId);
    const allowed = source && (hit.snapshot.sourceKind === 'capture-only'
      ? source.kind === 'capture'
      : source.kind === 'capture' || source.kind === 'action');
    if (!allowed || source?.occurred === false || source?.occurred === null) return null;
  }
  if (damage.hitOrdinal !== undefined && damage.hitOrdinal > (hit.selection?.repetitions ?? 0)) return null;
  if (skill?.noIndependentDamage && hit.origin !== 'triggered') return null;
  const triggerPending = damage.reaction !== null && damage.reaction !== 'none' && damage.reaction.trigger === null;
  if (triggerPending) return null;

  const frame = buildCombatFrame(runtime, record.actor, record, conditions);
  const { ownerId: _ownerId, recipientId: _recipientId, contributorId: _contributorId, hit: _metadata, ...requestFrame } = frame;
  const reactionMode = damage.reaction === null ? null : damage.reaction === 'none' ? 'none' : damage.reaction.type;
  if (Object.hasOwn(requestFrame.facts, 'critMode') || Object.hasOwn(requestFrame.facts, 'reactionMode')) return null;
  if (hit.reactions === false && reactionMode && reactionMode !== 'none') return null;
  if (hitEventFactIssues(selected.entity, skill, requestFrame.facts, build.constellation, runtime.builds.values()).length) return null;

  const declaration = authoredHit(build.character.metadata, skill?.id, hit.id);
  const family = declaration?.family;
  const selectedFamily = typeof family === 'string' ? family : !skill ? Object.keys(hit.damage)[0] : 'ordinary';
  let missingBranch: string | undefined;
  const observedFrame: CombatFrame = {
    ...requestFrame,
    ownerId: record.actor,
    recipientId: record.actor,
    contributorId: null,
    hit: null,
  };
  const dealer = hit.coordinated ? onFieldActor(runtime.team, runtime.context, requestFrame) : undefined;
  if (hit.coordinated && !dealer?.identity) {
    const ready = (requestFrame.facts[hit.coordinated.readyFact]
      ?? runtime.context.events.find(event => event.id === requestFrame.eventId)?.facts[hit.coordinated.readyFact])?.value;
    if (!(ready?.kind === 'boolean' && !ready.value)) missingBranch = 'onField';
  }
  const selection = resolveCombatHitElement(
    runtime.team.program,
    runtime.context,
    observedFrame,
    hit,
    selectedFamily,
    skill?.category === 'normal',
    build,
    runtime.builds.values(),
  );
  missingBranch ??= selection.missingInfusion;
  if (selection.missing) {
    const predicate = hit.damage.ordinary?.predicate;
    const gate = predicate && evaluateCombatBindings(
      runtime.team.program,
      runtime.context,
      { gate: predicate },
      observedFrame,
    ).outputs.gate;
    if (!(gate?.state === 'known' && gate.value.kind === 'boolean' && !gate.value.value)) {
      missingBranch = selection.missing;
    }
  }
  const output = !missingBranch ? hit.damage[selectedFamily] : undefined;
  if (!output || !data.damageFamilies.includes(selectedFamily)) return null;

  const element = dealer?.identity?.element ?? selection.element;
  const invocation = selectedFamily === 'ordinary' && element !== hit.element
    ? ordinaryHitInvocation({ ...hit, element }, output.predicate)
    : output;
  const dealingActor = dealer?.id ?? record.actor;
  let evalContext = runtime.context;
  if (hit.coordinated && dealer && dealer.id !== record.actor) {
    const currentEvent = evalContext.events.find(entry => entry.id === requestFrame.eventId);
    if (currentEvent && currentEvent.actorId !== dealer.id && (currentEvent.actorId === record.actor || currentEvent.actorId === null)) {
      evalContext = {
        ...evalContext,
        events: evalContext.events.map(entry =>
          entry.id === requestFrame.eventId ? { ...entry, actorId: dealer.id } : entry,
        ),
      };
    }
  }

  const critFact: CalculationFact = hit.critical === 'always'
    ? { value: { kind: 'enum', value: 'critical' }, provenance: 'derived', sourceRefs: hit.sources }
    : damage.crit === null
      ? { value: { kind: 'enum', value: 'expected' }, provenance: 'preset', sourceRefs: [] }
      : { value: { kind: 'enum', value: damage.crit }, provenance: 'explicit', sourceRefs: [] };
  const reactionFact: CalculationFact = reactionMode === null
    ? { value: { kind: 'enum', value: 'none' }, provenance: 'preset', sourceRefs: [] }
    : { value: { kind: 'enum', value: reactionMode }, provenance: 'explicit', sourceRefs: [] };

  const resolvedFrame: CombatFrame = {
    ...requestFrame,
    ownerId: dealingActor,
    recipientId: dealingActor,
    contributorId: hit.coordinated ? record.actor : null,
    facts: {
      ...requestFrame.facts,
      critMode: critFact,
      reactionMode: reactionFact,
    },
    hit: {
      skillId: skill?.id ?? null,
      hitId: hit.id,
      element,
      category: hit.category,
      family: selectedFamily,
      origin: hit.origin,
      reactionId: reactionMode && reactionMode !== 'none' ? reactionMode : null,
    },
  };

  const event = evalContext.events.find(entry => entry.id === resolvedFrame.eventId);
  if (
    !event
    || (event.targetIds !== null && !event.targetIds.includes(resolvedFrame.targetId))
    || (event.actorId !== null && event.actorId !== dealingActor)
    || (event.reactionId !== undefined && event.reactionId !== resolvedFrame.hit?.reactionId)
    || (resolvedFrame.hit?.origin !== 'reaction' && (
      (event.skillId !== undefined && event.skillId !== resolvedFrame.hit?.skillId)
      || (event.hitId !== undefined && event.hitId !== resolvedFrame.hit?.hitId)
      || (event.category !== undefined && event.category !== resolvedFrame.hit?.category)
    ))
  ) {
    return null;
  }

  const preparedEval = prepareBoundEvaluator(
    runtime.team.program,
    evalContext,
    invocation,
    resolvedFrame,
    { limits: { trace: calculationBudgets.trace - 2 } },
    validation,
  );
  if (!preparedEval) return null;

  return () => {
    const total = preparedEval.evaluateFormula();
    return total.state === 'known' && total.value.kind === 'quantity' ? total.value.value : null;
  };
}
