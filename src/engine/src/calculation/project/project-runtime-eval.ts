import { authoredHit } from '@leyline/schema/hit-bindings';
import { isTransformative } from '@leyline/schema';
import {
  definitionKey,
  elements,
  findBuildHit,
  statKeys,
  talentParameterAt,
  type AttributePanel,
  type CalculationAssumption,
  type CalculationBinding,
  type CalculationIssue,
  type CalculationTraceNode,
  type CombatConditions,
  type CombatFrame,
  type DamageResult,
  type Project,
  type StatKey,
  type StructuredDamageEvaluation,
  type Value,
} from '@leyline/schema';
import { computeBuildStaticBreakdown, evaluateStructuredHit, evaluateStructuredReaction } from '../build/build-context';
import { compiledData } from '../core/compile';
import { evaluateCombatBindings, type BoundAttributeReader } from '../runtime/context';
import { damageBreakdown, lastTrace } from '../runtime/damage-view';
import { buildProjectFrame, collectTraceAssumptions, mergeAssumptions, type ProjectRuntime } from './project-frame';
import { reactionOccurrence } from './project-reaction';
import { evaluateSceneHit } from './project-scene-hit';

type RecordEntry = Project['timeline'][number];
const quantity = (unit: Extract<Value, { kind: 'quantity' }>['unit'], value: number): Value => ({ kind: 'quantity', unit, value });
const ref = (id: string) => ({ namespace: 'builtin' as const, id });
const issue = (code: CalculationIssue['code'], message: string): CalculationIssue => ({ code, message });

export function emptyPanel(issues: CalculationIssue[]): AttributePanel {
  return {
    status: issues.some(item => item.code === 'invalid-input') ? 'invalid' : 'partial',
    stats: Object.fromEntries(statKeys.map(key => [key, null])) as AttributePanel['stats'],
    contributions: [],
    categoryModifiers: [],
    diagnostics: issues.map(item => item.message),
    issues,
  };
}

export function recordedAttackApplies(runtime: ProjectRuntime, record: RecordEntry): boolean | undefined {
  const found = findBuildHit(runtime.builds.get(record.actor), record.damage?.hit);
  if (!found?.talent || found.hit.coordinated || record.reactionEvent) return false;
  const event = runtime.context.events.find(entry => entry.id === record.id);
  return event?.occurred === null ? undefined : !!event && event.occurred !== false;
}

export function updateHitOccurrences(runtime: ProjectRuntime, timeline: RecordEntry[]) {
  const events = new Map(runtime.context.events.map(event => [event.id, event]));
  for (const record of [...timeline].sort((a, b) => a.timeMs - b.timeMs || a.order - b.order || a.id.localeCompare(b.id))) {
    if (!record.damage) continue;
    const found = findBuildHit(runtime.builds.get(record.actor), record.damage.hit);
    if (!found) continue;
    const outputs = Object.values(found.hit.damage);
    if (!outputs.length || outputs.some(output => !output.predicate)) continue;
    const event = events.get(record.id)!;
    const dealer = found.hit.coordinated ? event.actorId : record.actor;
    const { frame } = buildProjectFrame(runtime, dealer ?? record.actor, record);
    if (found.hit.coordinated) frame.contributorId = record.actor;
    const states = outputs.map(output => evaluateCombatBindings(runtime.team.program, runtime.context, { active: output.predicate! }, frame).outputs.active);
    event.occurred = states.some(state => state.state === 'known' && state.value.kind === 'boolean' && state.value.value)
      ? true : states.every(state => state.state === 'known') ? false : true;
  }
}

function collectPanelEffectValues(
  trace: Map<string, CalculationTraceNode>,
  roots: readonly string[],
  actorId: string,
  recordId: string,
  phase: CombatFrame['phase'],
): NonNullable<AttributePanel['effectValues']> {
  const effectValues = new Map<string, NonNullable<AttributePanel['effectValues']>[number]>();
  const pending = [...roots];
  const visited = new Set<string>();
  while (pending.length) {
    const id = pending.pop()!;
    if (visited.has(id)) continue;
    visited.add(id);
    const node = trace.get(id);
    if (!node) continue;
    pending.push(...node.dependencies);
    const context = node.context;
    if (node.kind !== 'effect' || !context?.effectInstanceId || context.recipientId !== actorId || context.eventId !== recordId || context.phase !== phase) continue;
    const value = node.value?.kind === 'quantity' ? node.value : undefined;
    effectValues.set(JSON.stringify([context.effectInstanceId, node.nodeId]), {
      instanceId: context.effectInstanceId,
      modifierId: node.nodeId,
      value: value?.value ?? null,
      unit: value?.unit,
    });
  }
  return [...effectValues.values()];
}

