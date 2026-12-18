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
  type CalculationTraceNode,
  type CombatContext,
  type CombatFrame,
  type EvaluatedValue,
  type Project,
} from '@leyline/schema';
import { authoredHit, ordinaryHitInvocation } from '@leyline/schema/hit-bindings';
import { onFieldActor } from '../../calculation/build/build-context';
import { calculationBudgets, compiledData, type CompiledData } from '../../calculation/core/compile';
import {
  evaluateProjectStates,
  prepareProjectRuntime,
  runtimeEffectViews,
  updateHitOccurrences,
  type ProjectRuntime,
} from '../../calculation/project/project';
import { buildProjectFrame } from '../../calculation/project/project-frame';
import { reactionOccurrence } from '../../calculation/project/project-reaction';
import { evaluateSceneHit } from '../../calculation/project/project-scene-hit';
import { evaluateBoundAggregate } from '../../calculation/runtime/bound-aggregate';
import {
  evaluateCombatBindings,
  prepareBoundEvaluator,
  type PreparedBoundEvaluation,
} from '../../calculation/runtime/context';
import { validateContextDefinitions } from '../../calculation/runtime/context-validation';
import { resolveCombatHitElement } from '../../calculation/runtime/party-infusion';

export const DELTA_EPSILON = 1e-6;

export type RecordEntry = Project['timeline'][number];

export type AnalysisCritMode = 'expected' | 'critical' | 'noncritical';

export interface PrepareHitsOptions {
  /** Override crit mode across all prepared hits (e.g. 'expected' for dynamic timeline analysis). */
  forceCritMode?: AnalysisCritMode;
}

export interface PreparedHitsContext {
  expanded: Project;
  records: readonly RecordEntry[];
  runtime: ProjectRuntime;
  data: CompiledData;
  availableInstanceIds: Set<string>;
  setEffectRevisions: (revisions: CombatContext['effectRevisions']) => void;
  evaluateEach: () => (number | null)[];
  evaluate: () => number | null;
}

