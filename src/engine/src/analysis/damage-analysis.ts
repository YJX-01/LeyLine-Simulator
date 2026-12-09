import {
  combatContextSchema,
  definitionKey,
  findBuildHit,
  hitEventFactIssues,
  isTransformative,
  projectSchema,
  statKeys,
  subjectFacts,
  type AttributePanel,
  type CalculationFact,
  type CalculationTraceNode,
  type CombatConditions,
  type CombatFrame,
  type DamageResult,
  type EvaluatedValue,
  type Project,
  type QuantityUnit,
  type StructuredDamageOutput,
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
import { evaluateCombatBindings, interpretBoundFormula } from '../calculation/runtime/context';
import { validateContextDefinitions } from '../calculation/runtime/context-validation';
import { collectEffectInstances } from '../calculation/runtime/effects';
import { resolveCombatHitElement } from '../calculation/runtime/party-infusion';
import { createCombatStateReader } from '../timeline/combat-state';

export type MarginalStatKey =
  | 'critRate'
  | 'critDamage'
  | 'attackPercent'
  | 'hpPercent'
  | 'defensePercent'
  | 'elementalMastery'
  | 'energyRecharge'
  | 'attack'
  | 'hp'
  | 'defense';

export type RollTierMode = 'average' | 'max';

export interface SubstatCurvePoint {
  rolls: number;
  addedValue: number;
  damage: number;
  cumulativeGain: number;
  marginalGain: number;
}

export interface SubstatMarginalEntry {
  stat: MarginalStatKey;
  stepValue: number;
  singleRollDamage: number;
  singleRollDelta: number;
  singleRollGain: number;
  equivalentRatio: number;
  curve: SubstatCurvePoint[];
}

export interface SubstatMarginalResult {
  baseDamage: number;
  tier: RollTierMode;
  maxSteps: number;
  entries: SubstatMarginalEntry[];
}

export interface EffectAttributionTarget {
  id: string;
  label: string;
  source: string;
  category?: string;
  tone?: string;
  instanceIds: readonly string[];
}

export interface EffectAttributionEntry {
  id: string;
  label: string;
  source: string;
  category?: string;
  tone?: string;
  withoutDamage: number;
  damageDelta: number;
  gainRatio: number;
  shareRatio: number;
}

export interface EffectAttributionResult {
  baseDamage: number;
  entries: EffectAttributionEntry[];
}

export interface MultiplierBucketDiff {
  id: string;
  label: string;
  tone: 'base' | 'bonus' | 'crit' | 'defense' | 'resistance' | 'reaction' | 'elevation';
  baselineValue: number;
  candidateValue: number;
  ratioChange: number;
}

export interface MultiplierDiffResult {
  baselineDamage: number;
  candidateDamage: number;
  totalRatioChange: number;
  buckets: MultiplierBucketDiff[];
}

export interface CritBalanceSummary {
  crittable: boolean;
  guaranteedCrit: boolean;
  critRate: number | null;
  effectiveCritRate: number | null;
  critDamage: number | null;
  nonCritDamage: number | null;
  expectedDamage: number | null;
  critDamageValue: number | null;
  critValueScore: number | null;
  optimalCritRate: number | null;
  optimalCritDamage: number | null;
  efficiency: number | null;
}

/** Standard 5-star artifact substat roll step sizes (average and max roll). */
export const STANDARD_FIVE_STAR_ROLL_STEPS: Readonly<Record<RollTierMode, Readonly<Record<MarginalStatKey, number>>>> = Object.freeze({
  average: Object.freeze({
    critRate: 0.03305,
    critDamage: 0.06605,
    attackPercent: 0.04955,
    hpPercent: 0.04955,
    defensePercent: 0.06195,
    elementalMastery: 19.815,
    energyRecharge: 0.05505,
    attack: 16.535,
    hp: 253.94,
    defense: 19.675,
  }),
  max: Object.freeze({
    critRate: 0.0389,
    critDamage: 0.0777,
    attackPercent: 0.0583,
    hpPercent: 0.0583,
    defensePercent: 0.0729,
    elementalMastery: 23.31,
    energyRecharge: 0.0648,
    attack: 19.45,
    hp: 298.75,
    defense: 23.15,
  }),
});

const DEFAULT_MARGINAL_STATS: readonly MarginalStatKey[] = [
  'critRate',
  'critDamage',
  'attackPercent',
  'hpPercent',
  'defensePercent',
  'elementalMastery',
  'energyRecharge',
  'attack',
  'hp',
  'defense',
];

const INPUT_KEY_MAP: Readonly<Record<MarginalStatKey, string>> = {
  critRate: 'critRate',
  critDamage: 'critDamage',
  attackPercent: 'attackPercent',
  hpPercent: 'hpPercent',
  defensePercent: 'defensePercent',
  elementalMastery: 'elementalMastery',
  energyRecharge: 'energyRecharge',
  attack: 'flatAttack',
  hp: 'flatHp',
  defense: 'flatDefense',
};

const STAT_UNIT_MAP: Readonly<Record<MarginalStatKey, QuantityUnit>> = {
  critRate: 'scalar',
  critDamage: 'scalar',
  attackPercent: 'scalar',
  hpPercent: 'scalar',
  defensePercent: 'scalar',
  elementalMastery: 'elementalMastery',
  energyRecharge: 'scalar',
  attack: 'attack',
  hp: 'hp',
  defense: 'defense',
};

const DELTA_EPSILON = 1e-6;

type RecordEntry = Project['timeline'][number];

interface PreparedHitContext {
  expanded: Project;
  record: RecordEntry;
  runtime: ProjectRuntime;
  data: CompiledData;
  availableInstanceIds: Set<string>;
  evaluate: () => number | null;
}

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

function buildPreparedHitEvaluator(
  runtime: ProjectRuntime,
  data: CompiledData,
  record: RecordEntry,
  conditions: CombatConditions,
): () => number | null {
  if (record.sceneHit) {
    const sceneHit = record.sceneHit;
    const timeMs = record.timeMs;
    const panel = emptyPanel();
    return () => evaluateSceneHit(runtime.sceneEffects, sceneHit, timeMs, panel).value;
  }

  const outcome = checkHitOutcome(record);
  if (outcome === 'zero') return () => 0;
  if (outcome === 'unknown') return () => null;

  const parsedContext = combatContextSchema.safeParse(runtime.context);
  if (!parsedContext.success) return () => null;
  runtime.context = parsedContext.data;
  const validation = validateContextDefinitions(data, runtime.context);
  if (validation.diagnostics.length) return () => null;

  if (record.reactionEvent) {
    const family = record.reactionEvent.family;
    const supported = isTransformative(family)
      ? data.attributes.has(definitionKey({ namespace: 'builtin', id: `attribute.reaction.${family}.coefficient` }))
      : data.aggregates.has(definitionKey({ namespace: 'builtin', id: family }));
    if (!supported) return () => null;
    const output = reactionOccurrence(
      record.id,
      record.reactionEvent,
      id => buildCombatFrame(runtime, id, record, id === record.actor ? conditions : {}),
      id => data.attributes.has(definitionKey({ namespace: 'builtin', id: `attribute.${id}` })),
    );
    const computation = output.computation;
    if (computation.kind === 'formula') {
      return () => {
        const result = interpretBoundFormula(
          runtime.team.program,
          runtime.context,
          computation.invocation,
          computation.frame,
          { limits: { trace: calculationBudgets.trace - 2 } },
          { context: runtime.context, validation },
        );
        const total = result.outputs[computation.invocation.output];
        return total?.state === 'known' && total.value.kind === 'quantity' ? total.value.value : null;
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
    return () => null;
  }

  const damage = record.damage;
  const build = runtime.builds.get(record.actor);
  if (!damage || !build) return () => null;

  const selected = findBuildHit(build, damage.hit);
  const skill = selected?.talent;
  const hit = selected?.hit;
  if (!hit) return () => null;

  if (hit.snapshot?.sourceKind && damage.capture?.recordId) {
    const source = runtime.context.events.find(event => event.id === damage.capture!.recordId);
    const allowed = source && (hit.snapshot.sourceKind === 'capture-only'
      ? source.kind === 'capture'
      : source.kind === 'capture' || source.kind === 'action');
    if (!allowed || source?.occurred === false || source?.occurred === null) return () => null;
  }
  if (damage.hitOrdinal !== undefined && damage.hitOrdinal > (hit.selection?.repetitions ?? 0)) return () => null;
  if (skill?.noIndependentDamage && hit.origin !== 'triggered') return () => null;
  const triggerPending = damage.reaction !== null && damage.reaction !== 'none' && damage.reaction.trigger === null;
  if (triggerPending) return () => null;

  const frame = buildCombatFrame(runtime, record.actor, record, conditions);
  const { ownerId: _ownerId, recipientId: _recipientId, contributorId: _contributorId, hit: _metadata, ...requestFrame } = frame;
  const reactionMode = damage.reaction === null ? null : damage.reaction === 'none' ? 'none' : damage.reaction.type;
  if (Object.hasOwn(requestFrame.facts, 'critMode') || Object.hasOwn(requestFrame.facts, 'reactionMode')) {
    return () => null;
  }
  if (hit.reactions === false && reactionMode && reactionMode !== 'none') return () => null;
  if (selected && hitEventFactIssues(selected.entity, skill, requestFrame.facts, build.constellation, runtime.builds.values()).length) {
    return () => null;
  }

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
  if (!output || !data.damageFamilies.includes(selectedFamily)) return () => null;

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
    return () => null;
  }

  return () => {
    const result = interpretBoundFormula(
      runtime.team.program,
      runtime.context,
      invocation,
      resolvedFrame,
      { limits: { trace: calculationBudgets.trace - 2 } },
      { context: runtime.context, validation },
    );
    const total = result.outputs[invocation.output];
    return total?.state === 'known' && total.value.kind === 'quantity' ? total.value.value : null;
  };
}

function prepareExpandedHit(project: Project, recordId: string): PreparedHitContext | null {
  const parsed = projectSchema.safeParse(project);
  if (!parsed.success) return null;

  const summons = resolveSummons(expandCastExits(parsed.data));
  const healing = resolveTalentHealing(summons.project);
  const triggered = resolveTriggeredHits(accumulateHealingHits(healing.project));
  const expanded = triggered.project;

  const record = expanded.timeline.find(entry => entry.id === recordId);
  if (!record || record.kind !== 'damage') return null;

  if (record.definition) {
    const definition = expanded.definitions.find(entry => entry.id === record.definition);
    if (!definition?.damage || definition.support?.supported === false) return null;
    if (!record.sceneHit && !record.reactionEvent && !definition.nodes.some(node => node.op === 'game-damage')) return null;
  } else if (!record.damage && !record.sceneHit && !record.reactionEvent) {
    return null;
  }

  const prepared = prepareProjectRuntime(expanded);
  if (!prepared.ok) return null;
  const { runtime } = prepared;

  if (expanded.actionStates?.length) {
    evaluateProjectStates(runtime, expanded.actionStates);
    updateHitOccurrences(runtime, expanded.timeline);
  }
  resolveCombatChanges(expanded, runtime);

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

  const readState = createCombatStateReader(expanded);
  const conditions = readState(record.actor, record).conditions;
  const evaluate = buildPreparedHitEvaluator(runtime, data, record, conditions);

  return {
    expanded,
    record,
    runtime,
    data,
    availableInstanceIds,
    evaluate,
  };
}

/**
 * Evaluate 1..maxSteps artifact substat marginal gains on a prepared runtime without re-preparing builds
 * or computing full attribute panels on every roll step.
 */
export function computeSubstatMarginalGains(
  project: Project,
  actorId: string,
  recordId: string,
  options?: {
    tier?: RollTierMode;
    maxSteps?: number;
    stats?: readonly MarginalStatKey[];
    rollSteps?: Partial<Record<MarginalStatKey, number>>;
  },
): SubstatMarginalResult | null {
  const prepared = prepareExpandedHit(project, recordId);
  if (!prepared) return null;

  const targetActor = prepared.runtime.context.actors.find(actor => actor.id === actorId);
  if (!targetActor) return null;

  const tier: RollTierMode = options?.tier ?? 'average';
  const rawSteps = options?.maxSteps ?? 10;
  if (!Number.isFinite(rawSteps)) return null;
  const maxSteps = Math.max(1, Math.floor(rawSteps));

  const baseDamage = prepared.evaluate();
  if (baseDamage === null || !Number.isFinite(baseDamage)) return null;

  const requestedStats = options?.stats?.length ? [...new Set(options.stats)] : DEFAULT_MARGINAL_STATS;
  const entries: SubstatMarginalEntry[] = [];

  for (const stat of requestedStats) {
    const stepValue = options?.rollSteps?.[stat] ?? STANDARD_FIVE_STAR_ROLL_STEPS[tier][stat];
    if (!Number.isFinite(stepValue) || stepValue <= 0) continue;

    const inputKey = INPUT_KEY_MAP[stat];
    const prevFact = targetActor.inputs[inputKey];
    const prevValue = prevFact?.value?.kind === 'quantity' ? prevFact.value.value : 0;
    const unit = prevFact?.value?.kind === 'quantity' ? prevFact.value.unit : STAT_UNIT_MAP[stat];
    const provenance = prevFact?.provenance ?? 'derived';
    const sourceRefs = prevFact?.sourceRefs ?? [];

    const evaluateAtRolls = (rolls: number): number | null => {
      targetActor.inputs[inputKey] = {
        value: { kind: 'quantity', unit, value: prevValue + rolls * stepValue },
        provenance,
        sourceRefs,
      };
      return prepared.evaluate();
    };

    try {
      const d1 = evaluateAtRolls(1);
      if (d1 === null || !Number.isFinite(d1)) continue;

      const dMax = maxSteps === 1 ? d1 : evaluateAtRolls(maxSteps);
      if (dMax === null || !Number.isFinite(dMax)) continue;

      if (Math.abs(d1 - baseDamage) <= DELTA_EPSILON && Math.abs(dMax - baseDamage) <= DELTA_EPSILON) {
        continue;
      }

      const curve: SubstatCurvePoint[] = [];
      let prevDamage = baseDamage;
      let validCurve = true;

      for (let rolls = 1; rolls <= maxSteps; rolls++) {
        const damage = rolls === 1 ? d1 : rolls === maxSteps ? dMax : evaluateAtRolls(rolls);
        if (damage === null || !Number.isFinite(damage)) {
          validCurve = false;
          break;
        }
        const cumulativeGain = baseDamage !== 0 ? (damage - baseDamage) / baseDamage : 0;
        const marginalGain = baseDamage !== 0 ? (damage - prevDamage) / baseDamage : 0;
        curve.push({
          rolls,
          addedValue: rolls * stepValue,
          damage,
          cumulativeGain,
          marginalGain,
        });
        prevDamage = damage;
      }

      if (!validCurve || !curve.length) continue;

      const singleRollDelta = d1 - baseDamage;
      const singleRollGain = baseDamage !== 0 ? singleRollDelta / baseDamage : 0;
      entries.push({
        stat,
        stepValue,
        singleRollDamage: d1,
        singleRollDelta,
        singleRollGain,
        equivalentRatio: 0,
        curve,
      });
    } finally {
      if (prevFact === undefined) delete targetActor.inputs[inputKey];
      else targetActor.inputs[inputKey] = prevFact;
    }
  }

  entries.sort((a, b) => b.singleRollGain - a.singleRollGain || b.singleRollDelta - a.singleRollDelta);
  const topGain = entries[0]?.singleRollGain ?? 0;
  for (const entry of entries) {
    entry.equivalentRatio = topGain > 0 ? entry.singleRollGain / topGain : 0;
  }

  return {
    baseDamage,
    tier,
    maxSteps,
    entries,
  };
}

/**
 * Measure each active effect group's marginal damage contribution by temporarily disabling its
 * valid runtime instances and re-evaluating the prepared hit.
 */
export function computeEffectAttributions(
  project: Project,
  recordId: string,
  targets: readonly EffectAttributionTarget[],
): EffectAttributionResult | null {
  const prepared = prepareExpandedHit(project, recordId);
  if (!prepared) return null;

  const baseDamage = prepared.evaluate();
  if (baseDamage === null || !Number.isFinite(baseDamage)) return null;

  const baseRevisions = prepared.runtime.context.effectRevisions
    ? prepared.runtime.context.effectRevisions.map(revision => ({ ...revision }))
    : [];

  const entries: EffectAttributionEntry[] = [];

  for (const target of targets) {
    const targetValidIds = [...new Set(target.instanceIds.filter(id => prepared.availableInstanceIds.has(id)))];
    if (!targetValidIds.length) continue;

    const targetIdSet = new Set(targetValidIds);
    const nonOverridden = baseRevisions.filter(revision => !targetIdSet.has(revision.instanceId));

    try {
      prepared.runtime.context.effectRevisions = [
        ...nonOverridden,
        ...targetValidIds.map(instanceId => ({ instanceId, disabled: true })),
      ];
      const withoutDamage = prepared.evaluate();
      if (withoutDamage === null || !Number.isFinite(withoutDamage)) continue;

      const damageDelta = baseDamage - withoutDamage;
      if (Math.abs(damageDelta) <= DELTA_EPSILON) continue;

      const gainRatio = withoutDamage > 0 ? damageDelta / withoutDamage : 0;
      const shareRatio = baseDamage > 0 ? damageDelta / baseDamage : 0;

      entries.push({
        id: target.id,
        label: target.label,
        source: target.source,
        ...(target.category !== undefined ? { category: target.category } : {}),
        ...(target.tone !== undefined ? { tone: target.tone } : {}),
        withoutDamage,
        damageDelta,
        gainRatio,
        shareRatio,
      });
    } finally {
      prepared.runtime.context.effectRevisions = baseRevisions.length ? baseRevisions : undefined;
    }
  }

  entries.sort((a, b) => b.gainRatio - a.gainRatio || b.damageDelta - a.damageDelta);

  return {
    baseDamage,
    entries,
  };
}

function evaluatedNumeric(value: EvaluatedValue | undefined): number | null {
  if (!value || value.state !== 'known' || value.value.kind !== 'quantity') {
    return null;
  }
  return Number.isFinite(value.value.value) ? value.value.value : null;
}

function stageNumeric(output: StructuredDamageOutput, id: string): number | null {
  const stage = output.stages.find(entry => entry.id === id);
  return evaluatedNumeric(stage?.value);
}

function traceNodeNumeric(node: CalculationTraceNode | undefined): number | null {
  if (!node || node.state !== 'known' || node.value?.kind !== 'quantity') return null;
  return Number.isFinite(node.value.value) ? node.value.value : null;
}

function collectFormulaNodes(
  rootId: string | undefined,
  traceById: ReadonlyMap<string, CalculationTraceNode>,
): Map<string, CalculationTraceNode> {
  const map = new Map<string, CalculationTraceNode>();
  if (!rootId) return map;
  const root = traceById.get(rootId);
  if (!root) return map;
  const targetKey = definitionKey(root.definition);
  const seen = new Set<string>();
  const pending = [rootId];
  while (pending.length) {
    const id = pending.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const node = traceById.get(id);
    if (!node || definitionKey(node.definition) !== targetKey) continue;
    if (!map.has(node.nodeId)) map.set(node.nodeId, node);
    pending.push(...node.dependencies);
  }
  return map;
}

function collectDependencyNodes(
  rootId: string | undefined,
  traceById: ReadonlyMap<string, CalculationTraceNode>,
): CalculationTraceNode[] {
  if (!rootId) return [];
  const seen = new Set<string>();
  const pending = [rootId];
  const nodes: CalculationTraceNode[] = [];
  while (pending.length) {
    const id = pending.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const node = traceById.get(id);
    if (!node) continue;
    nodes.push(node);
    pending.push(...node.dependencies);
  }
  return nodes;
}

function computeRatioChange(baselineValue: number, candidateValue: number): number {
  if (Math.abs(baselineValue) > 1e-12) {
    return (candidateValue - baselineValue) / baselineValue;
  }
  return Math.abs(candidateValue) <= 1e-12 ? 0 : 1;
}

function extractSingleContributorAggregateValues(
  output: StructuredDamageOutput,
  traceById: ReadonlyMap<string, CalculationTraceNode>,
): {
  reactionBase: number | null;
  baseFactor: number | null;
  reactionFactor: number | null;
  flat: number;
  crit: number | null;
  resistance: number | null;
  elevation: number | null;
  withFlat: number | null;
} | null {
  if (output.computation.kind !== 'bound-aggregate' || output.contributorIds.length !== 1) return null;
  const outer = output.value.traceId ? traceById.get(output.value.traceId) : undefined;
  const inner = outer?.dependencies[0] ? traceById.get(outer.dependencies[0]) : undefined;
  const itemRootId = inner?.dependencies[0];
  const itemNodes = collectFormulaNodes(itemRootId, traceById);
  if (!itemNodes.size) return null;

  const reactionBase = traceNodeNumeric(itemNodes.get('reactionBase'));
  const baseFactor = traceNodeNumeric(itemNodes.get('baseFactor')) ?? 1;
  const reactionFactor = traceNodeNumeric(itemNodes.get('reactionFactor'));
  const flat = traceNodeNumeric(itemNodes.get('flatBaseBonus')) ?? 0;
  const withFlat = traceNodeNumeric(itemNodes.get('withFlat'));
  const resistance = traceNodeNumeric(itemNodes.get('resistanceFactor'));
  const elevation = traceNodeNumeric(itemNodes.get('elevationFactor')) ?? 1;
  const outputVal = evaluatedNumeric(output.value);

  let crit = traceNodeNumeric(itemNodes.get('critFactor'));
  if ((output.aggregation?.states.length ?? 0) > 1 && outputVal !== null && withFlat !== null && resistance !== null && elevation !== null) {
    const denom = withFlat * resistance * elevation;
    if (Math.abs(denom) > 1e-12) crit = outputVal / denom;
  }

  return {
    reactionBase,
    baseFactor,
    reactionFactor,
    flat,
    crit,
    resistance,
    elevation,
    withFlat,
  };
}

/**
 * Compare multiplier buckets between a baseline and candidate DamageResult.
 */
export function computeMultiplierDiff(
  baseline: DamageResult | undefined,
  candidate: DamageResult | undefined,
): MultiplierDiffResult | null {
  if (!baseline || !candidate) return null;
  const baselineDamage = baseline.value;
  const candidateDamage = candidate.value;
  if (baselineDamage === null || candidateDamage === null || !Number.isFinite(baselineDamage) || !Number.isFinite(candidateDamage)) {
    return null;
  }

  const bOut = baseline.structured?.outputs[0];
  const cOut = candidate.structured?.outputs[0];
  if (!bOut || !cOut) return null;

  const totalRatioChange = computeRatioChange(baselineDamage, candidateDamage);
  const buckets: MultiplierBucketDiff[] = [];

  const pushBucket = (
    id: string,
    label: string,
    tone: MultiplierBucketDiff['tone'],
    baselineValue: number | null,
    candidateValue: number | null,
  ) => {
    if (baselineValue === null || candidateValue === null) return;
    if (!Number.isFinite(baselineValue) || !Number.isFinite(candidateValue)) return;
    buckets.push({
      id,
      label,
      tone,
      baselineValue,
      candidateValue,
      ratioChange: computeRatioChange(baselineValue, candidateValue),
    });
  };

  const bTraceById = new Map((baseline.structured?.trace ?? []).map(node => [node.id, node]));
  const cTraceById = new Map((candidate.structured?.trace ?? []).map(node => [node.id, node]));

  const isOrdinary = stageNumeric(bOut, 'skill-base') !== null && stageNumeric(cOut, 'skill-base') !== null;
  if (isOrdinary) {
    const ordinaryBase = (out: StructuredDamageOutput): number | null => {
      const skillBase = stageNumeric(out, 'skill-base');
      if (skillBase === null) return null;
      const baseMultiplier = stageNumeric(out, 'base-multiplier') ?? 1;
      const baseFlat = stageNumeric(out, 'base-flat') ?? 0;
      const reactionBase = stageNumeric(out, 'reaction-base') ?? 0;
      return skillBase * baseMultiplier + baseFlat + reactionBase;
    };

    pushBucket('base', '基础伤害区', 'base', ordinaryBase(bOut), ordinaryBase(cOut));
    pushBucket('bonus', '增伤区', 'bonus', stageNumeric(bOut, 'bonus'), stageNumeric(cOut, 'bonus'));
    pushBucket('crit', '暴击区', 'crit', stageNumeric(bOut, 'crit'), stageNumeric(cOut, 'crit'));
    pushBucket('defense', '防御区', 'defense', stageNumeric(bOut, 'defense'), stageNumeric(cOut, 'defense'));
    pushBucket('resistance', '抗性区', 'resistance', stageNumeric(bOut, 'resistance'), stageNumeric(cOut, 'resistance'));

    const bAmp = stageNumeric(bOut, 'amplification') ?? 1;
    const cAmp = stageNumeric(cOut, 'amplification') ?? 1;
    if (Math.abs(bAmp - 1) > DELTA_EPSILON || Math.abs(cAmp - 1) > DELTA_EPSILON) {
      pushBucket('amplification', '增幅反应区', 'reaction', bAmp, cAmp);
    }

    const bElev = stageNumeric(bOut, 'ordinary-elevation') ?? 1;
    const cElev = stageNumeric(cOut, 'ordinary-elevation') ?? 1;
    if (Math.abs(bElev - 1) > DELTA_EPSILON || Math.abs(cElev - 1) > DELTA_EPSILON) {
      pushBucket('ordinary-elevation', '擢升区', 'elevation', bElev, cElev);
    }

    return {
      baselineDamage,
      candidateDamage,
      totalRatioChange,
      buckets,
    };
  }

  if (bOut.family === 'transformative' && cOut.family === 'transformative') {
    const bNodes = collectFormulaNodes(bOut.value.traceId, bTraceById);
    const cNodes = collectFormulaNodes(cOut.value.traceId, cTraceById);
    const bFlat = stageNumeric(bOut, 'reaction-flat') ?? 0;
    const cFlat = stageNumeric(cOut, 'reaction-flat') ?? 0;
    const bCrit = stageNumeric(bOut, 'crit') ?? 1;
    const cCrit = stageNumeric(cOut, 'crit') ?? 1;
    const bRes = stageNumeric(bOut, 'resistance');
    const cRes = stageNumeric(cOut, 'resistance');

    if (Math.abs(bFlat) <= DELTA_EPSILON && Math.abs(cFlat) <= DELTA_EPSILON) {
      const bFactor = stageNumeric(bOut, 'reaction-factor');
      const cFactor = stageNumeric(cOut, 'reaction-factor');
      const bLevel = traceNodeNumeric(bNodes.get('levelMultiplier'))
        ?? (bFactor && bRes && Math.abs(bFactor * bCrit * bRes) > 1e-12 ? baselineDamage / (bFactor * bCrit * bRes) : null);
      const cLevel = traceNodeNumeric(cNodes.get('levelMultiplier'))
        ?? (cFactor && cRes && Math.abs(cFactor * cCrit * cRes) > 1e-12 ? candidateDamage / (cFactor * cCrit * cRes) : null);

      pushBucket('base', '反应基础值', 'base', bLevel, cLevel);
      pushBucket('reaction-factor', '反应倍率区', 'reaction', bFactor, cFactor);
    } else {
      const bCore = traceNodeNumeric(bNodes.get('withFlat'))
        ?? (bRes && Math.abs(bCrit * bRes) > 1e-12 ? baselineDamage / (bCrit * bRes) : null);
      const cCore = traceNodeNumeric(cNodes.get('withFlat'))
        ?? (cRes && Math.abs(cCrit * cRes) > 1e-12 ? candidateDamage / (cCrit * cRes) : null);
      pushBucket('base', '核心伤害区', 'base', bCore, cCore);
    }

    if (Math.abs(bCrit - 1) > DELTA_EPSILON || Math.abs(cCrit - 1) > DELTA_EPSILON) {
      pushBucket('crit', '暴击区', 'crit', bCrit, cCrit);
    }
    pushBucket('resistance', '抗性区', 'resistance', bRes, cRes);

    return {
      baselineDamage,
      candidateDamage,
      totalRatioChange,
      buckets,
    };
  }

  const isReactionHit = stageNumeric(bOut, 'reaction-base') !== null && stageNumeric(cOut, 'reaction-base') !== null;
  if (isReactionHit) {
    const bFlat = stageNumeric(bOut, 'reaction-flat') ?? 0;
    const cFlat = stageNumeric(cOut, 'reaction-flat') ?? 0;
    const bBase = stageNumeric(bOut, 'reaction-base');
    const cBase = stageNumeric(cOut, 'reaction-base');
    const bBaseFactor = stageNumeric(bOut, 'reaction-base-factor') ?? 1;
    const cBaseFactor = stageNumeric(cOut, 'reaction-base-factor') ?? 1;
    const bReactionBonus = stageNumeric(bOut, 'reaction-bonus');
    const cReactionBonus = stageNumeric(cOut, 'reaction-bonus');

    if (Math.abs(bFlat) <= DELTA_EPSILON && Math.abs(cFlat) <= DELTA_EPSILON) {
      pushBucket('reaction-base', '基础伤害区', 'base', bBase, cBase);
      if (Math.abs(bBaseFactor - 1) > DELTA_EPSILON || Math.abs(cBaseFactor - 1) > DELTA_EPSILON) {
        pushBucket('reaction-base-factor', '基础增伤区', 'bonus', bBaseFactor, cBaseFactor);
      }
      pushBucket('reaction-bonus', '反应增伤区', 'reaction', bReactionBonus, cReactionBonus);
    } else {
      const bCore = bBase !== null && bReactionBonus !== null ? bBase * bBaseFactor * bReactionBonus + bFlat : null;
      const cCore = cBase !== null && cReactionBonus !== null ? cBase * cBaseFactor * cReactionBonus + cFlat : null;
      pushBucket('base', '核心伤害区', 'base', bCore, cCore);
    }

    pushBucket('crit', '暴击区', 'crit', stageNumeric(bOut, 'crit'), stageNumeric(cOut, 'crit'));
    pushBucket('resistance', '抗性区', 'resistance', stageNumeric(bOut, 'resistance'), stageNumeric(cOut, 'resistance'));

    const bElev = stageNumeric(bOut, 'elevation') ?? 1;
    const cElev = stageNumeric(cOut, 'elevation') ?? 1;
    if (Math.abs(bElev - 1) > DELTA_EPSILON || Math.abs(cElev - 1) > DELTA_EPSILON) {
      pushBucket('elevation', '擢升区', 'elevation', bElev, cElev);
    }

    return {
      baselineDamage,
      candidateDamage,
      totalRatioChange,
      buckets,
    };
  }

  const bAgg = extractSingleContributorAggregateValues(bOut, bTraceById);
  const cAgg = extractSingleContributorAggregateValues(cOut, cTraceById);
  if (bAgg && cAgg) {
    if (Math.abs(bAgg.flat) <= DELTA_EPSILON && Math.abs(cAgg.flat) <= DELTA_EPSILON) {
      pushBucket('reaction-base', '基础伤害区', 'base', bAgg.reactionBase, cAgg.reactionBase);
      if (
        bAgg.baseFactor !== null
        && cAgg.baseFactor !== null
        && (Math.abs(bAgg.baseFactor - 1) > DELTA_EPSILON || Math.abs(cAgg.baseFactor - 1) > DELTA_EPSILON)
      ) {
        pushBucket('reaction-base-factor', '基础增伤区', 'bonus', bAgg.baseFactor, cAgg.baseFactor);
      }
      pushBucket('reaction-bonus', '反应增伤区', 'reaction', bAgg.reactionFactor, cAgg.reactionFactor);
    } else {
      pushBucket('base', '核心伤害区', 'base', bAgg.withFlat, cAgg.withFlat);
    }

    pushBucket('crit', '暴击区', 'crit', bAgg.crit, cAgg.crit);
    pushBucket('resistance', '抗性区', 'resistance', bAgg.resistance, cAgg.resistance);

    if (
      bAgg.elevation !== null
      && cAgg.elevation !== null
      && (Math.abs(bAgg.elevation - 1) > DELTA_EPSILON || Math.abs(cAgg.elevation - 1) > DELTA_EPSILON)
    ) {
      pushBucket('elevation', '擢升区', 'elevation', bAgg.elevation, cAgg.elevation);
    }

    return {
      baselineDamage,
      candidateDamage,
      totalRatioChange,
      buckets,
    };
  }

  if (bOut.family === 'resistance-only' && cOut.family === 'resistance-only') {
    const bNodes = collectFormulaNodes(bOut.value.traceId, bTraceById);
    const cNodes = collectFormulaNodes(cOut.value.traceId, cTraceById);
    pushBucket('base', '基础伤害区', 'base', traceNodeNumeric(bNodes.get('basis')), traceNodeNumeric(cNodes.get('basis')));
    pushBucket('resistance', '抗性区', 'resistance', traceNodeNumeric(bNodes.get('rate')), traceNodeNumeric(cNodes.get('rate')));
  }

  return {
    baselineDamage,
    candidateDamage,
    totalRatioChange,
    buckets,
  };
}

interface ExtractedCritTrace {
  hasCritNodes: boolean;
  isAggregate: boolean;
  contributorCount: number;
  critRate: number | null;
  clampedRate: number | null;
  critDamage: number | null;
  critFactor: number | null;
}

function extractCritTrace(result: DamageResult | undefined): ExtractedCritTrace {
  const output = result?.structured?.outputs[0];
  if (!output || !result?.structured) {
    return {
      hasCritNodes: false,
      isAggregate: false,
      contributorCount: 0,
      critRate: null,
      clampedRate: null,
      critDamage: null,
      critFactor: result?.parts.crit ?? null,
    };
  }

  const traceById = new Map(result.structured.trace.map(node => [node.id, node]));

  if (output.computation.kind === 'bound-aggregate') {
    const contributorCount = output.contributorIds.length;
    if (contributorCount !== 1) {
      return {
        hasCritNodes: true,
        isAggregate: true,
        contributorCount,
        critRate: null,
        clampedRate: null,
        critDamage: null,
        critFactor: null,
      };
    }

    const outer = output.value.traceId ? traceById.get(output.value.traceId) : undefined;
    const clampedNode = outer?.dependencies[1] ? traceById.get(outer.dependencies[1]) : undefined;
    const rawNode = clampedNode?.dependencies[0] ? traceById.get(clampedNode.dependencies[0]) : undefined;
    const inner = outer?.dependencies[0] ? traceById.get(outer.dependencies[0]) : undefined;
    const states = output.aggregation?.states ?? [];
    const critStateIndex = states.findIndex(state => state.id.endsWith('=true'));
    const itemTraceId = inner?.dependencies[critStateIndex >= 0 ? critStateIndex : 0] ?? inner?.dependencies[0];
    const itemNodes = collectFormulaNodes(itemTraceId, traceById);
    const critFactorNode = itemNodes.get('critFactor');
    const critDeps = collectDependencyNodes(critFactorNode?.id, traceById);
    const damageInput = critDeps.find(node => node.nodeId === 'critDamage');
    const rateInput = critDeps.find(node => node.nodeId === 'critRate');
    const clampedInput = critDeps.find(node => node.nodeId === 'clampedRate');

    return {
      hasCritNodes: true,
      isAggregate: true,
      contributorCount,
      critRate: traceNodeNumeric(rawNode) ?? traceNodeNumeric(rateInput),
      clampedRate: traceNodeNumeric(clampedNode) ?? traceNodeNumeric(clampedInput),
      critDamage: traceNodeNumeric(damageInput),
      critFactor: traceNodeNumeric(critFactorNode),
    };
  }

  const critStage = output.stages.find(stage => stage.id === 'crit');
  if (!critStage) {
    return {
      hasCritNodes: false,
      isAggregate: false,
      contributorCount: output.contributorIds.length,
      critRate: null,
      clampedRate: null,
      critDamage: null,
      critFactor: result.parts.crit ?? null,
    };
  }

  const critNodes = collectDependencyNodes(critStage.value.traceId, traceById);
  const rateNode = critNodes.find(node => node.nodeId === 'critRate');
  const clampedNode = critNodes.find(node => node.nodeId === 'clampedRate');
  const damageNode = critNodes.find(node => node.nodeId === 'critDamage');
  const stageVal = evaluatedNumeric(critStage.value);

  return {
    hasCritNodes: Boolean(rateNode || damageNode),
    isAggregate: false,
    contributorCount: output.contributorIds.length,
    critRate: traceNodeNumeric(rateNode),
    clampedRate: traceNodeNumeric(clampedNode),
    critDamage: traceNodeNumeric(damageNode),
    critFactor: stageVal ?? result.parts.crit ?? null,
  };
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

/**
 * Summarize critical hit range, effective crit ratio, and 1:2 CV balance efficiency.
 */
export function computeCritBalance(options: {
  critical?: DamageResult;
  expected?: DamageResult;
  nonCriticalDamage?: number | null;
  guaranteedCrit?: boolean;
}): CritBalanceSummary {
  const { critical, expected } = options;
  const critTrace = extractCritTrace(critical);
  const expTrace = extractCritTrace(expected);

  const rawCritDamageVal = critical?.value != null && Number.isFinite(critical.value) ? critical.value : null;
  const rawExpectedVal = expected?.value != null && Number.isFinite(expected.value) ? expected.value : null;

  const isMultiContributor = expTrace.contributorCount > 1 || critTrace.contributorCount > 1;
  const hasStructured = Boolean(critical?.structured?.outputs[0] || expected?.structured?.outputs[0]);

  let crittable = false;
  if (isMultiContributor) {
    crittable = Boolean(
      (rawCritDamageVal !== null && rawExpectedVal !== null && Math.abs(rawCritDamageVal - rawExpectedVal) > DELTA_EPSILON)
      || (expected?.structured?.outputs[0]?.aggregation?.states.length ?? 0) > 1
      || (critical?.structured?.outputs[0]?.aggregation?.states.length ?? 0) > 1,
    );
  } else if (hasStructured) {
    const family = expected?.structured?.outputs[0]?.family ?? critical?.structured?.outputs[0]?.family;
    if (family === 'resistance-only') {
      crittable = false;
    } else {
      crittable = expTrace.hasCritNodes || critTrace.hasCritNodes;
    }
  } else if (critical || expected) {
    const cPart = critical?.parts.crit;
    const ePart = expected?.parts.crit;
    const bothOne = (cPart === 1 && (ePart === 1 || ePart == null)) || (ePart === 1 && cPart == null);
    crittable = (cPart != null || ePart != null) && !bothOne;
  }

  if (!crittable) {
    const singleDamage = rawExpectedVal ?? rawCritDamageVal ?? null;
    const nonCrit = options.nonCriticalDamage !== undefined && options.nonCriticalDamage !== null && Number.isFinite(options.nonCriticalDamage)
      ? options.nonCriticalDamage
      : singleDamage;
    return {
      crittable: false,
      guaranteedCrit: false,
      critRate: null,
      effectiveCritRate: null,
      critDamage: null,
      nonCritDamage: nonCrit,
      expectedDamage: rawExpectedVal ?? rawCritDamageVal ?? null,
      critDamageValue: rawCritDamageVal ?? rawExpectedVal ?? null,
      critValueScore: null,
      optimalCritRate: null,
      optimalCritDamage: null,
      efficiency: null,
    };
  }

  if (isMultiContributor) {
    return {
      crittable: true,
      guaranteedCrit: Boolean(options.guaranteedCrit),
      critRate: null,
      effectiveCritRate: null,
      critDamage: null,
      nonCritDamage: options.nonCriticalDamage !== undefined ? options.nonCriticalDamage : null,
      expectedDamage: rawExpectedVal,
      critDamageValue: rawCritDamageVal,
      critValueScore: null,
      optimalCritRate: null,
      optimalCritDamage: null,
      efficiency: null,
    };
  }

  const guaranteedCrit = options.guaranteedCrit !== undefined
    ? options.guaranteedCrit
    : Boolean(
      expected?.structured?.outputs[0]
      && expTrace.hasCritNodes
      && expTrace.critRate === null
      && expTrace.clampedRate === null
      && expTrace.critDamage !== null,
    );

  const critDamage = critTrace.critDamage
    ?? expTrace.critDamage
    ?? (critTrace.critFactor !== null && !critTrace.isAggregate ? critTrace.critFactor - 1 : null)
    ?? (critical?.parts.crit != null ? critical.parts.crit - 1 : null)
    ?? expected?.panel.stats.critDamage
    ?? critical?.panel.stats.critDamage
    ?? null;

  let critRate = expTrace.critRate
    ?? critTrace.critRate
    ?? expected?.panel.stats.critRate
    ?? critical?.panel.stats.critRate
    ?? null;

  let effectiveCritRate: number | null = guaranteedCrit
    ? 1
    : expTrace.clampedRate !== null
      ? expTrace.clampedRate
      : critRate !== null
        ? clamp01(critRate)
        : null;

  if (effectiveCritRate === null && critDamage !== null && critDamage > 0 && expTrace.critFactor !== null) {
    effectiveCritRate = clamp01((expTrace.critFactor - 1) / critDamage);
  }
  if (critRate === null && effectiveCritRate !== null && !guaranteedCrit) {
    critRate = effectiveCritRate;
  }

  let critDamageValue = rawCritDamageVal;
  let expectedDamage = rawExpectedVal ?? (guaranteedCrit ? rawCritDamageVal : null);

  if (critDamageValue === null && expectedDamage !== null && effectiveCritRate !== null && critDamage !== null) {
    const expCritFactor = 1 + effectiveCritRate * critDamage;
    if (expCritFactor > 0) critDamageValue = (expectedDamage / expCritFactor) * (1 + critDamage);
  }

  let nonCritDamage: number | null = options.nonCriticalDamage !== undefined && options.nonCriticalDamage !== null && Number.isFinite(options.nonCriticalDamage)
    ? options.nonCriticalDamage
    : null;

  if (nonCritDamage === null) {
    const critMult = critTrace.critFactor ?? (critDamage !== null ? 1 + critDamage : null);
    if (critDamageValue !== null && critMult !== null && critMult > 0) {
      nonCritDamage = critDamageValue / critMult;
    } else if (expectedDamage !== null && expTrace.critFactor !== null && expTrace.critFactor > 0) {
      nonCritDamage = expectedDamage / expTrace.critFactor;
    }
  }

  if (expectedDamage === null && nonCritDamage !== null && effectiveCritRate !== null && critDamage !== null) {
    expectedDamage = nonCritDamage * (1 + effectiveCritRate * critDamage);
  }
  if (critDamageValue === null && nonCritDamage !== null && critDamage !== null) {
    critDamageValue = nonCritDamage * (1 + critDamage);
  }

  let critValueScore: number | null = null;
  let optimalCritRate: number | null = null;
  let optimalCritDamage: number | null = null;
  let efficiency: number | null = null;

  if (effectiveCritRate !== null && critDamage !== null && Number.isFinite(effectiveCritRate) && Number.isFinite(critDamage)) {
    const safeCritDamage = Math.max(0, critDamage);
    critValueScore = 2 * effectiveCritRate + safeCritDamage;
    optimalCritRate = clamp01(critValueScore / 4);
    optimalCritDamage = Math.max(0, critValueScore - 2 * optimalCritRate);
    const currentMult = 1 + effectiveCritRate * safeCritDamage;
    const optimalMult = 1 + optimalCritRate * optimalCritDamage;
    efficiency = optimalMult > 0 ? currentMult / optimalMult : 1;
  }

  return {
    crittable: true,
    guaranteedCrit,
    critRate,
    effectiveCritRate,
    critDamage,
    nonCritDamage,
    expectedDamage,
    critDamageValue,
    critValueScore,
    optimalCritRate,
    optimalCritDamage,
    efficiency,
  };
}