function buildPanelTrace(
  trace: Map<string, CalculationTraceNode>,
  allTrace: CalculationTraceNode[],
  outputs: Record<string, { traceId: string } | undefined>,
): NonNullable<AttributePanel['panelTrace']> {
  const visited = new Set<string>();
  const pending = statKeys.flatMap(key => {
    const traceId = outputs[key]?.traceId;
    return traceId ? [traceId] : [];
  });
  while (pending.length) {
    const id = pending.pop()!;
    if (visited.has(id)) continue;
    visited.add(id);
    const node = trace.get(id);
    if (node) pending.push(...node.dependencies);
  }
  return {
    outputs: Object.fromEntries(statKeys.flatMap(key => {
      const traceId = outputs[key]?.traceId;
      return traceId ? [[key, traceId]] : [];
    })),
    trace: allTrace.filter(node => visited.has(node.id)),
  };
}

export function readRuntimePanel(
  runtime: ProjectRuntime,
  actorId: string,
  record: RecordEntry,
  conditions: CombatConditions = {},
  query = record.damage,
  phase: CombatFrame['phase'] = 'before',
): AttributePanel {
  const build = runtime.builds.get(actorId);
  if (!build) return emptyPanel([issue('unknown', '角色配装尚未明确。')]);
  const { frame, assumptions: frameAssumptions } = buildProjectFrame(runtime, actorId, record, conditions, query, phase);
  const data = compiledData(runtime.team.program)!;
  const keys = [...new Set([
    ...statKeys,
    ...[...data.attributes.values()]
      .filter(attribute => (attribute.scope === 'actor' || frame.hit && attribute.scope === 'hit')
        && attribute.identity.namespace === 'builtin'
        && attribute.identity.id.startsWith('attribute.'))
      .map(attribute => attribute.identity.id.slice('attribute.'.length)),
  ])];
  const bindings: Record<string, CalculationBinding> = Object.fromEntries(keys.map(key => [
    key,
    { kind: 'attribute', actor: { role: 'owner' }, key: build.character.attributes.outputs[key as StatKey] ?? ref('attribute.' + key), at: { kind: 'current', phase: 'same' } },
  ]));
  const target = frame.hit && runtime.context.targets.find(entry => entry.id === frame.targetId);
  if (target) {
    for (const element of elements) {
      const id = 'target.resistance.' + element;
      if (target.inputs['resistance.' + element] && data.attributes.has(definitionKey(ref(id)))) {
        bindings[id] = { kind: 'enemy', key: ref(id), at: { kind: 'current', phase: 'same' } };
      }
    }
  }
  for (const effect of frame.hit ? data.effects.values() : []) {
    if (effect.target.kind !== 'attribute') continue;
    const effectTarget = effect.target.attribute;
    if (!effectTarget.id.startsWith('target.') || data.attributes.get(definitionKey(effectTarget))?.scope !== 'target') continue;
    bindings[effectTarget.id] = { kind: 'enemy', key: effectTarget, at: { kind: 'current', phase: 'same' } };
  }
  const read = evaluateCombatBindings(runtime.team.program, runtime.context, bindings, frame, { excludeOffPanel: !frame.hit });
  const panel = emptyPanel([]);
  const trace = new Map(read.trace.map(node => [node.id, node]));
  const effectValues = collectPanelEffectValues(trace, Object.values(read.outputs).map(value => value.traceId), actorId, record.id, phase);
  if (effectValues.length) panel.effectValues = effectValues;
  panel.attributes = Object.fromEntries(Object.entries(read.outputs).map(([key, value]) => [
    key,
    value.state === 'known' && value.value.kind === 'quantity' ? value.value.value : null,
  ]));
  for (const key of statKeys) {
    const value = read.outputs[key];
    panel.stats[key] = value?.state === 'known' && value.value.kind === 'quantity' ? value.value.value : null;
  }
  panel.issues = read.diagnostics.map(diagnostic => ({
    code: diagnostic.code === 'missing-fact' ? 'unknown' : 'invalid-input',
    message: diagnostic.message,
    affects: diagnostic.affectedOutputIds.filter(key => statKeys.includes(key as StatKey)).map(stat => ({ stat: stat as StatKey })),
  }));
  panel.status = read.execution;
  panel.diagnostics = panel.issues.map(item => item.message);
  const actor = runtime.context.actors.find(entry => entry.id === actorId)!;
  const white = (key: string) => {
    const value = actor.inputs[key]?.value;
    return value?.kind === 'quantity' ? value.value : NaN;
  };
  panel.baseStats = { hp: white('whiteHp'), attack: white('whiteAttack'), defense: white('whiteDefense') };
  panel.staticBreakdown = computeBuildStaticBreakdown(build);
  panel.panelTrace = buildPanelTrace(trace, read.trace, read.outputs);
  const panelAssumptions = mergeAssumptions(frameAssumptions, read.assumptions);
  if (panelAssumptions.length) panel.assumptions = panelAssumptions;
  return panel;
}

