import { authoredHit, ordinaryHitInvocation } from '@leyline/schema/hit-bindings';
import {
  DEFAULT_COMBAT_BASELINE,
  buildSchema,
  combatConditionsSchema,
  createFieldPresenceReader,
  damageRequestSchema,
  definitionKey,
  elements,
  findBuildHit,
  isTransformative,
  resolveStateOverrideSpans,
  subjectFacts,
  type AttributePanel,
  type Build,
  type CalculationBundle,
  type CalculationEvent,
  type CalculationFact,
  type CalculationIssue,
  type CombatConditions,
  type CombatContext,
  type CombatFrame,
  type DamageRequest,
  type DamageResult,
  type EffectInstance,
  type Enemy,
  type EvaluationResult,
  type Project,
  type StructuredCombatSetup,
  type Value,
} from '@leyline/schema';
import {
  createStructuredCombatContext,
  evaluateStructuredReaction,
  grantedSceneEffects,
  onFieldActor,
  prepareStructuredBuilds,
  structuredTeamFeasibility,
} from '../build/build-context';
import { compiledData } from '../core/compile';
import { CalculationSession } from '../core/session';
import { BoundEvaluator, emptyExcluded, originOf } from '../runtime/bound-evaluator';
import type { RuntimeReadFrame } from '../runtime/contribution-merge';
import { resolveInvocationPredicateGate } from '../runtime/default-resolution';
import { calculationEffectInstanceId, collectEffectInstances, type RuntimeEffectInstance } from '../runtime/effects';
import { compileCharacterActions } from './actions';
import { resolveRecordedAction, type CharacterActionEntry } from './action-resolution';
import { evaluateStateMachine } from './state-machine';
import { buildProjectFrame, type ProjectRuntime } from './project-frame';
import { reactionOccurrence } from './project-reaction';
import {
  emptyPanel,
  evaluateRuntimeHit,
  needsCombatContext,
  readRuntimePanel,
  updateHitOccurrences,
} from './project-runtime-eval';
import { runtimeEffectViews } from './project-runtime-views';

export { resolveSnapshotCaptures, type ProjectRuntime } from './project-frame';
export {
  evaluateRuntimeHit,
  readRuntimePanel,
  recordedAttackApplies,
  updateHitOccurrences,
} from './project-runtime-eval';
export { runtimeEffectViews } from './project-runtime-views';

type RecordEntry = Project['timeline'][number];
type World = Pick<Project, 'combatBaseline' | 'candidate' | 'timeline' | 'stateOverrides' | 'buffs' | 'enemy' | 'enemySegments' | 'reactionRules' | 'actionStates' | 'sceneEffects' | 'effectRevisions'>;
type Runtime = ProjectRuntime;
type PreparedRuntime = { ok: true; runtime: Runtime } | { ok: false; issues: CalculationIssue[] };
const quantity = (unit: Extract<Value, { kind: 'quantity' }>['unit'], value: number): Value => ({ kind: 'quantity', unit, value });
const fact = (value: Value | null): CalculationFact => ({ value, provenance: 'explicit', sourceRefs: [] });
const preset = (value: Value | null): CalculationFact => ({ value, provenance: 'preset', sourceRefs: [] });
const issue = (code: CalculationIssue['code'], message: string): CalculationIssue => ({ code, message });

