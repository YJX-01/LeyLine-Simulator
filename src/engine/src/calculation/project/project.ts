import { authoredHit } from '@leyline/schema/hit-bindings';
import { isTransformative } from '@leyline/schema';
import { APP_VERSION, DEFAULT_COMBAT_BASELINE, createFieldPresenceReader, resolveStateOverrideSpans, subjectFacts, findBuildHit, buildSchema, combatConditionsSchema, damageRequestSchema, definitionKey, elements, statKeys, talentParameterAt,
  type AttributePanel, type Build, type CalculationAssumption, type CalculationBinding, type CalculationFact, type CalculationIssue, type CombatConditions,
  type CalculationEvent, type CombatContext, type CombatFrame, type DamageRequest, type DamageResult, type Enemy, type CalculationFeasibility, type QuantityUnit,
  type CalculationBundle, type EffectInstance, type EvaluationResult, type Project, type StatKey, type StructuredCombatSetup, type StructuredDamageEvaluation, type Value } from '@leyline/schema';
import { computeBuildStaticBreakdown, createStructuredCombatContext, evaluateStructuredHit, evaluateStructuredReaction, grantedSceneEffects, onFieldActor, prepareStructuredBuilds, structuredTeamFeasibility } from '../build/build-context';
import { grantedGleamEffects, grantedPolarFieldEffects, grantedResonances } from '../runtime/grants';
import { evaluateCombatBindings, type BoundAttributeReader } from '../runtime/context';
import { compiledData } from '../core/compile';
import { buffEndMs, calculationEffectInstanceId, collectEffectInstances, type EffectInstance as RuntimeEffectInstance } from '../runtime/effects';
import { damageBreakdown, lastTrace } from '../runtime/damage-view';
import { compileCharacterActions } from './actions';
import { resolveRecordedAction, type CharacterActionEntry } from './action-resolution';
import { evaluateStateMachine } from './state-machine';
import { reactionOccurrence } from './project-reaction';
import { evaluateSceneHit } from './project-scene-hit';
import { buildProjectFrame, collectTraceAssumptions, mergeAssumptions, type ProjectRuntime } from './project-frame';

export { resolveSnapshotCaptures, type ProjectRuntime } from './project-frame';

type RecordEntry = Project['timeline'][number];
type World = Pick<Project, 'combatBaseline' | 'candidate' | 'timeline' | 'stateOverrides' | 'buffs' | 'enemy' | 'enemySegments' | 'reactionRules' | 'actionStates' | 'sceneEffects' | 'effectRevisions'>;
type Runtime = ProjectRuntime;
type PreparedRuntime = { ok: true; runtime: Runtime } | { ok: false; issues: CalculationIssue[] };
const quantity = (unit: Extract<Value, { kind: 'quantity' }>['unit'], value: number): Value => ({ kind: 'quantity', unit, value });
const fact = (value: Value | null): CalculationFact => ({ value, provenance: 'explicit', sourceRefs: [] });
const preset = (value: Value | null): CalculationFact => ({ value, provenance: 'preset', sourceRefs: [] });
const ref = (id: string) => ({ namespace: 'builtin' as const, id });
const issue = (code: CalculationIssue['code'], message: string): CalculationIssue => ({ code, message });

