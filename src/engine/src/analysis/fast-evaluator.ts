import {
  APP_VERSION,
  combatContextSchema,
  definitionKey,
  findBuildHit,
  hitEventFactIssues,
  isTransformative,
  projectSchema,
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
  type Value,
} from '@leyline/schema';
import { authoredHit, ordinaryHitInvocation } from '@leyline/schema/hit-bindings';
import { onFieldActor } from '../calculation/build/build-context';
import { calculationBudgets, compiledData, type CompiledData } from '../calculation/core/compile';
import { accumulateHealingHits } from '../calculation/project/accumulated-hits';
import { expandCastExits, resolveCombatChanges } from '../calculation/project/combat-changes';
import { resolveTriggeredHits } from '../calculation/project/coordinated-hits';
import {
  evaluateProjectStates,
  prepareProjectRuntime,
  resolveSnapshotCaptures,
  updateHitOccurrences,
  type ProjectRuntime,
} from '../calculation/project/project';
import { reactionOccurrence } from '../calculation/project/project-reaction';
import { evaluateSceneHit } from '../calculation/project/project-scene-hit';
import { resolveSummons } from '../calculation/project/summons';
import { resolveTalentHealing } from '../calculation/project/talent-healing';
import { evaluateBoundAggregate } from '../calculation/runtime/bound-aggregate';
import {
  evaluateCombatBindings,
  prepareBoundEvaluator,
  type PreparedBoundEvaluation,
} from '../calculation/runtime/context';
import { validateContextDefinitions } from '../calculation/runtime/context-validation';
import { collectEffectInstances } from '../calculation/runtime/effects';
import { resolveCombatHitElement } from '../calculation/runtime/party-infusion';
import { createCombatStateReader } from '../timeline/combat-state';

type ArtifactSlot = Build['artifacts'][number]['slot'];
type RecordEntry = Project['timeline'][number];

export interface FastArtifactPiece {
  id: string;
  setId: string;
  slot: ArtifactSlot;
  mainStat: StatKey;
  mainValue: number;
  substats: readonly { stat: StatKey; value: number }[];
}

export interface OptimizerStatConstraints {
  minHp?: number;
  minAttack?: number;
  minDefense?: number;
  minElementalMastery?: number;
  minEnergyRecharge?: number;
  minCritRate?: number;
  minCritDamage?: number;
}

export interface SetComboEvaluator {
  evaluateStats(statTotals: Float64Array, constraints?: OptimizerStatConstraints): { pass: boolean; score: number };
  evaluatePieces(pieces: readonly FastArtifactPiece[], constraints?: OptimizerStatConstraints): { pass: boolean; score: number };
  readPanel(statTotals: Float64Array): {
    hp: number;
    attack: number;
    defense: number;
    elementalMastery: number;
    energyRecharge: number;
    critRate: number;
    critDamage: number;
  };
}

export interface FastEvaluatorHandle {
  prepareSetCombo(setCounts: Readonly<Record<string, number>>): SetComboEvaluator | null;
  statKeys: readonly StatKey[];
  nonArtifactStats: Float64Array;
  hasNonMonotonicWarning: boolean;
}

const STAT_COUNT = statKeys.length;
const STAT_INDEX_MAP = Object.fromEntries(statKeys.map((key, index) => [key, index])) as Record<StatKey, number>;
const STAT_INPUT_KEYS: readonly string[] = statKeys.map(stat =>
  stat === 'hp' ? 'flatHp' : stat === 'attack' ? 'flatAttack' : stat === 'defense' ? 'flatDefense' : stat,
);
const STAT_UNITS: readonly QuantityUnit[] = statKeys.map(stat =>
  stat === 'hp' || stat === 'attack' || stat === 'defense' || stat === 'elementalMastery' ? stat : 'scalar',
);
const PANEL_STAT_KEYS = ['hp', 'attack', 'defense', 'elementalMastery', 'energyRecharge', 'critRate', 'critDamage'] as const;
const ARTIFACT_SLOTS: readonly ArtifactSlot[] = ['flower', 'plume', 'sands', 'goblet', 'circlet'];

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

