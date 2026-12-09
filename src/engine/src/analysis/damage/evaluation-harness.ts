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
  type EvaluatedValue,
  type Project,
} from '@leyline/schema';
import { authoredHit, ordinaryHitInvocation } from '@leyline/schema/hit-bindings';
import { onFieldActor } from '../../calculation/build/build-context';
import { calculationBudgets, compiledData, type CompiledData } from '../../calculation/core/compile';
import { accumulateHealingHits } from '../../calculation/project/accumulated-hits';
import { expandCastExits, resolveCombatChanges } from '../../calculation/project/combat-changes';
import { resolveTriggeredHits } from '../../calculation/project/coordinated-hits';
import {
  evaluateProjectStates,
  prepareProjectRuntime,
  resolveSnapshotCaptures,
  updateHitOccurrences,
  type ProjectRuntime,
} from '../../calculation/project/project';
import { reactionOccurrence } from '../../calculation/project/project-reaction';
import { evaluateSceneHit } from '../../calculation/project/project-scene-hit';
import { resolveSummons } from '../../calculation/project/summons';
import { resolveTalentHealing } from '../../calculation/project/talent-healing';
import { evaluateBoundAggregate } from '../../calculation/runtime/bound-aggregate';
import { evaluateCombatBindings, interpretBoundFormula } from '../../calculation/runtime/context';
import { validateContextDefinitions } from '../../calculation/runtime/context-validation';
import { collectEffectInstances } from '../../calculation/runtime/effects';
import { resolveCombatHitElement } from '../../calculation/runtime/party-infusion';
import { createCombatStateReader } from '../../timeline/combat-state';

export const DELTA_EPSILON = 1e-6;

export type RecordEntry = Project['timeline'][number];

export interface PreparedHitContext {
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

export function prepareExpandedHit(project: Project, recordId: string): PreparedHitContext | null {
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

export function evaluatedNumeric(value: EvaluatedValue | undefined): number | null {
  if (!value || value.state !== 'known' || value.value.kind !== 'quantity') {
    return null;
  }
  return Number.isFinite(value.value.value) ? value.value.value : null;
}

export function traceNodeNumeric(node: CalculationTraceNode | undefined): number | null {
  if (!node || node.state !== 'known' || node.value?.kind !== 'quantity') return null;
  return Number.isFinite(node.value.value) ? node.value.value : null;
}

export function collectFormulaNodes(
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

export function collectDependencyNodes(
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