export function projectCalculationEvent(record: RecordEntry, build?: Build, actions?: readonly CharacterActionEntry[], baseline?: Project['combatBaseline']): CalculationEvent {
  // Keep a frame for the query while excluding the independent scene hit from character triggers.
  if (record.sceneHit) return { id: record.id, kind: 'hit', actorId: null, targetIds: [], occurred: false,
    timeMs: record.timeMs, order: record.order, sourceEventIds: [], facts: {} };
  const selected = findBuildHit(build, record.damage?.hit);
  const skillId = selected?.talent?.id ?? record.skillId;
  const talent = selected?.talent ?? build?.character.talents.find(talent => talent.id === record.skillId);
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
  return { id: record.id, kind: record.reactionEvent || record.observedReaction ? 'reaction' : record.kind === 'damage' ? 'hit' : record.kind,
    ...(action.locked ? { occurred: false }
      : record.kind === 'action' && talent?.category === 'skill' && record.facts?.skillCooldownRemaining?.value === null
        ? { occurred: null } : {}),
    actorId: record.reactionEvent ? record.reactionEvent.triggerActorId ?? null : record.actor, targetIds: record.kind === 'damage' || record.observedReaction || record.reactionEvent ? ['target'] : [],
    timeMs: record.timeMs, order: record.order, actionId: resolvedActionId, skillId: resolvedSkillId, hitId, category: resolvedCategory,
    ...(scoped?.length ? { subjectFacts: scoped } : {}), applications: record.damage?.effectApplications ?? record.reactionEvent?.effectApplications,
    reactionId: record.reactionEvent?.family ?? record.observedReaction ?? (reaction && reaction !== 'none' && reaction.trigger === 'record-owner' ? reaction.type : undefined),
    reactionElement: record.reactionEvent?.element ?? record.crystalElement,
    sourceEventIds, facts: {
      ...(record.damage ? {
        targetsHit: preset(quantity('count', baseline?.targetsHit ?? DEFAULT_COMBAT_BASELINE.targetsHit)),
        targetsDamaged: preset(quantity('count', 1)),
        nearbyEnemies: preset(quantity('count', 1)),
        targetHpRatio: preset(quantity('scalar', 1)),
      } : {}),
      ...record.facts, ...subjectFacts(facts, { kind: 'event' }),
      ...(record.fieldSwitch && { enteredField: { value: { kind: 'boolean', value: true }, provenance: 'derived', sourceRefs: [] } }) } };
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
  const normalizedOrderById = new Map<string, number>();
  const nextOrderByTime = new Map<number, number>();
  for (const record of [...world.timeline].sort((a, b) => a.timeMs - b.timeMs || a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    const floor = nextOrderByTime.get(record.timeMs) ?? 0;
    const effectiveOrder = Math.max(record.order, floor);
    normalizedOrderById.set(record.id, effectiveOrder);
    nextOrderByTime.set(record.timeMs, effectiveOrder + 1);
  }
  const setup: StructuredCombatSetup = {
    targets: [{ id: 'target', inputs: {
      level: enemy ? fact(quantity('count', enemy.level)) : preset(quantity('count', 100)),
      defenseReduction: enemy ? fact(quantity('scalar', enemy.defenseReduction)) : preset(quantity('scalar', 0)),
      ordinaryDamageReduction: fact(quantity('scalar', 0)),
      ...Object.fromEntries(elements.map(element => ['resistance.' + element, enemy ? fact(quantity('scalar', enemy.resistances[element])) : preset(quantity('scalar', 0.1))])),
    }, facts: {
      targetHpRatio: preset(quantity('scalar', 1)),
      nearbyEnemies: preset(quantity('count', 1)),
    }, ...(targetInputIntervals ? { inputIntervals: targetInputIntervals } : {}) }],
    team: { inputs: {}, facts: {}, actorFacts: {} }, sources: [],
    factIntervals: resolveStateOverrideSpans(world.stateOverrides ?? [], overrideHorizonMs).map(span => ({
      id: span.override.id,
      subject: { kind: 'actor' as const, id: span.override.actor },
      startMs: span.startMs,
      endMs: span.endMs,
      facts: { [span.override.stateKey]: fact(span.override.value) },
    })),
    buffs: world.buffs ?? [],
    events: world.timeline.map(record => {
      const event = projectCalculationEvent(record, builds.get(record.actor),
        record.kind === 'action' ? world.actionStates?.find(state => state.actorId === record.actor)?.actions.actions : undefined, world.combatBaseline);
      const effectiveOrder = normalizedOrderById.get(record.id);
      return effectiveOrder !== undefined && effectiveOrder !== event.order ? { ...event, order: effectiveOrder } : event;
    }),
  };
  try {
    const context = createStructuredCombatContext(prepared.team, setup);
    const shielded = world.combatBaseline?.shielded ?? DEFAULT_COMBAT_BASELINE.shielded;
    for (const actor of context.actors) {
      actor.facts.hpRatio ??= preset(quantity('scalar', 1));
      actor.facts.shielded ??= preset({ kind: 'boolean', value: shielded });
      actor.facts.nightsoul ??= preset({ kind: 'boolean', value: false });
      actor.facts.nearbyEnemies ??= preset(quantity('count', 1));
    }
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
    for (const actor of context.actors) if (builds.has(actor.id)) {
      actor.inputs.defenseIgnore = enemy ? fact(quantity('scalar', enemy.defenseIgnore)) : preset(quantity('scalar', 0));
    }
    for (const [index, record] of world.timeline.entries()) {
      if (record.damage && findBuildHit(builds.get(record.actor), record.damage.hit)?.hit.coordinated) {
        const dealer = onFieldActor(prepared.team, context, { eventId: record.id, targetId: 'target', phase: 'before' });
        context.events[index].actorId = dealer?.id ?? null;
      }
    }
    const runtime = { team: prepared.team, context, setup, builds, sceneEffects: world.sceneEffects,
      projectApplications: new Set<string>(), feasibility: [structuredTeamFeasibility(prepared.team)] };
    updateHitOccurrences(runtime, world.timeline);
    if (world.effectRevisions?.length) {
      const available = new Set(runtimeEffectViews(runtime, () => true).map(instance => instance.id));
      context.effectRevisions = world.effectRevisions.filter(item => available.has(item.instanceId))
        .map(({instanceId, disabled, value}) => ({instanceId, disabled, ...(value ? {value: {kind: 'quantity' as const, ...value}} : {})}));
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
      id: 'project-state-' + index, definition: actions.calculation.stateMachine, ownerId: actorId, targetId: 'target', startMs, initial,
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

function emptyPanel(issues: CalculationIssue[]): AttributePanel {
  return { status: issues.some(issue => issue.code === 'invalid-input') ? 'invalid' : 'partial', stats: Object.fromEntries(statKeys.map(key => [key, null])) as AttributePanel['stats'],
    contributions: [], categoryModifiers: [], diagnostics: issues.map(issue => issue.message), issues };
}
export function recordedAttackApplies(runtime: Runtime, record: RecordEntry): boolean | undefined {
  const found = findBuildHit(runtime.builds.get(record.actor), record.damage?.hit);
  if (!found?.talent || found.hit.coordinated || record.reactionEvent) return false;
  const event = runtime.context.events.find(event => event.id === record.id);
  return event?.occurred === null ? undefined : !!event && event.occurred !== false;
}

export function updateHitOccurrences(runtime: Runtime, timeline: RecordEntry[]) {
  const events = new Map(runtime.context.events.map(event => [event.id, event]));
  for (const record of [...timeline].sort((a,b) => a.timeMs - b.timeMs || a.order - b.order || a.id.localeCompare(b.id))) {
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
export function readRuntimePanel(runtime: Runtime, actorId: string, record: RecordEntry, conditions: CombatConditions = {}, query = record.damage, phase: CombatFrame['phase'] = 'before'): AttributePanel {
  const build = runtime.builds.get(actorId);
  if (!build) return emptyPanel([issue('unknown', '角色配装尚未明确。')]);
  const { frame, assumptions: frameAssumptions } = buildProjectFrame(runtime, actorId, record, conditions, query, phase);
  const data = compiledData(runtime.team.program)!;
  const keys = [...new Set([...statKeys, ...[...data.attributes.values()].filter(attribute => (attribute.scope === 'actor' || frame.hit && attribute.scope === 'hit')
    && attribute.identity.namespace === 'builtin' && attribute.identity.id.startsWith('attribute.')).map(attribute => attribute.identity.id.slice('attribute.'.length))])];
  const bindings: Record<string, CalculationBinding> = Object.fromEntries(keys.map(key => [key, { kind: 'attribute', actor: { role: 'owner' }, key: build.character.attributes.outputs[key as StatKey] ?? ref('attribute.' + key), at: { kind: 'current', phase: 'same' } }]));
  const target = frame.hit && runtime.context.targets.find(entry => entry.id === frame.targetId);
  if (target) for (const element of elements) {
    const id = 'target.resistance.' + element;
    if (target.inputs['resistance.' + element] && data.attributes.has(definitionKey(ref(id)))) {
      bindings[id] = { kind: 'enemy', key: ref(id), at: { kind: 'current', phase: 'same' } };
    }
  }
  for (const effect of frame.hit ? data.effects.values() : []) {
    if (effect.target.kind !== 'attribute') continue;
    const target = effect.target.attribute;
    if (!target.id.startsWith('target.') || data.attributes.get(definitionKey(target))?.scope !== 'target') continue;
    bindings[target.id] = { kind: 'enemy', key: target, at: { kind: 'current', phase: 'same' } };
  }
  const read = evaluateCombatBindings(runtime.team.program, runtime.context, bindings, frame, { excludeOffPanel: !frame.hit });
  const panel = emptyPanel([]);
  const effectValues = new Map<string, NonNullable<AttributePanel['effectValues']>[number]>();
  const trace = new Map(read.trace.map(node => [node.id, node]));
  const pending = Object.values(read.outputs).map(value => value.traceId);
  const visited = new Set<string>();
  while (pending.length) {
    const id = pending.pop()!;
    if (visited.has(id)) continue;
    visited.add(id);
    const node = trace.get(id);
    if (!node) continue;
    pending.push(...node.dependencies);
    const context = node.context;
    if (node.kind !== 'effect' || !context?.effectInstanceId || context.recipientId !== actorId || context.eventId !== record.id || context.phase !== phase) continue;
    const quantity = node.value?.kind === 'quantity' ? node.value : undefined;
    effectValues.set(JSON.stringify([context.effectInstanceId, node.nodeId]), { instanceId: context.effectInstanceId, modifierId: node.nodeId, value: quantity?.value ?? null, unit: quantity?.unit });
  }
  if (effectValues.size) panel.effectValues = [...effectValues.values()];
  panel.attributes = Object.fromEntries(Object.entries(read.outputs).map(([key, value]) => [key, value.state === 'known' && value.value.kind === 'quantity' ? value.value.value : null]));
  for (const key of statKeys) { const value = read.outputs[key]; panel.stats[key] = value?.state === 'known' && value.value.kind === 'quantity' ? value.value.value : null; }
  panel.issues = read.diagnostics.map(diagnostic => ({ code: diagnostic.code === 'missing-fact' ? 'unknown' : 'invalid-input', message: diagnostic.message,
    affects: diagnostic.affectedOutputIds.filter(key => statKeys.includes(key as StatKey)).map(stat => ({ stat: stat as StatKey })) }));
  panel.status = read.execution; panel.diagnostics = panel.issues.map(issue => issue.message);
  const actor = runtime.context.actors.find(actor => actor.id === actorId)!;
  const white = (key: string) => { const value = actor.inputs[key]?.value; return value?.kind === 'quantity' ? value.value : NaN; };
  panel.baseStats = { hp: white('whiteHp'), attack: white('whiteAttack'), defense: white('whiteDefense') };
  panel.staticBreakdown = computeBuildStaticBreakdown(build);
  const panelVisited = new Set<string>();
  const panelPending = statKeys.flatMap(key => {
    const traceId = read.outputs[key]?.traceId;
    return traceId ? [traceId] : [];
  });
  while (panelPending.length) {
    const id = panelPending.pop()!;
    if (panelVisited.has(id)) continue;
    panelVisited.add(id);
    const node = trace.get(id);
    if (node) panelPending.push(...node.dependencies);
  }
  panel.panelTrace = {
    outputs: Object.fromEntries(statKeys.flatMap(key => {
      const traceId = read.outputs[key]?.traceId;
      return traceId ? [[key, traceId]] : [];
    })),
    trace: read.trace.filter(node => panelVisited.has(node.id)),
  };
  const panelAssumptions = mergeAssumptions(frameAssumptions, read.assumptions);
  if (panelAssumptions.length) panel.assumptions = panelAssumptions;
  return panel;
}

function directWorld(build: Build, damage?: DamageRequest, enemy?: Enemy): { world: World; record: RecordEntry } {
  const record: RecordEntry = { id: 'query', actor: 'owner', kind: damage ? 'damage' : 'capture', definition: 'query', timeMs: 0, order: 0, ...damage ? { damage } : {} };
  return { world: { combatBaseline: { ...DEFAULT_COMBAT_BASELINE, mode: 'strict' }, candidate: { id: 'query', actors: [{ id: 'owner', character: 'character', weapon: 'weapon', inputs: {}, build }] }, timeline: [record], enemy }, record };
}
export function readBuildPanel(input: unknown, conditions: CombatConditions = {}, query?: DamageRequest): AttributePanel {
  const build = buildSchema.safeParse(input);
  if (!build.success || !combatConditionsSchema.safeParse(conditions).success) return emptyPanel([issue('invalid-input', '配装或战斗条件格式无效。')]);
  const { world, record } = directWorld(build.data, query), prepared = prepareProjectRuntime(world);
  return prepared.ok ? readRuntimePanel(prepared.runtime, 'owner', record, conditions, query) : emptyPanel(prepared.issues);
}

function needsCombatContext(binding: CalculationBinding): boolean {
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

export function evaluateRuntimeHit(runtime: Runtime, actorId: string, record: RecordEntry, conditions: CombatConditions = {}, attributeReader?: BoundAttributeReader): DamageResult {
  if (record.sceneHit) return evaluateSceneHit(runtime.sceneEffects, record.sceneHit, record.timeMs, emptyPanel([]));
  const damage = record.damage, build = runtime.builds.get(actorId), panel = readRuntimePanel(runtime, actorId, record, conditions);
  const empty = (issues: CalculationIssue[]): DamageResult => ({ status: issues.some(issue => issue.code === 'invalid-input') ? 'invalid' : 'partial', value: null, panel,
    parts: { attack: panel.stats.attack, multiplier: null, bonus: null, crit: null, defense: null, resistance: null }, baseDamage: null, scaling: [], diagnostics: issues.map(issue => issue.message), issues });
  if (record.reactionEvent) {
    const program = compiledData(runtime.team.program)!, family = record.reactionEvent.family;
    if (isTransformative(family) ? !program.attributes.has(definitionKey(ref('attribute.reaction.' + family + '.coefficient')))
      : !program.aggregates.has(definitionKey(ref(family)))) return empty([issue('unknown', '尚未提供此反应的求值规则。')]);
    const output = reactionOccurrence(record.id, record.reactionEvent, id => buildProjectFrame(runtime, id, record, id === actorId ? conditions : {}).frame,
      id => program.attributes.has(definitionKey(ref('attribute.' + id))));
    const result = evaluateStructuredReaction(runtime.team, runtime.context, output, attributeReader);
    const target = runtime.context.targets.find(entry => entry.id === 'target');
    const reactionAssumptions = mergeAssumptions(
      target?.inputs.level?.provenance === 'preset' ? [{ category: 'hit-setup', subject: 'target', key: 'enemy', value: quantity('count', 100), label: '默认敌人（100级、全抗性10%）' }] : undefined,
      collectTraceAssumptions(actorId, result.trace),
      result.assumptions,
    );
    return { ...empty(resultIssues(result)), status: result.execution, ...resultValues(result), structured: result,
      ...(reactionAssumptions.length ? { assumptions: reactionAssumptions } : {}) };
  }
  if (!damage || !build) return empty([issue('unknown', '尚未选择角色和明确输出。')]);
  const { frame, assumptions: frameAssumptions } = buildProjectFrame(runtime, actorId, record, conditions);
  const { ownerId, recipientId, contributorId, hit: metadata, ...requestFrame } = frame;
  const selected = findBuildHit(build, damage.hit), skill = selected?.talent, hit = selected?.hit;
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
  if (skill?.noIndependentDamage && hit?.origin !== 'triggered') return empty([issue('invalid-input', '该技能没有独立伤害。')]);
  const assumptions: CalculationAssumption[] = [...frameAssumptions];
  const target = runtime.context.targets.find(entry => entry.id === frame.targetId);
  if (target?.inputs.level?.provenance === 'preset') {
    assumptions.push({ category: 'hit-setup', subject: 'target', key: 'enemy', value: quantity('count', 100), label: '默认敌人（100级、全抗性10%）' });
  }
  const triggerPending = damage.reaction !== null && damage.reaction !== 'none' && damage.reaction.trigger === null;
  const reactionMode = damage.reaction === null || triggerPending ? null : damage.reaction === 'none' ? 'none' : damage.reaction.type;
  const result = evaluateStructuredHit(runtime.team, runtime.setup, { actorId, hit: damage.hit, frame: requestFrame,
    critMode: damage.crit, reactionMode }, { context: runtime.context, attributeReader });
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
  return { status: triggerPending && result.execution === 'complete' ? 'partial' : result.execution, ...resultValues(result, triggerPending), panel: dealtPanel,
    ...breakdown, parts: { attack: attackRead?.value?.kind === 'quantity' ? attackRead.value.value : dealtPanel.stats.attack, multiplier, ...breakdown.parts },
    diagnostics: issues.map(issue => issue.message), issues,
    ...(mergedAssumptions.length ? { assumptions: mergedAssumptions } : {}),
    structured: result };
}

function resultIssues(result: StructuredDamageEvaluation): CalculationIssue[] {
  return result.diagnostics.filter(diagnostic => diagnostic.affectedOutputIds.length || ['budget', 'unreviewed-mechanism'].includes(diagnostic.code) || result.execution === 'invalid')
    .map(diagnostic => issue(diagnostic.code === 'missing-fact' ? 'unknown' : diagnostic.code === 'unreviewed-mechanism' ? 'unsupported' : 'invalid-input', diagnostic.message));
}

function resultValues(result: StructuredDamageEvaluation, pending = false): Pick<DamageResult, 'value'> {
  const value = result.totals.all;
  return { value: !pending && value.state === 'known' && value.value.kind === 'quantity' ? value.value.value : null };
}

export function evaluateBuildHit(input: unknown, damageInput: unknown, enemy?: Enemy): DamageResult {
  const build = buildSchema.safeParse(input), damage = damageRequestSchema.safeParse(damageInput);
  if (!build.success || !damage.success) return { status: 'invalid', value: null, panel: readBuildPanel(input), parts: { attack: null, multiplier: null, bonus: null, crit: null, defense: null, resistance: null }, baseDamage: null, scaling: [], diagnostics: ['当前配装或稳定输出选择无效。'], issues: [issue('invalid-input', '当前配装或稳定输出选择无效。')] };
  const { world, record } = directWorld(build.data, damage.data, enemy), prepared = prepareProjectRuntime(world);
  if (!prepared.ok) return { status: 'invalid', value: null, panel: emptyPanel(prepared.issues), parts: { attack: null, multiplier: null, bonus: null, crit: null, defense: null, resistance: null }, baseDamage: null, scaling: [], diagnostics: prepared.issues.map(issue => issue.message), issues: prepared.issues };
  return evaluateRuntimeHit(prepared.runtime, 'owner', record);
}

export function runtimeEffectViews(runtime: Runtime, visit: () => boolean): EffectInstance[] {
  const data = compiledData(runtime.team.program)!;
  const entity = (actorId: string, reference: { namespace: string; id: string }): string => {
    const build = runtime.builds.get(actorId)!;
    return [build.weapon, ...build.sets, build.character].find(entity => entity?.calculation.bundle.effects.some(effect => definitionKey(effect.identity) === definitionKey(reference)))?.id ?? build.character.id;
  };
  const unit = (target: import('@leyline/schema').EffectDefinition['target']): QuantityUnit => {
    const type = target.kind === 'attribute' ? data.attributes.get(definitionKey(target.attribute))!.type
      : data.formulas.get(definitionKey(target.formula))!.definition.modifierPorts![target.port].type;
    return type.kind === 'quantity' ? type.unit : 'scalar';
  };
  const globalMetaByKey = new Map<string, { kind: 'resonance' | 'gleam' | 'scene' | 'field'; label: string }>();
  const actorMembers = runtime.context.actors.map(actor => ({
    id: actor.id,
    build: runtime.builds.get(actor.id),
    element: actor.identity?.element,
  }));
  const resonances = grantedResonances(actorMembers);
  if (resonances) {
    for (const grant of resonances.grants) {
      globalMetaByKey.set(
        `${resonances.ownerId}|${definitionKey(grant.effect.identity)}`,
        { kind: 'resonance', label: grant.resonance ?? '元素共鸣' },
      );
    }
  }
  const polarField = grantedPolarFieldEffects(actorMembers);
  if (polarField) {
    for (const grant of polarField.grants) {
      globalMetaByKey.set(
        `${polarField.ownerId}|${definitionKey(grant.effect.identity)}`,
        { kind: 'field', label: grant.field ?? '极星辉域' },
      );
    }
  }
  for (const [ownerId, grants] of grantedGleamEffects(actorMembers)) {
    for (const grant of grants) {
      globalMetaByKey.set(
        `${ownerId}|${definitionKey(grant.effect.identity)}`,
        { kind: 'gleam', label: grant.gleam ?? '月兆满辉' },
      );
    }
  }
  for (const [ownerId, grants] of grantedSceneEffects(runtime.team)) {
    for (const grant of grants) {
      globalMetaByKey.set(
        `${ownerId}|${definitionKey(grant.effect.identity)}`,
        { kind: 'scene', label: grant.scene?.name ?? '场景效果' },
      );
    }
  }
  const views = new Map<string, EffectInstance>();
  for (const instance of collectEffectInstances(data, runtime.context, 'target', visit)) {
    const interval = instance.buffInterval;
    const window = instance.definition.windowFact;
    if (!instance.source && !interval && window) {
      const subject = {kind: 'actor' as const, id: instance.owner.id};
      const observed = instance.owner.facts[window] || runtime.context.events.some(event =>
        subjectFacts(event.subjectFacts, subject)?.[window] || event.derivedStates?.before[subject.id]?.[window] || event.derivedStates?.after[subject.id]?.[window])
        || [...runtime.context.factIntervals, ...(runtime.context.stateFrames ?? [])].some(entry =>
          entry.subject.kind === 'actor' && entry.subject.id === subject.id && entry.facts[window]);
      if (!observed) continue;
    }
    const modifier = { definition: instance.definition.identity.id, attribute: instance.definition.target.kind === 'attribute'
      ? instance.definition.target.attribute.id.replace(/^attribute\./, '') : instance.definition.target.port, unit: unit(instance.definition.target) };
    const previous = views.get(instance.id);
    if (previous) { previous.modifiers!.push(modifier); continue; }
    const revision = runtime.context.effectRevisions?.find(entry => entry.instanceId === instance.id);
    const globalMeta = globalMetaByKey.get(`${instance.owner.id}|${definitionKey(instance.definition.identity)}`);
    views.set(instance.id, { id: instance.id, owner: instance.owner.id, slot: 'content', definition: instance.definition.identity.id,
    version: runtime.builds.get(instance.owner.id)?.dataVersion ?? APP_VERSION, effect: instance.definition.identity.id, action: interval?.id ?? instance.source?.id ?? null, startMs: interval?.startMs ?? instance.source?.timeMs ?? 0,
      endMs: interval ? interval.endMs : buffEndMs(instance.definition, instance.source, instance.until),
    recipient: interval?.recipientId
      ?? (instance.definition.recipient.role === 'target'
        ? 'target'
        : instance.definition.recipient.role === 'team'
          ? 'team'
          : instance.owner.id), attribute: modifier.attribute, unit: modifier.unit, modifiers: [modifier],
    disabled: Boolean(interval?.disabled || revision?.disabled),
    ...(!instance.triggerKnown ? { unconfirmed: true as const } : {}),
    ...(globalMeta ? { globalKind: globalMeta.kind, globalLabel: globalMeta.label } : {}),
    content: { entity: entity(instance.owner.id, instance.definition.identity), rule: instance.definition.identity.id }, ...(!interval && instance.definition.lifetime.kind === 'permanent' ? { permanent: true as const } : {}),
    ...(!interval && instance.definition.application === 'explicit' ? { requiresApplication: true as const } : {}) });
  }
  return [...views.values()];
}

export interface TimelinePanelReader {
  readAt(actorId: string, timeMs: number): AttributePanel;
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
      if (Object.keys(states.after).length) {
        probeEvent.derivedStates = states;
      }

      const probeStateFrames: NonNullable<CombatContext['stateFrames']> = [];
      if (project.actionStates?.length && actionStateRuns) {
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
      }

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