export interface PreparedHitContext extends PreparedHitsContext {
  record: RecordEntry;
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

function applyForcedCritMode(record: RecordEntry, mode: AnalysisCritMode | undefined): RecordEntry {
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

function normalizeRecordIds(recordIdOrIds: string | readonly string[]): string[] {
  if (typeof recordIdOrIds === 'string') return [recordIdOrIds];
  return [...new Set(recordIdOrIds)];
}

function buildPreparedHitEvaluator(
  runtime: ProjectRuntime,
  data: CompiledData,
  record: RecordEntry,
  validation: ReturnType<typeof validateContextDefinitions> | null,
  boundEvaluators: PreparedBoundEvaluation[],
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

  if (!validation || validation.diagnostics.length) return () => null;

  if (record.reactionEvent) {
    const family = record.reactionEvent.family;
    const supported = isTransformative(family)
      ? data.attributes.has(definitionKey({ namespace: 'builtin', id: `attribute.reaction.${family}.coefficient` }))
      : data.aggregates.has(definitionKey({ namespace: 'builtin', id: family }));
    if (!supported) return () => null;
    const output = reactionOccurrence(
      record.id,
      record.reactionEvent,
      id => buildProjectFrame(runtime, id, record, {}).frame,
      id => data.attributes.has(definitionKey({ namespace: 'builtin', id: `attribute.${id}` })),
    );
    const computation = output.computation;
    if (computation.kind === 'formula') {
      const prepared = prepareBoundEvaluator(
        runtime.team.program,
        runtime.context,
        computation.invocation,
        computation.frame,
        { limits: { trace: calculationBudgets.trace - 2 } },
        validation,
      );
      if (!prepared) return () => null;
      boundEvaluators.push(prepared);
      return () => {
        const total = prepared.evaluateFormula();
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

  const { frame } = buildProjectFrame(runtime, record.actor, record, {});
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

  const prepared = prepareBoundEvaluator(
    runtime.team.program,
    runtime.context,
    invocation,
    resolvedFrame,
    { limits: { trace: calculationBudgets.trace - 2 } },
    validation,
  );
  if (!prepared) return () => null;
  boundEvaluators.push(prepared);

  return () => {
    const total = prepared.evaluateFormula();
    return total.state === 'known' && total.value.kind === 'quantity' ? total.value.value : null;
  };
}

export function prepareExpandedHits(
  project: Project,
  recordIdOrIds: string | readonly string[],
  options?: PrepareHitsOptions,
): PreparedHitsContext | null {
  const parsed = projectSchema.safeParse(project);
  if (!parsed.success) return null;

  const expanded = parsed.data;
  const ids = normalizeRecordIds(recordIdOrIds);
  if (!ids.length) return null;

  const recordById = new Map(expanded.timeline.map(entry => [entry.id, entry]));
  const rawRecords: RecordEntry[] = [];
  for (const id of ids) {
    const record = recordById.get(id);
    if (!record || record.kind !== 'damage' || (!record.damage && !record.sceneHit && !record.reactionEvent)) {
      return null;
    }
    rawRecords.push(record);
  }

  const prepared = prepareProjectRuntime(expanded);
  if (!prepared.ok) return null;
  const { runtime } = prepared;

  if (expanded.actionStates?.length) {
    evaluateProjectStates(runtime, expanded.actionStates);
    updateHitOccurrences(runtime, expanded.timeline);
  }

  const data = compiledData(runtime.team.program);
  if (!data) return null;

  const availableInstanceIds = new Set(runtimeEffectViews(runtime, () => true).map(view => view.id));
  if (expanded.effectRevisions?.length) {
    const filtered = expanded.effectRevisions
      .filter(item => availableInstanceIds.has(item.instanceId))
      .map(({ instanceId, disabled, value }) => ({
        instanceId,
        disabled,
        ...(value ? { value: { kind: 'quantity' as const, ...value } } : {}),
      }));
    runtime.context.effectRevisions = filtered.length ? filtered : undefined;
  } else {
    runtime.context.effectRevisions = undefined;
  }

  let validation: ReturnType<typeof validateContextDefinitions> | null = null;
  const needsContextValidation = rawRecords.some(record => !record.sceneHit && checkHitOutcome(record) === 'proceed');
  if (needsContextValidation) {
    const parsedContext = combatContextSchema.safeParse(runtime.context);
    if (parsedContext.success) {
      runtime.context = parsedContext.data;
      validation = validateContextDefinitions(data, runtime.context);
    }
  }

  const records = rawRecords.map(record => applyForcedCritMode(record, options?.forceCritMode));
  const boundEvaluators: PreparedBoundEvaluation[] = [];
  const evaluators = records.map(record =>
    buildPreparedHitEvaluator(runtime, data, record, validation, boundEvaluators),
  );

  const setEffectRevisions = (revisions: CombatContext['effectRevisions']) => {
    runtime.context.effectRevisions = revisions;
    for (let i = 0; i < boundEvaluators.length; i++) {
      boundEvaluators[i].setEffectRevisions(revisions);
    }
  };

  const evaluateEach = (): (number | null)[] => {
    const values: (number | null)[] = new Array(evaluators.length);
    for (let i = 0; i < evaluators.length; i++) {
      values[i] = evaluators[i]();
    }
    return values;
  };

  const evaluate = (): number | null => {
    let total = 0;
    for (let i = 0; i < evaluators.length; i++) {
      const value = evaluators[i]();
      if (value === null || !Number.isFinite(value)) return null;
      total += value;
    }
    return Number.isFinite(total) ? total : null;
  };

  return {
    expanded,
    records,
    runtime,
    data,
    availableInstanceIds,
    setEffectRevisions,
    evaluateEach,
    evaluate,
  };
}

export function prepareExpandedHit(
  project: Project,
  recordId: string,
  options?: PrepareHitsOptions,
): PreparedHitContext | null {
  const prepared = prepareExpandedHits(project, [recordId], options);
  if (!prepared) return null;
  return {
    ...prepared,
    record: prepared.records[0],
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