export function projectCalculationEvent(record: RecordEntry, build?: Build, actions?: readonly CharacterActionEntry[], baseline?: Project['combatBaseline']): CalculationEvent {
  // Keep a frame for the query while excluding the independent scene hit from character triggers.
  if (record.sceneHit) {
    return {
      id: record.id,
      kind: 'hit',
      actorId: null,
      targetIds: [],
      occurred: false,
      timeMs: record.timeMs,
      order: record.order,
      sourceEventIds: [],
      facts: {},
    };
  }
  const selected = findBuildHit(build, record.damage?.hit);
  const skillId = selected?.talent?.id ?? record.skillId;
  const talent = selected?.talent ?? build?.character.talents.find(entry => entry.id === record.skillId);
  const hitId = record.damage?.hit.hitId;
  const captureId = record.damage?.capture?.recordId;
  const facts = record.damage?.facts ?? record.reactionEvent?.facts ?? record.captureFacts;
  const scoped = facts?.filter(row => row.subject.kind !== 'event');
  const reaction = record.damage?.reaction;
  const sourceEventIds = [...new Set([...(record.sourceEventIds ?? []), ...(captureId && captureId !== record.id ? [captureId] : [])])];
  const action = resolveRecordedAction(record, build, actions);
  const utilityKind = record.actionKind === 'dash' || record.actionKind === 'jump' || record.actionKind === 'walk' || record.actionKind === 'swap'
    ? record.actionKind
    : record.actionVariant === 'dash' || record.actionVariant === 'jump' || record.actionVariant === 'walk' || record.actionVariant === 'swap'
      ? record.actionVariant
      : undefined;
  const resolvedSkillId = skillId ?? (utilityKind ? `utility.${utilityKind}` : undefined);
  const resolvedActionId = record.actionId
    ?? action.action?.id
    ?? (record.kind === 'action'
      ? (utilityKind
          ? `utility.${utilityKind}`
          : `${resolvedSkillId ?? 'action'}.${record.actionVariant ?? record.actionKind ?? 'default'}`)
      : undefined);
  const resolvedCategory = selected?.hit.category ?? talent?.category ?? (record.kind === 'action' ? 'other' : undefined);
  return {
    id: record.id,
    kind: record.reactionEvent || record.observedReaction ? 'reaction' : record.kind === 'damage' ? 'hit' : record.kind,
    ...(action.locked ? { occurred: false }
      : record.kind === 'action' && talent?.category === 'skill' && record.facts?.skillCooldownRemaining?.value === null
        ? { occurred: null } : {}),
    actorId: record.reactionEvent ? record.reactionEvent.triggerActorId ?? null : record.actor,
    targetIds: record.kind === 'damage' || record.observedReaction || record.reactionEvent ? ['target'] : [],
    timeMs: record.timeMs,
    order: record.order,
    actionId: resolvedActionId,
    skillId: resolvedSkillId,
    hitId,
    category: resolvedCategory,
    ...(scoped?.length ? { subjectFacts: scoped } : {}),
    applications: record.damage?.effectApplications ?? record.reactionEvent?.effectApplications,
    reactionId: record.reactionEvent?.family ?? record.observedReaction ?? (reaction && reaction !== 'none' && reaction.trigger === 'record-owner' ? reaction.type : undefined),
    reactionElement: record.reactionEvent?.element ?? record.crystalElement,
    sourceEventIds,
    facts: {
      ...(record.damage ? {
        targetsHit: preset(quantity('count', baseline?.targetsHit ?? DEFAULT_COMBAT_BASELINE.targetsHit)),
        targetsDamaged: preset(quantity('count', 1)),
        nearbyEnemies: preset(quantity('count', 1)),
        targetHpRatio: preset(quantity('scalar', 1)),
      } : {}),
      ...record.facts,
      ...subjectFacts(facts, { kind: 'event' }),
      ...(record.fieldSwitch && { enteredField: { value: { kind: 'boolean', value: true }, provenance: 'derived', sourceRefs: [] } }),
    },
  };
}

function buildNormalizedOrders(timeline: readonly RecordEntry[]): Map<string, number> {
  const normalizedOrderById = new Map<string, number>();
  const nextOrderByTime = new Map<number, number>();
  const sorted = [...timeline].sort((a, b) => a.timeMs - b.timeMs || a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const record of sorted) {
    const floor = nextOrderByTime.get(record.timeMs) ?? 0;
    const effectiveOrder = Math.max(record.order, floor);
    normalizedOrderById.set(record.id, effectiveOrder);
    nextOrderByTime.set(record.timeMs, effectiveOrder + 1);
  }
  return normalizedOrderById;
}

function buildCombatSetup(world: World, builds: Map<string, Build>): StructuredCombatSetup {
  const enemy = world.enemy;
  const targetInputIntervals = world.enemySegments?.length
    ? world.enemySegments.map(segment => ({
        id: segment.id,
        startMs: segment.startMs,
        endMs: segment.endMs,
        inputs: {
          ...(segment.defenseReduction !== undefined ? { defenseReduction: fact(quantity('scalar', segment.defenseReduction)) } : {}),
          ...Object.fromEntries(elements.map(element => ['resistance.' + element, fact(quantity('scalar', segment.resistances[element]))])),
        },
      }))
    : undefined;
  const overrideHorizonMs = Math.max(
    600_000,
    ...world.timeline.map(record => record.timeMs + 1),
    ...(world.stateOverrides ?? []).map(entry => (entry.endMs ?? entry.startMs) + 1),
  );
  const normalizedOrderById = buildNormalizedOrders(world.timeline);
  return {
    targets: [{
      id: 'target',
      inputs: {
        level: enemy ? fact(quantity('count', enemy.level)) : preset(quantity('count', 100)),
        defenseReduction: enemy ? fact(quantity('scalar', enemy.defenseReduction)) : preset(quantity('scalar', 0)),
        ordinaryDamageReduction: fact(quantity('scalar', 0)),
        ...Object.fromEntries(elements.map(element => ['resistance.' + element, enemy ? fact(quantity('scalar', enemy.resistances[element])) : preset(quantity('scalar', 0.1))])),
      },
      facts: {
        targetHpRatio: preset(quantity('scalar', 1)),
        nearbyEnemies: preset(quantity('count', 1)),
      },
      ...(targetInputIntervals ? { inputIntervals: targetInputIntervals } : {}),
    }],
    team: { inputs: {}, facts: {}, actorFacts: {} },
    sources: [],
    factIntervals: resolveStateOverrideSpans(world.stateOverrides ?? [], overrideHorizonMs).map(span => ({
      id: span.override.id,
      subject: { kind: 'actor' as const, id: span.override.actor },
      startMs: span.startMs,
      endMs: span.endMs,
      facts: { [span.override.stateKey]: fact(span.override.value) },
    })),
    buffs: world.buffs ?? [],
    events: world.timeline.map(record => {
      const event = projectCalculationEvent(
        record,
        builds.get(record.actor),
        record.kind === 'action' ? world.actionStates?.find(state => state.actorId === record.actor)?.actions.actions : undefined,
        world.combatBaseline,
      );
      const effectiveOrder = normalizedOrderById.get(record.id);
      return effectiveOrder !== undefined && effectiveOrder !== event.order ? { ...event, order: effectiveOrder } : event;
    }),
  };
}