export function needsCombatContext(binding: CalculationBinding): boolean {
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
      return Object.values(binding.inputs).some(needsCombatContext);
    default:
      return true;
  }
}

function resultIssues(result: StructuredDamageEvaluation): CalculationIssue[] {
  return result.diagnostics
    .filter(diagnostic => diagnostic.affectedOutputIds.length || ['budget', 'unreviewed-mechanism'].includes(diagnostic.code) || result.execution === 'invalid')
    .map(diagnostic => issue(
      diagnostic.code === 'missing-fact' ? 'unknown' : diagnostic.code === 'unreviewed-mechanism' ? 'unsupported' : 'invalid-input',
      diagnostic.message,
    ));
}

function resultValues(result: StructuredDamageEvaluation, pending = false): Pick<DamageResult, 'value'> {
  const value = result.totals.all;
  return { value: !pending && value.state === 'known' && value.value.kind === 'quantity' ? value.value.value : null };
}

function defaultEnemyAssumption(target: ProjectRuntime['context']['targets'][number] | undefined): CalculationAssumption[] {
  return target?.inputs.level?.provenance === 'preset'
    ? [{ category: 'hit-setup', subject: 'target', key: 'enemy', value: quantity('count', 100), label: '默认敌人（100级、全抗性10%）' }]
    : [];
}

function evaluateReactionHit(
  runtime: ProjectRuntime,
  actorId: string,
  record: RecordEntry,
  conditions: CombatConditions,
  empty: (issues: CalculationIssue[]) => DamageResult,
  attributeReader?: BoundAttributeReader,
): DamageResult {
  const program = compiledData(runtime.team.program)!;
  const family = record.reactionEvent!.family;
  if (isTransformative(family)
    ? !program.attributes.has(definitionKey(ref('attribute.reaction.' + family + '.coefficient')))
    : !program.aggregates.has(definitionKey(ref(family)))) {
    return empty([issue('unknown', '尚未提供此反应的求值规则。')]);
  }
  const output = reactionOccurrence(
    record.id,
    record.reactionEvent!,
    id => buildProjectFrame(runtime, id, record, id === actorId ? conditions : {}).frame,
    id => program.attributes.has(definitionKey(ref('attribute.' + id))),
  );
  const result = evaluateStructuredReaction(runtime.team, runtime.context, output, attributeReader);
  const target = runtime.context.targets.find(entry => entry.id === 'target');
  const reactionAssumptions = mergeAssumptions(
    defaultEnemyAssumption(target),
    collectTraceAssumptions(actorId, result.trace),
    result.assumptions,
  );
  return {
    ...empty(resultIssues(result)),
    status: result.execution,
    ...resultValues(result),
    structured: result,
    ...(reactionAssumptions.length ? { assumptions: reactionAssumptions } : {}),
  };
}