function expandProject(project: Project): Project {
  const summons = resolveSummons(expandCastExits(project));
  const healing = resolveTalentHealing(summons.project);
  const triggered = resolveTriggeredHits(accumulateHealingHits(healing.project));
  return triggered.project;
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

function buildCombatFrame(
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
  if (runtime.context.defaultResolution && hit) {
    sourceEventId = resolveSnapshotCaptures(hit, actorId, runtime.context, record, captures).sourceEventId;
  }
  const facts = { ...subjectFacts(rows, { kind: 'event' }) };
  const counter = skill?.castWindow?.hitCounter;
  if (counter && hit && counter.hits.includes(hit.id) && !facts[counter.input]) {
    const state = runtime.context.events.find(event => event.id === record.id)?.derivedStates?.before[actorId];
    if (state?.[skill!.castWindow!.fact]?.value?.value === true && state[counter.input]) {
      facts[counter.input] = state[counter.input];
    }
  }
  const contact = [skill?.castWindow?.contact, skill?.castWindow?.followUp].find(rule => rule && rule.hit === hit?.id);
  if (contact) {
    const ready = runtime.context.events.find(event => event.id === record.id)?.facts[contact.ready];
    if (ready?.provenance === 'derived' && (!facts[contact.ready] || ready.value?.value !== true)) {
      facts[contact.ready] = ready;
    }
  }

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

function detectNonMonotonicWarning(
  project: Project,
  candidateSets: readonly ArtifactSetDefinition[],
  record?: RecordEntry,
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

  if (record?.damage) {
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

function buildScoreEvaluator(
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
  if (hit.coordinated && dealer && dealer.id !== record.actor) {
    const event = runtime.context.events.find(entry => entry.id === requestFrame.eventId && entry.actorId === record.actor);
    if (event) event.actorId = dealer.id;
  }

  const resolvedFrame: CombatFrame = {
    ...requestFrame,
    ownerId: dealingActor,
    recipientId: dealingActor,
    contributorId: hit.coordinated ? record.actor : null,
    facts: {
      ...requestFrame.facts,
      critMode: hit.critical === 'always'
        ? { value: { kind: 'enum', value: 'critical' }, provenance: 'derived', sourceRefs: hit.sources }
        : { value: damage.crit === null ? null : { kind: 'enum', value: damage.crit }, provenance: 'explicit', sourceRefs: [] },
      reactionMode: {
        value: reactionMode === null ? null : { kind: 'enum', value: reactionMode },
        provenance: 'explicit',
        sourceRefs: [],
      },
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

  const event = runtime.context.events.find(entry => entry.id === resolvedFrame.eventId);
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
    runtime.context,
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

/**
 * Create a high-frequency artifact evaluator bound to a timeline project, target actor, and damage record.
 * Pre-compiles set combinations into reusable trace-free evaluators for branch-and-bound optimization.
 */
export function createFastArtifactEvaluator(options: {
  project: Project;
  actorId: string;
  recordId: string;
  candidateSets: readonly ArtifactSetDefinition[];
}): FastEvaluatorHandle | null {
  const parsed = projectSchema.safeParse(options.project);
  if (!parsed.success) return null;
  const baseProject = parsed.data;

  const actorIndex = baseProject.candidate.actors.findIndex(actor => actor.id === options.actorId);
  if (actorIndex < 0) return null;
  const origBuild = baseProject.candidate.actors[actorIndex].build;
  if (!origBuild) return null;

  const baseExpanded = expandProject(baseProject);
  const baseRecord = baseExpanded.timeline.find(entry => entry.id === options.recordId);
  if (!baseRecord || baseRecord.kind !== 'damage') return null;
  if (baseRecord.definition) {
    const baseDefinition = baseExpanded.definitions.find(entry => entry.id === baseRecord.definition);
    if (!baseDefinition?.damage || baseDefinition.support?.supported === false) return null;
    if (!baseRecord.sceneHit && !baseRecord.reactionEvent && !baseDefinition.nodes.some(node => node.op === 'game-damage')) {
      return null;
    }
  } else if (!baseRecord.damage && !baseRecord.sceneHit && !baseRecord.reactionEvent) {
    return null;
  }

  const promotion = origBuild.character.progression.promotion[origBuild.ascension];
  if (!promotion) return null;
  const nonArtifactStats = new Float64Array(STAT_COUNT);
  nonArtifactStats[STAT_INDEX_MAP.critRate] += origBuild.character.attributes.base.critRate;
  nonArtifactStats[STAT_INDEX_MAP.critDamage] += origBuild.character.attributes.base.critDamage;
  nonArtifactStats[STAT_INDEX_MAP.energyRecharge] += 1;
  if (origBuild.character.attributes.base.elementalMastery) {
    nonArtifactStats[STAT_INDEX_MAP.elementalMastery] += origBuild.character.attributes.base.elementalMastery;
  }
  nonArtifactStats[STAT_INDEX_MAP[origBuild.character.attributes.specialized]] += promotion.specialized;
  if (origBuild.weapon) {
    const curveVal = origBuild.weapon.statCurve[origBuild.weaponLevel];
    if (curveVal === undefined || !Number.isFinite(curveVal)) return null;
    nonArtifactStats[STAT_INDEX_MAP[origBuild.weapon.stat]] += origBuild.weapon.baseStat * curveVal;
  }
  for (let i = 0; i < STAT_COUNT; i++) {
    if (!Number.isFinite(nonArtifactStats[i])) return null;
  }

  const availableSets = new Map<string, ArtifactSetDefinition>();
  for (const set of origBuild.sets) availableSets.set(set.id, set);
  for (const set of options.candidateSets) availableSets.set(set.id, set);

  const hasNonMonotonicWarning = detectNonMonotonicWarning(baseExpanded, options.candidateSets, baseRecord);
  const comboCache = new Map<string, SetComboEvaluator | null>();

  const prepareSetCombo = (setCounts: Readonly<Record<string, number>>): SetComboEvaluator | null => {
    const normalized: [string, number][] = [];
    let totalPieces = 0;
    for (const [setId, count] of Object.entries(setCounts)) {
      if (!Number.isSafeInteger(count) || count < 0) return null;
      if (count === 0 || setId === 'none') continue;
      totalPieces += count;
      if (totalPieces > 5) return null;
      normalized.push([setId, count]);
    }
    normalized.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const comboKey = normalized.map(([id, count]) => `${id}:${count}`).join('|');
    if (comboCache.has(comboKey)) return comboCache.get(comboKey)!;

    const assigned = assignTheoreticalSetSlots(normalized, availableSets);
    if (!assigned) {
      comboCache.set(comboKey, null);
      return null;
    }

    const comboActors = baseProject.candidate.actors.map((actor, index) =>
      index === actorIndex
        ? {
            ...actor,
            build: {
              ...origBuild,
              schemaVersion: APP_VERSION,
              artifacts: [],
              sets: assigned.selectedSets,
              theoreticalSetSlots: assigned.slots,
            },
          }
        : actor,
    );
    const comboProject: Project = {
      ...baseProject,
      candidate: { ...baseProject.candidate, actors: comboActors },
    };

    const expanded = expandProject(comboProject);
    const record = expanded.timeline.find(entry => entry.id === options.recordId);
    if (!record || record.kind !== 'damage') {
      comboCache.set(comboKey, null);
      return null;
    }
    if (record.definition) {
      const definition = expanded.definitions.find(entry => entry.id === record.definition);
      if (!definition?.damage || definition.support?.supported === false) {
        comboCache.set(comboKey, null);
        return null;
      }
      if (!record.sceneHit && !record.reactionEvent && !definition.nodes.some(node => node.op === 'game-damage')) {
        comboCache.set(comboKey, null);
        return null;
      }
    } else if (!record.damage && !record.sceneHit && !record.reactionEvent) {
      comboCache.set(comboKey, null);
      return null;
    }

    const prepared = prepareProjectRuntime(expanded);
    if (!prepared.ok) {
      comboCache.set(comboKey, null);
      return null;
    }
    const { runtime } = prepared;
    if (expanded.actionStates?.length) {
      evaluateProjectStates(runtime, expanded.actionStates);
      updateHitOccurrences(runtime, expanded.timeline);
    }
    resolveCombatChanges(expanded, runtime);

    const data = compiledData(runtime.team.program);
    if (!data) {
      comboCache.set(comboKey, null);
      return null;
    }

    const availableInstanceIds = new Set(
      collectEffectInstances(data, runtime.context, 'target', () => true).map(instance => instance.id),
    );
    if (runtime.context.effectRevisions?.length) {
      runtime.context.effectRevisions = runtime.context.effectRevisions.filter(revision =>
        availableInstanceIds.has(revision.instanceId),
      );
    }

    const parsedContext = combatContextSchema.safeParse(runtime.context);
    if (!parsedContext.success) {
      comboCache.set(comboKey, null);
      return null;
    }
    runtime.context = parsedContext.data;
    const validation = validateContextDefinitions(data, runtime.context);
    if (validation.diagnostics.length) {
      comboCache.set(comboKey, null);
      return null;
    }

    const targetActor = runtime.context.actors.find(actor => actor.id === options.actorId);
    const targetBuild = runtime.builds.get(options.actorId);
    if (!targetActor || !targetBuild) {
      comboCache.set(comboKey, null);
      return null;
    }

    const statValueSlots: Extract<Value, { kind: 'quantity' }>[] = new Array(STAT_COUNT);
    for (let i = 0; i < STAT_COUNT; i++) {
      const inputKey = STAT_INPUT_KEYS[i];
      const unit = STAT_UNITS[i];
      const prevFact = targetActor.inputs[inputKey];
      const valueObj: Extract<Value, { kind: 'quantity' }> = { kind: 'quantity', unit, value: nonArtifactStats[i] };
      targetActor.inputs[inputKey] = {
        value: valueObj,
        provenance: prevFact?.provenance ?? 'derived',
        sourceRefs: prevFact?.sourceRefs ?? [],
      };
      statValueSlots[i] = valueObj;
    }

    const readState = createCombatStateReader(expanded);
    const panelConditions = readState(options.actorId, record).conditions;
    const panelFrame = buildCombatFrame(
      runtime,
      options.actorId,
      record,
      panelConditions,
      options.actorId === record.actor ? record.damage : undefined,
      'before',
    );
    const panelAttrRefs = PANEL_STAT_KEYS.map(
      key => targetBuild.character.attributes.outputs[key] ?? { namespace: 'builtin' as const, id: `attribute.${key}` },
    );
    const panelEvaluator: PreparedBoundEvaluation | null = prepareBoundEvaluator(
      runtime.team.program,
      runtime.context,
      null,
      panelFrame,
      { limits: { trace: calculationBudgets.trace - 2 }, checkAttributes: panelAttrRefs },
      validation,
    );
    if (!panelEvaluator) {
      comboCache.set(comboKey, null);
      return null;
    }

    const hitConditions = options.actorId === record.actor ? panelConditions : readState(record.actor, record).conditions;
    const evaluateDamage = buildScoreEvaluator(runtime, data, record, hitConditions, validation);
    if (!evaluateDamage) {
      comboCache.set(comboKey, null);
      return null;
    }

    const reusablePieceStats = new Float64Array(STAT_COUNT);

    const injectStats = (statTotals: Float64Array): void => {
      const len = statTotals.length;
      for (let i = 0; i < STAT_COUNT; i++) {
        statValueSlots[i].value = nonArtifactStats[i] + (i < len ? statTotals[i] : 0);
      }
    };

    const readPanelAttr = (index: number): number => {
      const res = panelEvaluator.evaluateAttribute(panelAttrRefs[index], options.actorId);
      return res.state === 'known' && res.value.kind === 'quantity' ? res.value.value : NaN;
    };

    const passesConstraints = (constraints?: OptimizerStatConstraints): boolean => {
      if (!constraints) return true;
      const { minHp, minAttack, minDefense, minElementalMastery, minEnergyRecharge, minCritRate, minCritDamage } = constraints;
      if (
        minHp === undefined && minAttack === undefined && minDefense === undefined
        && minElementalMastery === undefined && minEnergyRecharge === undefined
        && minCritRate === undefined && minCritDamage === undefined
      ) {
        return true;
      }
      panelEvaluator.reset();
      if (minHp !== undefined && !(readPanelAttr(0) >= minHp)) return false;
      if (minAttack !== undefined && !(readPanelAttr(1) >= minAttack)) return false;
      if (minDefense !== undefined && !(readPanelAttr(2) >= minDefense)) return false;
      if (minElementalMastery !== undefined && !(readPanelAttr(3) >= minElementalMastery)) return false;
      if (minEnergyRecharge !== undefined && !(readPanelAttr(4) >= minEnergyRecharge)) return false;
      if (minCritRate !== undefined && !(readPanelAttr(5) >= minCritRate)) return false;
      if (minCritDamage !== undefined && !(readPanelAttr(6) >= minCritDamage)) return false;
      return true;
    };

    const evaluateStats = (statTotals: Float64Array, constraints?: OptimizerStatConstraints): { pass: boolean; score: number } => {
      injectStats(statTotals);
      if (!passesConstraints(constraints)) return { pass: false, score: 0 };
      const score = evaluateDamage();
      if (score === null || !Number.isFinite(score)) return { pass: false, score: 0 };
      return { pass: true, score };
    };

    const evaluator: SetComboEvaluator = {
      evaluateStats,
      evaluatePieces(pieces: readonly FastArtifactPiece[], constraints?: OptimizerStatConstraints): { pass: boolean; score: number } {
        reusablePieceStats.fill(0);
        for (let i = 0; i < pieces.length; i++) {
          const piece = pieces[i];
          const mainIdx = STAT_INDEX_MAP[piece.mainStat];
          if (mainIdx !== undefined) reusablePieceStats[mainIdx] += piece.mainValue;
          const subs = piece.substats;
          for (let j = 0; j < subs.length; j++) {
            const sub = subs[j];
            const subIdx = STAT_INDEX_MAP[sub.stat];
            if (subIdx !== undefined) reusablePieceStats[subIdx] += sub.value;
          }
        }
        return evaluateStats(reusablePieceStats, constraints);
      },
      readPanel(statTotals: Float64Array) {
        injectStats(statTotals);
        panelEvaluator.reset();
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
    };

    comboCache.set(comboKey, evaluator);
    return evaluator;
  };

  return {
    prepareSetCombo,
    statKeys,
    nonArtifactStats,
    hasNonMonotonicWarning,
  };
}