function attachFieldPresenceStates(world: World, context: CombatContext): void {
  const presence = createFieldPresenceReader(world);
  const members = world.candidate.actors.filter(actor => actor.build);
  for (const [index, record] of world.timeline.entries()) {
    const event = context.events[index];
    const observations = (record.damage?.facts ?? record.reactionEvent?.facts)?.filter(row => row.values.onField?.provenance !== 'preset');
    const states: NonNullable<CalculationEvent['derivedStates']> = { before: {}, after: {} };
    for (const phase of ['before', 'after'] as const) {
      const after = phase === 'after';
      for (const member of members) {
        const reading = presence(member.id, record.timeMs, record.order, after, observations);
        if (!reading) continue;
        states[phase][member.id] = {
          onField: {
            value: reading.value === null ? null : { kind: 'boolean', value: reading.value },
            provenance: reading.source === 'default' ? 'preset' : 'derived',
            sourceRefs: [],
          },
        };
      }
    }
    if (Object.keys(states.before).length || Object.keys(states.after).length) {
      event.derivedStates = states;
    }
  }
}

/** Current project records are explicit query anchors; this function never schedules extra actions or hits. */
export function prepareProjectRuntime(world: World): PreparedRuntime {
  const actors = world.candidate.actors.map(({ id, build, element }) => ({ id, build, element }));
  const builds = new Map(actors.flatMap(actor => actor.build ? [[actor.id, actor.build] as const] : []));
  const dependencies: CalculationBundle[] = world.reactionRules ? [world.reactionRules] : [];
  for (const state of world.actionStates ?? []) {
    const checked = compileCharacterActions(state.actions, builds.get(state.actorId)?.character);
    if (!checked.ok) return { ok: false, issues: checked.diagnostics.map(diagnostic => issue('invalid-input', diagnostic.message)) };
    dependencies.push(checked.bundle);
  }
  const prepared = prepareStructuredBuilds(actors, dependencies, world.sceneEffects);
  if (!prepared.ok) return { ok: false, issues: prepared.diagnostics.map(diagnostic => issue('invalid-input', diagnostic.message)) };
  const setup = buildCombatSetup(world, builds);
  try {
    const context = createStructuredCombatContext(prepared.team, setup);
    const shielded = world.combatBaseline?.shielded ?? DEFAULT_COMBAT_BASELINE.shielded;
    for (const actor of context.actors) {
      actor.facts.hpRatio ??= preset(quantity('scalar', 1));
      actor.facts.shielded ??= preset({ kind: 'boolean', value: shielded });
      actor.facts.nightsoul ??= preset({ kind: 'boolean', value: false });
      actor.facts.nearbyEnemies ??= preset(quantity('count', 1));
    }
    attachFieldPresenceStates(world, context);
    const enemy = world.enemy;
    for (const actor of context.actors) if (builds.has(actor.id)) {
      actor.inputs.defenseIgnore = enemy ? fact(quantity('scalar', enemy.defenseIgnore)) : preset(quantity('scalar', 0));
    }
    for (const [index, record] of world.timeline.entries()) {
      if (record.damage && findBuildHit(builds.get(record.actor), record.damage.hit)?.hit.coordinated) {
        const dealer = onFieldActor(prepared.team, context, { eventId: record.id, targetId: 'target', phase: 'before' });
        context.events[index].actorId = dealer?.id ?? null;
      }
    }
    const runtime: Runtime = {
      team: prepared.team,
      context,
      setup,
      builds,
      sceneEffects: world.sceneEffects,
      projectApplications: new Set<string>(),
      feasibility: [structuredTeamFeasibility(prepared.team)],
    };
    updateHitOccurrences(runtime, world.timeline);
    if (world.effectRevisions?.length) {
      const available = new Set(runtimeEffectViews(runtime, () => true).map(instance => instance.id));
      context.effectRevisions = world.effectRevisions
        .filter(item => available.has(item.instanceId))
        .map(({ instanceId, disabled, value }) => ({ instanceId, disabled, ...(value ? { value: { kind: 'quantity' as const, ...value } } : {}) }));
    }
    return { ok: true, runtime };
  } catch (error) {
    const messages = error instanceof Error && 'issues' in error && Array.isArray(error.issues)
      ? error.issues.map(entry => entry.message as string)
      : [error instanceof Error ? error.message : '计算上下文无效。'];
    return { ok: false, issues: [...new Set(messages)].map(message => issue('invalid-input', message)) };
  }
}