export function evaluateRuntimeHit(
  runtime: ProjectRuntime,
  actorId: string,
  record: RecordEntry,
  conditions: CombatConditions = {},
  attributeReader?: BoundAttributeReader,
): DamageResult {
  if (record.sceneHit) return evaluateSceneHit(runtime.sceneEffects, record.sceneHit, record.timeMs, emptyPanel([]));
  const damage = record.damage;
  const build = runtime.builds.get(actorId);
  const panel = readRuntimePanel(runtime, actorId, record, conditions);
  const empty = (issues: CalculationIssue[]): DamageResult => ({
    status: issues.some(item => item.code === 'invalid-input') ? 'invalid' : 'partial',
    value: null,
    panel,
    parts: { attack: panel.stats.attack, multiplier: null, bonus: null, crit: null, defense: null, resistance: null },
    baseDamage: null,
    scaling: [],
    diagnostics: issues.map(item => item.message),
    issues,
  });
  if (record.reactionEvent) {
    return evaluateReactionHit(runtime, actorId, record, conditions, empty, attributeReader);
  }
  if (!damage || !build) return empty([issue('unknown', '尚未选择角色和明确输出。')]);
  const { frame, assumptions: frameAssumptions } = buildProjectFrame(runtime, actorId, record, conditions);
  const { ownerId, recipientId, contributorId, hit: metadata, ...requestFrame } = frame;
  const selected = findBuildHit(build, damage.hit);
  const skill = selected?.talent;
  const hit = selected?.hit;
  if (hit?.snapshot?.sourceKind && damage.capture?.recordId) {
    const source = runtime.context.events.find(event => event.id === damage.capture!.recordId);
    const allowed = source && (hit.snapshot.sourceKind === 'capture-only' ? source.kind === 'capture'
      : source.kind === 'capture' || source.kind === 'action');
    if (!allowed || source?.occurred === false || source?.occurred === null) {
      return empty([issue('unknown', '属性捕获来源尚未确认有效，请选择已发生的施放动作或属性捕获。')]);
    }
  }
  if (damage.hitOrdinal !== undefined && damage.hitOrdinal > (hit?.selection?.repetitions ?? 0)) {
    return empty([issue('invalid-input', '命中序号须在所选单击的重复次数内。')]);
  }
  if (skill?.noIndependentDamage && hit?.origin !== 'triggered') {
    return empty([issue('invalid-input', '该技能没有独立伤害。')]);
  }
  const target = runtime.context.targets.find(entry => entry.id === frame.targetId);
  const assumptions: CalculationAssumption[] = [...frameAssumptions, ...defaultEnemyAssumption(target)];
  const triggerPending = damage.reaction !== null && damage.reaction !== 'none' && damage.reaction.trigger === null;
  const reactionMode = damage.reaction === null || triggerPending ? null : damage.reaction === 'none' ? 'none' : damage.reaction.type;
  const result = evaluateStructuredHit(
    runtime.team,
    runtime.setup,
    { actorId, hit: damage.hit, frame: requestFrame, critMode: damage.crit, reactionMode },
    { context: runtime.context, attributeReader },
  );
  const issues = resultIssues(result);
  if (triggerPending) issues.push(issue('unknown', '反应触发归属尚未确认。'));
  const base = authoredHit(build.character.metadata, skill?.id, hit?.id)?.base;
  const primary = Array.isArray(base) ? base[0] : undefined;
  const selectedMultiplier = skill ? talentParameterAt(skill, primary?.parameter, runtime.team.talentRank(build, skill.category)) : undefined;
  const dealer = hit?.coordinated ? result.outputs[0]?.actorId : actorId;
  const dealtPanel = dealer && dealer !== actorId ? readRuntimePanel(runtime, dealer, record) : panel;
  const dealtElement = dealer && hit?.coordinated ? runtime.builds.get(dealer)?.character.identity.element : undefined;
  const resolvedElement = dealtElement ?? metadata?.element;
  const resolvedHit = hit && resolvedElement ? { ...hit, element: resolvedElement } : hit;
  const breakdown = damageBreakdown(compiledData(runtime.team.program)!, damage, resolvedHit, result);
  const multiplier = selectedMultiplier ?? breakdown.scaling[0]?.multiplier ?? null;
  const attackRead = lastTrace(result.trace, node => node.kind === 'attribute' && node.nodeId === 'attribute.attack' && node.context?.actorId === dealer);
  const mergedAssumptions = mergeAssumptions(assumptions, collectTraceAssumptions(dealer ?? actorId, result.trace), result.assumptions);
  return {
    status: triggerPending && result.execution === 'complete' ? 'partial' : result.execution,
    ...resultValues(result, triggerPending),
    panel: dealtPanel,
    ...breakdown,
    parts: { attack: attackRead?.value?.kind === 'quantity' ? attackRead.value.value : dealtPanel.stats.attack, multiplier, ...breakdown.parts },
    diagnostics: issues.map(item => item.message),
    issues,
    ...(mergedAssumptions.length ? { assumptions: mergedAssumptions } : {}),
    structured: result,
  };
}