export function evaluateProjectStates(runtime: Runtime, actionStates: NonNullable<Project['actionStates']>): NonNullable<EvaluationResult['actionStateRuns']> {
  const frames: NonNullable<CombatContext['stateFrames']> = [];
  const runs = actionStates.map(({ actorId, actions, startMs, initial }, index) => {
    const state = evaluateStateMachine(runtime.team.program, runtime.context, {
      id: 'project-state-' + index,
      definition: actions.calculation.stateMachine,
      ownerId: actorId,
      targetId: 'target',
      startMs,
      initial,
    });
    frames.push(...state.stateFrames);
    return {
      actorId,
      status: state.execution,
      diagnostics: state.diagnostics,
      requiredInputs: state.requiredInputs,
      variables: state.variables,
      segments: state.segments,
    };
  });
  runtime.context = { ...runtime.context, stateFrames: [...runtime.context.stateFrames ?? [], ...frames] };
  return runs;
}

function directWorld(build: Build, damage?: DamageRequest, enemy?: Enemy): { world: World; record: RecordEntry } {
  const record: RecordEntry = { id: 'query', actor: 'owner', kind: damage ? 'damage' : 'capture', definition: 'query', timeMs: 0, order: 0, ...(damage ? { damage } : {}) };
  return {
    world: {
      combatBaseline: { ...DEFAULT_COMBAT_BASELINE, mode: 'strict' },
      candidate: { id: 'query', actors: [{ id: 'owner', character: 'character', weapon: 'weapon', inputs: {}, build }] },
      timeline: [record],
      enemy,
    },
    record,
  };
}

export function readBuildPanel(input: unknown, conditions: CombatConditions = {}, query?: DamageRequest): AttributePanel {
  const build = buildSchema.safeParse(input);
  if (!build.success || !combatConditionsSchema.safeParse(conditions).success) return emptyPanel([issue('invalid-input', '配装或战斗条件格式无效。')]);
  const { world, record } = directWorld(build.data, query);
  const prepared = prepareProjectRuntime(world);
  return prepared.ok ? readRuntimePanel(prepared.runtime, 'owner', record, conditions, query) : emptyPanel(prepared.issues);
}

/** Read the equipped build with its passive stats, without assuming a combat state. */
export function resolveEquipmentPanel(input: unknown): AttributePanel {
  const parsed = buildSchema.safeParse(input);
  if (!parsed.success) return emptyPanel([issue('invalid-input', '配装格式无效。')]);
  const { world, record } = directWorld(parsed.data);
  const prepared = prepareProjectRuntime(world);
  if (!prepared.ok) return emptyPanel(prepared.issues);
  const { runtime } = prepared;
  const data = compiledData(runtime.team.program)!;
  for (const actor of runtime.context.actors) {
    actor.effects = actor.effects.filter(reference => {
      const effect = data.effects.get(definitionKey(reference))!;
      return effect.trigger.kind === 'permanent' && effect.application === 'always' && !Object.keys(effect.appliesTo).length
        && effect.recipient.role !== 'fact-actor' && (!effect.predicate || !needsCombatContext(effect.predicate))
        && !needsCombatContext(effect.value);
    });
  }
  return readRuntimePanel(runtime, 'owner', record);
}

export function evaluateBuildHit(input: unknown, damageInput: unknown, enemy?: Enemy): DamageResult {
  const build = buildSchema.safeParse(input);
  const damage = damageRequestSchema.safeParse(damageInput);
  if (!build.success || !damage.success) {
    return {
      status: 'invalid',
      value: null,
      panel: readBuildPanel(input),
      parts: { attack: null, multiplier: null, bonus: null, crit: null, defense: null, resistance: null },
      baseDamage: null,
      scaling: [],
      diagnostics: ['当前配装或稳定输出选择无效。'],
      issues: [issue('invalid-input', '当前配装或稳定输出选择无效。')],
    };
  }
  const { world, record } = directWorld(build.data, damage.data, enemy);
  const prepared = prepareProjectRuntime(world);
  if (!prepared.ok) {
    return {
      status: 'invalid',
      value: null,
      panel: emptyPanel(prepared.issues),
      parts: { attack: null, multiplier: null, bonus: null, crit: null, defense: null, resistance: null },
      baseDamage: null,
      scaling: [],
      diagnostics: prepared.issues.map(item => item.message),
      issues: prepared.issues,
    };
  }
  return evaluateRuntimeHit(prepared.runtime, 'owner', record);
}

export interface TimelinePanelReader {
  readAt(actorId: string, timeMs: number): AttributePanel;
}

function buildProbeStateFrames(
  project: Project,
  actionStateRuns: NonNullable<EvaluationResult['actionStateRuns']> | undefined,
  data: NonNullable<ReturnType<typeof compiledData>>,
  probeId: string,
  clampedMs: number,
): NonNullable<CombatContext['stateFrames']> {
  const probeStateFrames: NonNullable<CombatContext['stateFrames']> = [];
  if (!project.actionStates?.length || !actionStateRuns) return probeStateFrames;
  for (const [index, state] of project.actionStates.entries()) {
    const run = actionStateRuns[index];
    const machine = data.stateMachines.get(definitionKey(state.actions.calculation.stateMachine));
    if (!run || !machine) continue;
    const facts: Record<string, CalculationFact> = {};
    for (const stateDef of machine.states) {
      const matched = run.segments?.find(seg =>
        seg.stateKey === stateDef.key && seg.startMs <= clampedMs && (seg.endMs === null || clampedMs < seg.endMs),
      );
      facts[stateDef.key] = {
        value: matched ? matched.value : stateDef.inactiveValue,
        provenance: 'derived',
        sourceRefs: machine.sources,
      };
    }
    if (Object.keys(facts).length) {
      probeStateFrames.push({
        id: `${probeId}:state:${state.actorId}`,
        subject: { kind: 'actor', id: state.actorId },
        eventId: probeId,
        phase: 'after',
        facts,
      });
    }
  }
  return probeStateFrames;
}

/**
 * Prepare a reusable per-project reader for evaluating an actor's in-game character panel
 * at arbitrary timeline timestamps without recompiling the team bundle on every cursor move.
 */
export function createTimelinePanelReader(project: Project): TimelinePanelReader {
  if (!project.candidate.actors.some(actor => actor.build)) {
    return { readAt: () => emptyPanel([issue('unknown', '角色配装尚未明确。')]) };
  }
  const prepared = prepareProjectRuntime(project);
  if (!prepared.ok) {
    return { readAt: () => emptyPanel(prepared.issues) };
  }
  const { runtime } = prepared;
  const actionStateRuns = project.actionStates?.length
    ? evaluateProjectStates(runtime, project.actionStates)
    : undefined;
  const data = compiledData(runtime.team.program)!;
  const presence = createFieldPresenceReader(project);
  const members = project.candidate.actors.filter(actor => actor.build);
  const existingIds = new Set(runtime.context.events.map(event => event.id));
  let probeId = '__timeline-panel-probe__';
  while (existingIds.has(probeId)) probeId += '_';

  return {
    readAt(actorId: string, timeMs: number): AttributePanel {
      if (!runtime.builds.has(actorId)) {
        return emptyPanel([issue('unknown', '角色配装尚未明确。')]);
      }
      const clampedMs = Math.max(0, Math.min(3_600_000, Math.round(Number.isFinite(timeMs) ? timeMs : 0)));
      let maxOrder = -1;
      for (const event of runtime.context.events) {
        if (event.timeMs === clampedMs && event.order > maxOrder) maxOrder = event.order;
      }
      const probeOrder = maxOrder + 1;
      const probeRecord: RecordEntry = {
        id: probeId,
        actor: actorId,
        kind: 'capture',
        definition: 'panel-probe',
        timeMs: clampedMs,
        order: probeOrder,
      };
      const probeEvent = projectCalculationEvent(probeRecord, runtime.builds.get(actorId), undefined, project.combatBaseline);
      const states: NonNullable<CalculationEvent['derivedStates']> = { before: {}, after: {} };
      for (const member of members) {
        const reading = presence(member.id, clampedMs, probeOrder, true);
        if (!reading) continue;
        const onFieldFact: CalculationFact = {
          value: reading.value === null ? null : { kind: 'boolean', value: reading.value },
          provenance: reading.source === 'default' ? 'preset' : 'derived',
          sourceRefs: [],
        };
        states.before[member.id] = { onField: onFieldFact };
        states.after[member.id] = { onField: onFieldFact };
      }
      if (Object.keys(states.after).length) probeEvent.derivedStates = states;

      const probeStateFrames = buildProbeStateFrames(project, actionStateRuns, data, probeId, clampedMs);
      const probeRuntime: Runtime = {
        ...runtime,
        context: {
          ...runtime.context,
          events: [...runtime.context.events, probeEvent],
          ...(probeStateFrames.length
            ? { stateFrames: [...(runtime.context.stateFrames ?? []), ...probeStateFrames] }
            : {}),
        },
      };
      return readRuntimePanel(probeRuntime, actorId, probeRecord, {}, undefined, 'after');
    },
  };
}

/** Read an actor's in-game character panel at an arbitrary timeline timestamp, excluding off-panel and hit-scoped modifiers. */
export function readTimelinePanelAt(project: Project, actorId: string, timeMs: number): AttributePanel {
  return createTimelinePanelReader(project).readAt(actorId, timeMs);
}

export function projectBuffContext(project: Project, includeInstances = false) {
  const prepared = prepareProjectRuntime(project);
  if (!prepared.ok) return;
  if (project.actionStates?.length) {
    evaluateProjectStates(prepared.runtime, project.actionStates);
    updateHitOccurrences(prepared.runtime, project.timeline);
  }
  const { events, factIntervals } = prepared.runtime.context;
  const instances = new Map<string, RuntimeEffectInstance[]>();
  if (includeInstances) {
    const data = compiledData(prepared.runtime.team.program)!;
    for (const instance of collectEffectInstances(data, prepared.runtime.context, 'target', () => true)) {
      const key = calculationEffectInstanceId(instance.owner.id, instance.definition.identity, null);
      const list = instances.get(key) ?? [];
      list.push(instance);
      instances.set(key, list);
    }
  }
  return {
    events,
    factIntervals,
    instances,
    teamFacts: prepared.runtime.context.team.facts,
    stateFrames: prepared.runtime.context.stateFrames,
    sceneGrants: grantedSceneEffects(prepared.runtime.team),
  };
}

export interface SingleHitEvalRequest {
  project: Project;
  actorId: string;
  recordId: string;
  includeEffects?: boolean;
}

export interface SingleHitEvalResult {
  status: DamageResult['status'];
  value: number | null;
  real: DamageResult;
  effectInstances?: EffectInstance[];
}

function applyHitTargetCountOverride(record: RecordEntry, real: DamageResult): { value: number | null; real: DamageResult } {
  if (!record.damage) return { value: real.value, real };
  const facts = { ...record.facts, ...subjectFacts(record.damage.facts, { kind: 'event' }) };
  const hit = facts.targetsHit?.value;
  const damaged = facts.targetsDamaged?.value;
  const zero = (hit?.kind === 'quantity' && hit.value === 0) || (damaged?.kind === 'quantity' && damaged.value === 0);
  if (zero) {
    return {
      value: 0,
      real: {
        ...real,
        value: 0,
        diagnostics: [...real.diagnostics, '已记录未命中或没有目标受到伤害；上方公式保留理论单次命中值。'],
      },
    };
  }
  const unknown = (facts.targetsHit && hit === null && !(damaged?.kind === 'quantity' && damaged.value > 0))
    || (facts.targetsDamaged && damaged === null);
  if (unknown) {
    return {
      value: null,
      real: { ...real, status: real.status === 'complete' ? 'partial' : real.status, value: null },
    };
  }
  return { value: real.value, real };
}

/**
 * Lightweight single-hit evaluator for calculator and point queries.
 * Skips timeline sorting, full trace-to-reads projection, and cross-timeline objective checks.
 */
export function evaluateSingleHit(input: SingleHitEvalRequest): SingleHitEvalResult {
  const prepared = prepareProjectRuntime(input.project);
  if (!prepared.ok) {
    const panel = emptyPanel(prepared.issues);
    const real: DamageResult = {
      status: prepared.issues.some(item => item.code === 'invalid-input') ? 'invalid' : 'partial',
      value: null,
      panel,
      parts: { attack: null, multiplier: null, bonus: null, crit: null, defense: null, resistance: null },
      baseDamage: null,
      scaling: [],
      diagnostics: prepared.issues.map(item => item.message),
      issues: prepared.issues,
    };
    return { status: real.status, value: null, real };
  }
  const { runtime } = prepared;
  if (input.project.actionStates?.length) {
    evaluateProjectStates(runtime, input.project.actionStates);
    updateHitOccurrences(runtime, input.project.timeline);
  }
  const record = input.project.timeline.find(entry => entry.id === input.recordId);
  if (!record) {
    const missingIssue = issue('unknown', `未找到伤害记录：${input.recordId}`);
    const real: DamageResult = {
      status: 'partial',
      value: null,
      panel: emptyPanel([missingIssue]),
      parts: { attack: null, multiplier: null, bonus: null, crit: null, defense: null, resistance: null },
      baseDamage: null,
      scaling: [],
      diagnostics: [missingIssue.message],
      issues: [missingIssue],
    };
    return { status: 'partial', value: null, real };
  }
  const rawReal = evaluateRuntimeHit(runtime, input.actorId, record);
  const { value, real } = applyHitTargetCountOverride(record, rawReal);
  const effectInstances = input.includeEffects ? runtimeEffectViews(runtime, () => true) : undefined;
  return {
    status: real.status,
    value: value !== null && Number.isFinite(value) ? value : null,
    real,
    ...(effectInstances ? { effectInstances } : {}),
  };
}

export interface SingleHitScalarEvaluator {
  evaluateScalar(
    record: RecordEntry,
    buffs?: Project['buffs'],
    effectRevisions?: Project['effectRevisions'],
  ): number | null;
}

/**
 * Trace-free, panel-free scalar single-hit evaluator that compiles the team once and
 * reuses the validated CombatContext across rapid buff/fact mutations (e.g. reverse damage search).
 */
export function createSingleHitScalarEvaluator(baseProject: Project): SingleHitScalarEvaluator | null {
  const baseWorld: World = {
    combatBaseline: baseProject.combatBaseline, candidate: baseProject.candidate, timeline: [],
    stateOverrides: baseProject.stateOverrides, buffs: [], enemy: baseProject.enemy,
    enemySegments: baseProject.enemySegments, reactionRules: baseProject.reactionRules,
    actionStates: baseProject.actionStates, sceneEffects: baseProject.sceneEffects,
  };
  const prepared = prepareProjectRuntime(baseWorld);
  if (!prepared.ok) return null;
  const baseRuntime = prepared.runtime, data = compiledData(baseRuntime.team.program);
  if (!data) return null;

  return {
    evaluateScalar(record, buffs, effectRevisions): number | null {
      if (record.damage) {
        const facts = { ...record.facts, ...subjectFacts(record.damage.facts, { kind: 'event' }) };
        const hitVal = facts.targetsHit?.value, dmgVal = facts.targetsDamaged?.value;
        if ((hitVal?.kind === 'quantity' && hitVal.value === 0) || (dmgVal?.kind === 'quantity' && dmgVal.value === 0)) return 0;
        if ((facts.targetsHit && hitVal === null && !(dmgVal?.kind === 'quantity' && dmgVal.value > 0)) || (facts.targetsDamaged && dmgVal === null)) return null;
      }

      const build = baseRuntime.builds.get(record.actor);
      const event = projectCalculationEvent(record, build, undefined, baseProject.combatBaseline);
      const normalizedRevisions = effectRevisions?.length
        ? effectRevisions.map(({ instanceId, disabled, value }) => ({ instanceId, disabled, ...(value ? { value: { kind: 'quantity' as const, ...value } } : {}) }))
        : undefined;
      const context: CombatContext = { ...baseRuntime.context, events: [event], buffs: buffs ?? [], effectRevisions: normalizedRevisions };
      if (!baseProject.stateOverrides?.length && !record.fieldSwitch) {
        const observations = (record.damage?.facts ?? record.reactionEvent?.facts)?.filter(row => row.values.onField?.provenance !== 'preset');
        const before: Record<string, Record<string, CalculationFact>> = {}, after: Record<string, Record<string, CalculationFact>> = {};
        for (const actorId of baseRuntime.builds.keys()) {
          const obs = observations?.find(row => row.subject.kind === 'actor' && row.subject.id === actorId)?.values.onField;
          const factEntry: CalculationFact = { value: { kind: 'boolean', value: obs?.value?.kind === 'boolean' ? obs.value.value : actorId === record.actor }, provenance: obs ? 'derived' : 'preset', sourceRefs: [] };
          before[actorId] = { onField: factEntry }; after[actorId] = { onField: factEntry };
        }
        event.derivedStates = { before, after };
      } else {
        attachFieldPresenceStates({ ...baseWorld, timeline: [record], buffs, effectRevisions }, context);
      }
      const evalRuntime: Runtime = { ...baseRuntime, context };
      if (baseProject.actionStates?.length) {
        evaluateProjectStates(evalRuntime, baseProject.actionStates);
        updateHitOccurrences(evalRuntime, [record]);
      }

      if (record.sceneHit) {
        const res = evaluateRuntimeHit(evalRuntime, record.actor, record);
        return res.value !== null && Number.isFinite(res.value) ? res.value : null;
      }
      if (record.reactionEvent) {
        const family = record.reactionEvent.family, builtinRef = (id: string) => ({ namespace: 'builtin' as const, id });
        if (isTransformative(family) ? !data.attributes.has(definitionKey(builtinRef('attribute.reaction.' + family + '.coefficient'))) : !data.aggregates.has(definitionKey(builtinRef(family)))) return null;
        const output = reactionOccurrence(record.id, record.reactionEvent, id => buildProjectFrame(evalRuntime, id, record).frame, id => data.attributes.has(definitionKey(builtinRef('attribute.' + id))));
        const total = evaluateStructuredReaction(baseRuntime.team, context, output).totals.all;
        return total.state === 'known' && total.value.kind === 'quantity' && Number.isFinite(total.value.value) ? total.value.value : null;
      }

      const damage = record.damage;
      if (!damage || !build) return null;
      const selected = findBuildHit(build, damage.hit);
      if (!selected) return null;
      const { talent, hit } = selected;
      if (hit.coordinated || (damage.hitOrdinal !== undefined && damage.hitOrdinal > (hit.selection?.repetitions ?? 0)) || (talent?.noIndependentDamage && hit.origin !== 'triggered') || (hit.snapshot?.sourceKind && damage.capture?.recordId)) {
        const res = evaluateRuntimeHit(evalRuntime, record.actor, record);
        return res.value !== null && Number.isFinite(res.value) ? res.value : null;
      }
      if (damage.reaction !== null && damage.reaction !== 'none' && damage.reaction.trigger === null) return null;
      const reactionMode = damage.reaction === null ? null : damage.reaction === 'none' ? 'none' : damage.reaction.type;
      if (hit.reactions === false && reactionMode && reactionMode !== 'none') return null;

      const { frame } = buildProjectFrame(evalRuntime, record.actor, record);
      const family = authoredHit(build.character.metadata, talent?.id, hit.id)?.family;
      const selectedFamily = typeof family === 'string' ? family : !talent ? Object.keys(hit.damage)[0] : 'ordinary';
      const output = hit.damage[selectedFamily];
      if (!output) return null;
      const element = frame.hit?.element ?? hit.element;
      const invocation = selectedFamily === 'ordinary' && element !== hit.element ? ordinaryHitInvocation({ ...hit, element }, output.predicate) : output;
      const critFact: CalculationFact = hit.critical === 'always'
        ? { value: { kind: 'enum', value: 'critical' }, provenance: 'derived', sourceRefs: hit.sources }
        : damage.crit === null
          ? { value: { kind: 'enum', value: 'expected' }, provenance: 'preset', sourceRefs: [] }
          : { value: { kind: 'enum', value: damage.crit }, provenance: 'explicit', sourceRefs: [] };
      const reactionFact: CalculationFact = reactionMode === null
        ? { value: { kind: 'enum', value: 'none' }, provenance: 'preset', sourceRefs: [] }
        : { value: { kind: 'enum', value: reactionMode }, provenance: 'explicit', sourceRefs: [] };
      const evalFrame: CombatFrame = {
        ...frame, ownerId: record.actor, recipientId: record.actor, contributorId: null,
        facts: { ...frame.facts, critMode: critFact, reactionMode: reactionFact },
        hit: { skillId: talent?.id ?? null, hitId: hit.id, element, category: hit.category, family: selectedFamily, origin: hit.origin, reactionId: reactionMode && reactionMode !== 'none' ? reactionMode : null },
      };

      const session = new CalculationSession(invocation.formula, true);
      const evaluator = new BoundEvaluator(baseRuntime.team.program, data, context, invocation, session, evalFrame);
      const readFrame: RuntimeReadFrame = { ...evalFrame, excluded: emptyExcluded, instance: null };
      if (invocation.predicate) {
        const compiled = data.formulas.get(definitionKey(invocation.formula));
        if (!compiled) return null;
        const gate = resolveInvocationPredicateGate(evaluator.binding(invocation.predicate, { ...readFrame, ignorePresets: true }, originOf(compiled.definition, '/invocation/predicate'), 0), session);
        if (gate.kind === 'passthrough') return gate.value.state === 'known' && gate.value.value.kind === 'quantity' && Number.isFinite(gate.value.value.value) ? gate.value.value.value : null;
        if (gate.kind === 'invalid-type') return null;
        if (gate.kind === 'excluded') {
          const outType = compiled.definition.outputs[invocation.output]?.type;
          return outType?.kind === 'quantity' && outType.unit === 'damage' ? 0 : null;
        }
      }
      const out = evaluator.formula(invocation.formula, invocation.bindings, invocation.output, readFrame, 0, true).outputs[invocation.output];
      return out?.state === 'known' && out.value.kind === 'quantity' && Number.isFinite(out.value.value) ? out.value.value : null;
    },
  };
}
