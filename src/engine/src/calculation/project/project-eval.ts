import { authoredHit, combatDamageBindings } from '@leyline/schema/hit-bindings';
import {
  APP_VERSION,
  definitionKey,
  elements,
  findBuildHit,
  isTransformative,
  matchingSceneHits,
  sceneHitInInterval,
  statKeys,
  subjectFacts,
  talentParameterAt,
  type AttributePanel,
  type BoundAggregateRequest,
  type BoundFormula,
  type Build,
  type CalculationAssumption,
  type CalculationBinding,
  type CalculationEvent,
  type CalculationFact,
  type CalculationFeasibility,
  type CalculationIssue,
  type CalculationTraceNode,
  type CombatConditions,
  type CombatContext,
  type CombatFrame,
  type DamageOccurrence,
  type DamageRequest,
  type DamageResult,
  type DefinitionRef,
  type EffectDefinition,
  type EffectInstance,
  type EvaluatedValue,
  type Project,
  type ProjectReaction,
  type QuantityUnit,
  type SceneHitRequest,
  type SceneSelection,
  type StatKey,
  type StructuredCharacterDefinition,
  type StructuredCombatSetup,
  type StructuredDamageEvaluation,
  type Value,
} from '@leyline/schema';
import { calculationBudgets, type CompiledData } from '../core/compile';
import {
  computeBuildStaticBreakdown,
  evaluateStructuredHitPrepared,
  evaluateStructuredReactionPrepared,
  grantedSceneEffects,
  resolveHitInvocation,
  type PreparedStructuredTeam,
} from '../runtime/build-context';
import { hitBaseRequiredCountFacts } from '../runtime/condition-presets';
import {
  evaluateDamageQueryPrepared,
  evaluatePreparedBindings,
  resolveCombatHitElement,
  type BoundAttributeReader,
  type ContextValidation,
  type PreparedCombatContext,
} from '../runtime/context';
import {
  buffEndMs,
  collectEffectInstances,
  eventOrder,
  grantedGleamEffects,
  grantedPolarFieldEffects,
  grantedResonances,
} from '../runtime/effects';
import { compareTimelineRecords } from './project-primitives';

// ---------------------------------------------------------------------------
// Project runtime frame & capture construction
// ---------------------------------------------------------------------------

export interface ProjectRuntime {
  team: PreparedStructuredTeam;
  readonly data: CompiledData;
  context: CombatContext;
  readonly validation: ContextValidation;
  setup: StructuredCombatSetup;
  builds: Map<string, Build>;
  projectApplications: Set<string>;
  feasibility: CalculationFeasibility[];
  sceneEffects: Project['sceneEffects'];
}

export function runtimePreparedContext(runtime: ProjectRuntime): PreparedCombatContext {
  return {
    program: runtime.team.program,
    data: runtime.data,
    context: runtime.context,
    validation: runtime.validation,
  };
}

type RecordEntry = Project['timeline'][number];

const ref = (id: string) => ({ namespace: 'builtin' as const, id });
const quantity = (unit: Extract<Value, { kind: 'quantity' }>['unit'], value: number): Value => ({ kind: 'quantity', unit, value });
const fact = (value: Value | null): CalculationFact => ({ value, provenance: 'explicit', sourceRefs: [] });
const preset = (value: Value | null): CalculationFact => ({ value, provenance: 'preset', sourceRefs: [] });
const issue = (code: CalculationIssue['code'], message: string): CalculationIssue => ({ code, message });

const conditionsFacts = (conditions: CombatConditions = {}): Record<string, CalculationFact> =>
  Object.fromEntries(
    Object.entries(conditions)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => [key, fact(value === null ? null : typeof value === 'boolean' ? { kind: 'boolean', value } : quantity('scalar', value!))]),
  );

function mergeAssumptions(...lists: (readonly CalculationAssumption[] | undefined)[]): CalculationAssumption[] {
  const merged: CalculationAssumption[] = [];
  const seen = new Set<string>();
  for (const list of lists) {
    if (!list) continue;
    for (const entry of list) {
      const key = JSON.stringify([entry.category, entry.subject, entry.key]);
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(entry);
    }
  }
  return merged;
}

const PRESET_ASSUMPTION_META: Record<string, { category: CalculationAssumption['category']; subject: 'actor' | 'target' | 'event'; label: string | ((value: Value | null) => string) }> = {
  onField: { category: 'actor-state', subject: 'actor', label: value => value?.kind === 'boolean' && value.value ? '默认站场' : '默认后台' },
  hpRatio: { category: 'actor-state', subject: 'actor', label: '默认生命比例' },
  shielded: { category: 'actor-state', subject: 'actor', label: '默认护盾状态' },
  nightsoul: { category: 'actor-state', subject: 'actor', label: '默认非夜魂加持状态' },
  nearbyEnemies: { category: 'hit-setup', subject: 'target', label: '默认周边目标数' },
  targetHpRatio: { category: 'hit-setup', subject: 'target', label: '默认目标生命比例' },
  targetsHit: { category: 'hit-setup', subject: 'event', label: '默认命中目标数' },
  targetsDamaged: { category: 'hit-setup', subject: 'event', label: '默认受伤害目标数' },
};

function collectTraceAssumptions(actorId: string, trace: readonly CalculationTraceNode[]): CalculationAssumption[] {
  return trace.flatMap(node => {
    const meta = node.provenance === 'preset' ? PRESET_ASSUMPTION_META[node.nodeId] : undefined;
    if (!meta) return [];
    const subject = meta.subject === 'actor' ? `actor:${actorId}` : meta.subject;
    const label = typeof meta.label === 'function' ? meta.label(node.value) : meta.label;
    return [{ category: meta.category, subject, key: node.nodeId, value: node.value, label }];
  });
}

function resolveSnapshotCaptures(
  hit: NonNullable<ReturnType<typeof findBuildHit>>['hit'],
  actorId: string,
  context: CombatContext,
  record: RecordEntry,
  captures: CombatFrame['captures'],
): { sourceEventId: string | null; assumptions: CalculationAssumption[] } {
  const slots = new Map<string, (typeof hit.base.captures)[number]>();
  for (const slot of [...hit.base.captures, ...Object.values(hit.damage).flatMap(branch => branch.captures)]) {
    if (!slots.has(slot.id)) slots.set(slot.id, slot);
  }
  const current = context.events.find(event => event.id === record.id);
  const assumptions: CalculationAssumption[] = [];
  let sourceEventId: string | null = record.damage?.capture?.recordId ?? null;
  const pickLatest = (slot: (typeof hit.base.captures)[number], kinds: readonly CalculationEvent['kind'][]) => {
    if (!current) return undefined;
    let best: CalculationEvent | undefined;
    for (const candidate of context.events) {
      if (!kinds.includes(candidate.kind) || candidate.actorId !== actorId || candidate.skillId !== slot.sourceSkillId
        || candidate.occurred === false || candidate.occurred === null || eventOrder(candidate, current) >= 0) continue;
      if (!best || eventOrder(best, candidate) < 0) best = candidate;
    }
    return best;
  };
  for (const slot of slots.values()) {
    if (Object.hasOwn(captures, slot.id)) continue;
    const matched = hit.snapshot?.sourceKind === 'capture-only'
      ? pickLatest(slot, ['capture']) ?? pickLatest(slot, ['action'])
      : pickLatest(slot, ['capture', 'action']);
    if (matched) {
      captures[slot.id] = { eventId: matched.id, phase: slot.allowedPhases.includes('after') ? 'after' : slot.allowedPhases[0] ?? 'before' };
      sourceEventId ??= matched.id;
    } else {
      captures[slot.id] = { eventId: record.id, phase: 'before', virtual: true };
      assumptions.push({ category: 'hit-premise', subject: `capture:${slot.id}`, key: slot.id, value: { kind: 'enum', value: record.id }, label: '按本击时刻面板即时锁面板' });
    }
  }
  return { sourceEventId, assumptions };
}

function applyHitInputDefaults(
  selected: NonNullable<ReturnType<typeof findBuildHit>>,
  actorId: string,
  constellation: number,
  event: CalculationEvent | undefined,
  facts: Record<string, CalculationFact>,
  factOverrides: CombatFrame['factOverrides'],
): void {
  const needsCount = (existing: CalculationFact | undefined) =>
    !existing || (existing.provenance === 'preset' && existing.value?.kind === 'quantity' && existing.value.value < 1);
  for (const setting of hitBaseRequiredCountFacts(selected, actorId, constellation)) {
    if (setting.subject?.kind === 'event') {
      if (needsCount(facts[setting.key] ?? event?.facts[setting.key])) facts[setting.key] = preset(setting.value);
    } else {
      const targetId = setting.subject?.kind === 'actor' ? setting.subject.id : actorId;
      let entry = factOverrides.find(row => row.subject.kind === 'actor' && row.subject.id === targetId);
      if (!entry) {
        entry = { subject: { kind: 'actor', id: targetId }, facts: {} };
        factOverrides.push(entry);
      }
      if (needsCount(entry.facts[setting.key])) entry.facts[setting.key] = preset(setting.value);
    }
  }
  for (const input of selected.talent?.inputs ?? []) {
    if (!(facts[input.id] ?? event?.facts[input.id])) facts[input.id] = preset(quantity(input.type.unit, input.min));
  }
  const readyFact = selected.hit.coordinated?.readyFact;
  if (readyFact && !(facts[readyFact] ?? event?.facts[readyFact])) facts[readyFact] = preset({ kind: 'boolean', value: true });
}

export function buildProjectFrame(
  runtime: ProjectRuntime,
  actorId: string,
  record: RecordEntry,
  conditions: CombatConditions = {},
  query = record.damage,
  phase: CombatFrame['phase'] = 'before',
  options?: { includeHitMetadata?: boolean },
): { frame: CombatFrame; assumptions: CalculationAssumption[] } {
  const build = runtime.builds.get(actorId), source = record.actor === actorId ? undefined : findBuildHit(runtime.builds.get(record.actor), query?.hit);
  const selected = findBuildHit(build, query?.hit) ?? (source?.hit.coordinated ? source : undefined);
  const skill = selected?.talent, hit = selected?.hit;
  const dealer = hit?.coordinated ? runtime.context.events.find(event => event.id === record.id)?.actorId : undefined;
  const dealerElement = dealer ? runtime.builds.get(dealer)?.character.identity.element : undefined;
  const rows = query?.facts ?? record.reactionEvent?.facts ?? [];
  const factOverrides: CombatFrame['factOverrides'] = rows.flatMap(row => row.subject.kind === 'event' ? [] : [{ subject: row.subject, facts: { ...row.values } }]);
  const current = factOverrides.find(entry => entry.subject.kind === 'actor' && entry.subject.id === actorId);
  const inherited = conditionsFacts(conditions);
  if (current) current.facts = { ...inherited, ...current.facts };
  else factOverrides.push({ subject: { kind: 'actor', id: actorId }, facts: inherited });
  const captureSlots = hit ? [...hit.base.captures, ...Object.values(hit.damage).flatMap(branch => branch.captures)] : [];
  const captures: CombatFrame['captures'] = Object.fromEntries(captureSlots.flatMap(slot => record.damage?.capture?.recordId && record.damage.capture.phase
    ? [[slot.id, { eventId: record.damage.capture.recordId, phase: record.damage.capture.phase }]] : []));
  const facts = { ...subjectFacts(rows, { kind: 'event' }) };
  const event = runtime.context.events.find(e => e.id === record.id);
  if (hit?.elementBy && (!facts[hit.elementBy] || facts[hit.elementBy].provenance === 'preset')) {
    const parent = record.derivedFrom?.actionRecordId ?? record.damage?.capture?.recordId;
    const absorbed = parent && runtime.context.events.find(e => e.id === parent)?.facts[hit.elementBy];
    if (absorbed) facts[hit.elementBy] = absorbed;
  }
  if (event?.facts.partyInfusion?.provenance === 'derived' && (!facts.partyInfusion || facts.partyInfusion.provenance === 'preset')) {
    facts.partyInfusion = event.facts.partyInfusion;
  }
  const ownerFacts = runtime.builds.get(record.actor)?.character.metadata.facts;
  for (const input of skill?.inputs ?? []) {
    const value = event?.facts[input.id];
    if (value?.provenance === 'derived' && (!facts[input.id] || facts[input.id].provenance === 'preset')) facts[input.id] = value;
    const resolved = facts[input.id];
    if (resolved && ownerFacts?.[input.id]?.scope === 'owner') {
      let entry = factOverrides.find(row => row.subject.kind === 'actor' && row.subject.id === actorId);
      if (!entry) {
        entry = { subject: { kind: 'actor', id: actorId }, facts: {} };
        factOverrides.push(entry);
      }
      if (!entry.facts[input.id] || entry.facts[input.id].provenance === 'preset') entry.facts[input.id] = resolved;
    }
  }
  let sourceEventId: string | null = record.damage?.capture?.recordId ?? null;
  const assumptions: CalculationAssumption[] = [];
  const ownerBuild = runtime.builds.get(record.actor) ?? build;
  if (selected && ownerBuild) {
    const resolved = resolveSnapshotCaptures(selected.hit, actorId, runtime.context, record, captures);
    sourceEventId = resolved.sourceEventId;
    assumptions.push(...resolved.assumptions);
    applyHitInputDefaults(selected, actorId, ownerBuild.constellation, event, facts, factOverrides);
  }
  const frame: CombatFrame = {
    ownerId: actorId, recipientId: actorId, contributorId: null, targetId: 'target', eventId: record.id, sourceEventId, phase,
    facts, actorFacts: {}, captures,
    applications: (record.damage?.effectApplications ?? record.reactionEvent?.effectApplications ?? []).filter(application => !runtime.projectApplications.has(application.instanceId)),
    factOverrides, hit: null,
  };
  if (options?.includeHitMetadata !== false) {
    if (hit) {
      const owner = runtime.builds.get(record.actor)?.character;
      const selector = authoredHit(owner?.metadata, skill?.id, hit.id)?.family;
      const family = typeof selector === 'string' ? selector : !skill ? Object.keys(hit.damage)[0] ?? 'ordinary' : 'ordinary';
      frame.hit = {
        skillId: skill?.id ?? null, hitId: hit.id, category: hit.category,
        element: dealerElement ?? resolveCombatHitElement(runtimePreparedContext(runtime), frame, hit, family, skill?.category === 'normal', build, runtime.builds.values()).element,
        family, origin: hit.origin, reactionId: query?.reaction && query.reaction !== 'none' && query.reaction.trigger ? query.reaction.type : null,
      };
    } else if (record.reactionEvent) {
      frame.hit = {
        skillId: null, hitId: null, category: null, element: record.reactionEvent.element, origin: 'reaction',
        family: isTransformative(record.reactionEvent.family) ? 'transformative' : record.reactionEvent.family, reactionId: record.reactionEvent.family,
      };
    }
  }
  return { frame, assumptions };
}

// ---------------------------------------------------------------------------
// Reaction & scene hit builders
// ---------------------------------------------------------------------------

const critical = { kind: 'enum' as const, value: 'critical' };
const noncritical = { kind: 'enum' as const, value: 'noncritical' };

export function reactionOccurrence(eventId: string, reaction: ProjectReaction, frameFor: (actorId: string) => CombatFrame,
  hasAttribute: (id: string) => boolean): DamageOccurrence {
  const { family, element } = reaction;
  const { attr, call, mode, critFactor, resistanceFactor } = combatDamageBindings(element);
  if (isTransformative(family)) {
    const owner = reaction.contributors[0], frame = frameFor(owner.actorId);
    const hit = { skillId: null, hitId: null, category: null, family: 'transformative', element, origin: 'reaction' as const, reactionId: family };
    return { eventId, outputId: family, actorId: owner.actorId, contributorIds: [owner.actorId], family: 'transformative',
      computation: { kind: 'formula', invocation: { formula: ref('transformative'), output: 'value', captures: [], bindings: {
        levelMultiplier: call('reaction-level-multiplier', { level: attr('level') }), em: attr('elementalMastery'), resistanceFactor,
        reactionBonus: attr('reaction.transformative.damageBonus'), reactionCoefficient: attr('reaction.' + family + '.coefficient'),
        ...(hasAttribute('reaction.transformative.flatBaseBonus') && { flatBaseBonus: attr('reaction.transformative.flatBaseBonus') }),
        ...(hasAttribute('reaction.transformative.critRate') && hasAttribute('reaction.transformative.critDamage') && {
          critFactor: call('crit-selected', { mode: mode('critMode', ['noncritical','critical','expected']),
            critRate: attr('reaction.transformative.critRate'), critDamage: attr('reaction.transformative.critDamage') }),
        }),
      } }, frame: { ...frame, hit, facts: { ...frame.facts, critMode: fact(owner.crit && {kind:'enum',value:owner.crit}) },
        contributorId: owner.actorId, factOverrides: [...frame.factOverrides.filter(r => r.subject.kind !== 'actor' || r.subject.id !== owner.actorId),
        { subject: { kind: 'actor', id: owner.actorId }, facts: { ...frame.factOverrides.find(r => r.subject.kind === 'actor' && r.subject.id === owner.actorId)?.facts, ...owner.facts } }] } } };
  }
  const stellar = family === 'stellar-swirl';
  const group = stellar ? 'stellar-swirl' : 'lunar';
  const special = (key: string) => attr('reaction.' + group + '.' + key);
  const expected = reaction.contributors.filter(contributor => contributor.crit === 'expected');
  const probability: BoundAggregateRequest['probability'] = reaction.jointCrit ? { kind: 'joint',
    states: reaction.jointCrit.map(state => ({ id: state.id, probability: state.probability, bindings: expected.map(({ actorId }) => ({
      contributorId: actorId, fact: 'critMode', value: state.critical[actorId] ? critical : noncritical,
    })) })),
  } : expected.length ? { kind: 'independent', variables: expected.map(({ actorId }) => ({ id: actorId,
    probability: { kind: 'crit-rate', contributorId: actorId, binding: attr('critRate') },
    bindings: [{ contributorId: actorId, fact: 'critMode', yes: critical, no: noncritical }],
  })) } : { kind: 'fixed' };
  const contributors = reaction.contributors.map(({ actorId, qualified, crit, facts }): BoundAggregateRequest['contributors'][number] => {
    const frame = frameFor(actorId);
    return { id: actorId, qualified, invocation: { formula: ref(family + '-individual'), output: 'value', captures: [], bindings: {
      levelMultiplier: call('reaction-level-multiplier', { level: attr('level') }), em: attr('elementalMastery'), critFactor, resistanceFactor,
      reactionBaseBonus: special('baseBonus'), reactionBonus: special('damageBonus'), flatBaseBonus: special('flatBaseBonus'),
      elevationFactor: call((stellar ? 'stellar' : 'lunar') + '-elevation-factor', { input: special('elevation') }),
      ...(hasAttribute('reaction.' + group + '.coefficientBonus') ? { reactionCoefficientBonus: special('coefficientBonus') } : {}),
      ...(stellar ? {
        reactionCoefficient: { kind: 'fact' as const, scope: 'query' as const, key: 'reactionCoefficient', type: { kind: 'quantity' as const, unit: 'scalar' as const } },
      } : {}),
    } }, frame: { ...frame, contributorId: actorId,
      factOverrides: [...frame.factOverrides.filter(entry => entry.subject.kind !== 'actor' || entry.subject.id !== actorId),
        { subject: { kind: 'actor', id: actorId }, facts: { ...frame.factOverrides.find(entry => entry.subject.kind === 'actor' && entry.subject.id === actorId)?.facts, ...facts } }],
      facts: { ...frame.facts, ...facts, critMode: fact(crit === null ? null : { kind: 'enum', value: crit }),
        ...(stellar ? { reactionCoefficient: fact(reaction.coefficient == null ? null : { kind: 'quantity', unit: 'scalar', value: reaction.coefficient }) } : {}) },
      hit: { skillId: null, hitId: null, category: null, family, element, origin: 'reaction', reactionId: family },
    } };
  });
  return { eventId, outputId: family, actorId: null, contributorIds: contributors.map(contributor => contributor.id), family,
    computation: { kind: 'bound-aggregate', request: { definition: ref(family), contributors, probability } } };
}

export function evaluateSceneHit(
  selections: SceneSelection[] | undefined, hit: SceneHitRequest, timeMs: number, panel: AttributePanel,
): DamageResult {
  const matching = matchingSceneHits(selections, hit.scene);
  const definition = matching[0]?.definition.hits?.[0];
  const issues: CalculationIssue[] = [];
  let baseDamage: number | null = null;
  let value: number | null = null;
  if (!definition) {
    issues.push({ code: 'unknown', message: '请选择与该冲击匹配的秘境难度及场景效果。' });
  } else if (!matching.some(selection => sceneHitInInterval(selection, timeMs)) || hit.triggered === false || hit.targetHit === false) {
    baseDamage = value = 0;
  } else {
    if (hit.triggered === null) issues.push({ code: 'unknown', message: '尚未确认冲击的触发条件。' });
    if (hit.targetHit === null) issues.push({ code: 'unknown', message: definition.recipient === 'character'
      ? '尚未确认场上角色受到冲击。' : '尚未确认当前敌人受到冲击。' });
    if (hit.elementLevelCo === null) issues.push({ code: 'unknown', message: '请填写此击的 ElementLevelCo 系数。' });
    if (hit.triggered === true && hit.targetHit === true && hit.elementLevelCo !== null) {
      const damage = definition.multiplier * hit.elementLevelCo;
      if (Number.isFinite(damage)) {
        baseDamage = damage;
        if ('trueDamage' in definition) value = damage;
        else issues.push({ code: 'unsupported', message: '尚无该冲击的伤害元素、防御及抗性结算依据。' });
      }
      else issues.push({ code: 'invalid-input', message: 'ElementLevelCo 超出可计算范围。' });
    }
  }
  return {
    status: value !== null ? 'complete' : issues.some(issue => issue.code === 'invalid-input') ? 'invalid' : 'partial',
    value, panel, baseDamage, scaling: [],
    parts: { attack: null, multiplier: definition?.multiplier ?? null, bonus: null, crit: null, defense: null, resistance: null },
    ...(definition && { sceneHit: { multiplier: definition.multiplier, elementLevelCo: hit.elementLevelCo, sourceRefs: definition.sourceRefs } }),
    diagnostics: issues.map(issue => issue.message), issues,
  };
}

// ---------------------------------------------------------------------------
// Trace breakdown & runtime effect views
// ---------------------------------------------------------------------------

type DamageViewHit = Pick<StructuredCharacterDefinition['talents'][number]['hits'][number], 'base' | 'element' | 'snapshot'>;

function numeric(value: EvaluatedValue | CalculationTraceNode | undefined): number | null {
  return value?.state === 'known' && value.value?.kind === 'quantity' ? value.value.value : null;
}

function lastTrace(trace: readonly CalculationTraceNode[], match: (node: CalculationTraceNode) => boolean): CalculationTraceNode | undefined {
  for (let index = trace.length - 1; index >= 0; index--) if (match(trace[index])) return trace[index];
}

/** Project the computed trace into the existing inspector fields. No damage arithmetic here. */
function damageBreakdown(data: CompiledData, request: DamageRequest, hit: DamageViewHit | undefined, result: StructuredDamageEvaluation) {
  const root = result.outputs[0];
  const stages = new Map(root?.stages.map(stage => [stage.id, numeric(stage.value)]));
  const traceById = new Map(result.trace.map(node => [node.id, node]));
  const stage = (id: string) => stages.get(id) ?? null;
  const rootNode = (id: string) => lastTrace(result.trace, node => node.nodeId === id && !!root && definitionKey(node.definition) === definitionKey(root.computation.definition));
  const scale: DamageResult['scaling'] = [];

  function walk(reference: DefinitionRef, bindings: Record<string, CalculationBinding>, outputTraceId?: string): void {
    const recipe = data.formulas.get(definitionKey(reference))?.configuration.template;
    if (recipe?.id !== 'scaled-damage' && recipe?.id !== 'damage-sum') return;
    const nodes = new Map<string, CalculationTraceNode>(), seen = new Set<string>();
    const pending = outputTraceId ? [outputTraceId] : [];
    while (pending.length) {
      const id = pending.pop()!;
      if (seen.has(id)) continue;
      seen.add(id);
      const node = traceById.get(id);
      if (!node) continue;
      if (definitionKey(node.definition) === definitionKey(reference) && !nodes.has(node.nodeId)) nodes.set(node.nodeId, node);
      pending.push(...node.dependencies);
    }
    if (recipe.id === 'damage-sum') {
      for (const [key, binding] of Object.entries(bindings)) if (binding.kind === 'formula') walk(binding.formula, binding.inputs, nodes.get(key)?.dependencies[0]);
      return;
    }
    for (const [index, term] of recipe.terms.entries()) {
      const ratio = bindings[term.ratio], count = term.count ? bindings[term.count] : undefined;
      const contribution = numeric(nodes.get(`$term${index}.${term.count ? 'value' : 'scaled'}`));
      scale.push({ stat: term.stat, parameter: ratio?.kind === 'talent-parameter' ? ratio.parameterId : term.ratio,
        attribute: numeric(nodes.get(term.attribute)), multiplier: numeric(nodes.get(term.ratio)), contribution,
        ...(count?.kind === 'fact' ? { count: { input: count.key, value: numeric(nodes.get(term.count!)) } } : {}) });
    }
  }
  if (hit) walk(hit.base.formula, hit.base.bindings, (rootNode('skillBase') ?? rootNode('scaledBase'))?.dependencies[0]);
  const parts = { bonus: stage('bonus') ?? stage('reaction-bonus'), crit: stage('crit'), defense: stage('defense'), resistance: stage('resistance') };
  const reaction = request.reaction && request.reaction !== 'none' && hit ? request.reaction : undefined;
  let detail: DamageResult['reaction'];
  if (reaction && hit) {
    const family = reaction.type === 'melt' || reaction.type === 'vaporize' ? 'amplifying' : 'additive';
    const template = lastTrace(result.trace, node => {
      const formula = data.formulas.get(definitionKey(node.definition))?.configuration.template;
      return formula?.id === 'standard-reaction' && formula.family === family;
    })?.definition;
    const inReaction = (id: string) => numeric(lastTrace(result.trace, node => node.nodeId === id && !!template && definitionKey(node.definition) === definitionKey(template)));
    const sources = data.sources.filter(source => template && data.formulas.get(definitionKey(template))?.configuration.sources.includes(source.id))
      .flatMap(source => source.kind === 'repo' ? [{ repository: source.repository, commit: source.commit, path: source.path }] : []);
    detail = { ...reaction, family, element: hit.element, elementalMastery: inReaction('em'), bonus: inReaction('reactionBonus'), coefficient: inReaction('reactionCoefficient'),
      levelMultiplier: inReaction('levelMultiplier'), multiplier: stage('amplification'), addedBaseDamage: stage('reaction-base'), sources };
  }
  return { parts, baseDamage: numeric(rootNode('skillBase')) ?? stage('skill-base') ?? stage('reaction-base'),
    baseDamageBonus: result.diagnostics.some(diagnostic => diagnostic.code === 'unreviewed-mechanism' && diagnostic.nodeId === 'attribute.baseDamageBonus')
      ? null : stage('base-flat') ?? stage('reaction-flat'), scaling: scale,
    ...(hit?.snapshot ? { capture: { ...hit.snapshot, recordId: request.capture?.recordId ?? null, phase: request.capture?.phase ?? null } } : {}),
    ...(detail ? { reaction: detail } : {}) };
}

type EffectGlobalMeta = { kind: 'resonance' | 'gleam' | 'scene' | 'field'; label: string };

function collectGlobalEffectMeta(runtime: ProjectRuntime): Map<string, EffectGlobalMeta> {
  const globalMetaByKey = new Map<string, EffectGlobalMeta>();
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
  return globalMetaByKey;
}

function resolveEffectOwnerEntity(
  runtime: ProjectRuntime,
  actorId: string,
  reference: { namespace: string; id: string },
): string {
  const build = runtime.builds.get(actorId)!;
  const refKey = definitionKey(reference);
  return [build.weapon, ...build.sets, build.character].find(entity =>
    entity?.calculation.bundle.effects.some(effect => definitionKey(effect.identity) === refKey),
  )?.id ?? build.character.id;
}

function resolveEffectUnit(data: CompiledData, target: EffectDefinition['target']): QuantityUnit {
  const type = target.kind === 'attribute'
    ? data.attributes.get(definitionKey(target.attribute))!.type
    : data.formulas.get(definitionKey(target.formula))!.definition.modifierPorts![target.port].type;
  return type.kind === 'quantity' ? type.unit : 'scalar';
}

function hasObservedWindowFact(runtime: ProjectRuntime, ownerId: string, windowFact: string): boolean {
  const subject = { kind: 'actor' as const, id: ownerId };
  const owner = runtime.context.actors.find(actor => actor.id === ownerId);
  if (owner?.facts[windowFact]) return true;
  if (runtime.context.events.some(event =>
    subjectFacts(event.subjectFacts, subject)?.[windowFact]
    || event.derivedStates?.before[subject.id]?.[windowFact]
    || event.derivedStates?.after[subject.id]?.[windowFact],
  )) {
    return true;
  }
  return [...runtime.context.factIntervals, ...(runtime.context.stateFrames ?? [])].some(entry =>
    entry.subject.kind === 'actor' && entry.subject.id === subject.id && entry.facts[windowFact],
  );
}

/** Project collected runtime effect instances into UI/API-facing EffectInstance view objects. */
export function runtimeEffectViews(runtime: ProjectRuntime, visit: () => boolean): EffectInstance[] {
  const data = runtime.data;
  const globalMetaByKey = collectGlobalEffectMeta(runtime);
  const views = new Map<string, EffectInstance>();
  for (const instance of collectEffectInstances(data, runtime.context, 'target', visit)) {
    const interval = instance.buffInterval;
    const windowFact = instance.definition.windowFact;
    if (!instance.source && !interval && windowFact && !hasObservedWindowFact(runtime, instance.owner.id, windowFact)) {
      continue;
    }
    const modifier = {
      definition: instance.definition.identity.id,
      attribute: instance.definition.target.kind === 'attribute'
        ? instance.definition.target.attribute.id.replace(/^attribute\./, '')
        : instance.definition.target.port,
      unit: resolveEffectUnit(data, instance.definition.target),
    };
    const previous = views.get(instance.id);
    if (previous) {
      previous.modifiers!.push(modifier);
      continue;
    }
    const revision = runtime.context.effectRevisions?.find(entry => entry.instanceId === instance.id);
    const globalMeta = globalMetaByKey.get(`${instance.owner.id}|${definitionKey(instance.definition.identity)}`);
    views.set(instance.id, {
      id: instance.id,
      owner: instance.owner.id,
      slot: 'content',
      definition: instance.definition.identity.id,
      version: runtime.builds.get(instance.owner.id)?.dataVersion ?? APP_VERSION,
      effect: instance.definition.identity.id,
      action: interval?.id ?? instance.source?.id ?? null,
      startMs: interval?.startMs ?? instance.source?.timeMs ?? 0,
      endMs: interval ? interval.endMs : buffEndMs(instance.definition, instance.source, instance.until),
      recipient: interval?.recipientId
        ?? (instance.definition.recipient.role === 'target'
          ? 'target'
          : instance.definition.recipient.role === 'team'
            ? 'team'
            : instance.owner.id),
      attribute: modifier.attribute,
      unit: modifier.unit,
      modifiers: [modifier],
      disabled: Boolean(interval?.disabled || revision?.disabled),
      ...(!instance.triggerKnown ? { unconfirmed: true as const } : {}),
      ...(globalMeta ? { globalKind: globalMeta.kind, globalLabel: globalMeta.label } : {}),
      content: { entity: resolveEffectOwnerEntity(runtime, instance.owner.id, instance.definition.identity), rule: instance.definition.identity.id },
      ...(!interval && instance.definition.lifetime.kind === 'permanent' ? { permanent: true as const } : {}),
      ...(!interval && instance.definition.application === 'explicit' ? { requiresApplication: true as const } : {}),
    });
  }
  return [...views.values()];
}

// ---------------------------------------------------------------------------
// Runtime panel & hit evaluation
// ---------------------------------------------------------------------------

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

export function updateHitOccurrences(runtime: ProjectRuntime, timeline: RecordEntry[]) {
  const events = new Map(runtime.context.events.map(event => [event.id, event]));
  const prepared = runtimePreparedContext(runtime);
  for (const record of [...timeline].sort(compareTimelineRecords)) {
    if (!record.damage) continue;
    const found = findBuildHit(runtime.builds.get(record.actor), record.damage.hit);
    if (!found) continue;
    const outputs = Object.values(found.hit.damage);
    if (!outputs.length || outputs.some(output => !output.predicate)) continue;
    const event = events.get(record.id)!;
    const dealer = found.hit.coordinated ? event.actorId : record.actor;
    const { frame } = buildProjectFrame(runtime, dealer ?? record.actor, record);
    if (found.hit.coordinated) frame.contributorId = record.actor;
    const states = outputs.map(output => evaluatePreparedBindings(prepared, { active: output.predicate! }, frame).outputs.active);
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
  prebuiltFrame?: { frame: CombatFrame; assumptions: CalculationAssumption[] },
): AttributePanel {
  const build = runtime.builds.get(actorId);
  if (!build) return emptyPanel([issue('unknown', '角色配装尚未明确。')]);
  const { frame, assumptions: frameAssumptions } = prebuiltFrame ?? buildProjectFrame(runtime, actorId, record, conditions, query, phase);
  const data = runtime.data;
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
  const read = evaluatePreparedBindings(runtimePreparedContext(runtime), bindings, frame, { excludeOffPanel: !frame.hit });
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

/** Retain only unconditional permanent equipment effects applicable to static panel evaluation. */
export function filterStaticPanelEffects(runtime: ProjectRuntime, data: CompiledData): void {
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
        && (!effect.predicate || !needsCombatContext(effect.predicate))
        && !needsCombatContext(effect.value),
      );
    });
  }
}

interface ResolveStructuredHitOptions {
  conditions?: CombatConditions;
  prebuilt?: { frame: CombatFrame; assumptions: CalculationAssumption[] };
  allowTriggerPending?: boolean;
  collectAssumptions?: boolean;
  checkEventAlignment?: boolean;
  data?: CompiledData;
}

type StructuredHitResolution =
  | {
      ok: true;
      evalContext: CombatContext;
      evalPrepared: PreparedCombatContext;
      invocation: BoundFormula;
      frame: CombatFrame;
      selected: NonNullable<ReturnType<typeof findBuildHit>>;
      triggerPending: boolean;
      assumptions: readonly CalculationAssumption[];
    }
  | {
      ok: false;
      reason: 'guard' | 'invocation';
      code: CalculationIssue['code'];
      message: string;
      triggerPending: boolean;
      reactionMode: string | null;
      requestFrame?: Omit<CombatFrame, 'ownerId' | 'recipientId' | 'contributorId' | 'hit'>;
    };

/**
 * Unified hit-setup resolver shared by `evaluateRuntimeHit`, `createSingleHitScalarEvaluator`,
 * and `buildHitEvaluator`. Validates snapshot capture provenance, hit ordinal, reaction ownership,
 * hit invocation binding, damage family membership, and optional event alignment.
 */
export function resolveStructuredHitExecution(
  runtime: ProjectRuntime,
  actorId: string,
  record: RecordEntry,
  options: ResolveStructuredHitOptions = {},
): StructuredHitResolution {
  const damage = record.damage;
  const build = runtime.builds.get(actorId);
  if (!damage || !build) {
    return {
      ok: false,
      reason: 'guard',
      code: 'unknown',
      message: '尚未选择角色和明确输出。',
      triggerPending: false,
      reactionMode: null,
    };
  }
  const prebuilt = options.prebuilt ?? buildProjectFrame(
    runtime,
    actorId,
    record,
    options.conditions ?? {},
    damage,
    'before',
    { includeHitMetadata: false },
  );
  const { ownerId: _ownerId, recipientId: _recipientId, contributorId: _contributorId, hit: metadata, ...requestFrame } = prebuilt.frame;
  const selected = findBuildHit(build, damage.hit);
  const skill = selected?.talent;
  const hit = selected?.hit;
  if (hit?.snapshot?.sourceKind && damage.capture?.recordId) {
    const source = runtime.context.events.find(event => event.id === damage.capture!.recordId);
    const allowed = source && (hit.snapshot.sourceKind === 'capture-only'
      ? source.kind === 'capture'
      : source.kind === 'capture' || source.kind === 'action');
    if (!allowed || source?.occurred === false || source?.occurred === null) {
      return {
        ok: false,
        reason: 'guard',
        code: 'unknown',
        message: '属性捕获来源尚未确认有效，请选择已发生的施放动作或属性捕获。',
        triggerPending: false,
        reactionMode: null,
      };
    }
  }
  if (damage.hitOrdinal !== undefined && damage.hitOrdinal > (hit?.selection?.repetitions ?? 0)) {
    return {
      ok: false,
      reason: 'guard',
      code: 'invalid-input',
      message: '命中序号须在所选单击的重复次数内。',
      triggerPending: false,
      reactionMode: null,
    };
  }
  if (skill?.noIndependentDamage && hit?.origin !== 'triggered') {
    return {
      ok: false,
      reason: 'guard',
      code: 'invalid-input',
      message: '该技能没有独立伤害。',
      triggerPending: false,
      reactionMode: null,
    };
  }
  const triggerPending = damage.reaction !== null && damage.reaction !== 'none' && damage.reaction.trigger === null;
  if (triggerPending && !options.allowTriggerPending) {
    return {
      ok: false,
      reason: 'guard',
      code: 'unknown',
      message: '反应触发归属尚未确认。',
      triggerPending: true,
      reactionMode: null,
    };
  }
  const reactionMode = damage.reaction === null || triggerPending ? null : damage.reaction === 'none' ? 'none' : damage.reaction.type;
  const resolved = resolveHitInvocation(
    runtime.team,
    runtimePreparedContext(runtime),
    { actorId, hit: damage.hit, frame: requestFrame, critMode: damage.crit, reactionMode },
    {
      resolvedElement: !hit?.coordinated ? metadata?.element : undefined,
      collectAssumptions: options.collectAssumptions,
    },
  );
  if (!resolved.ok || !selected) {
    return {
      ok: false,
      reason: 'invocation',
      code: resolved.ok ? 'unknown' : resolved.kind === 'input-error' ? 'invalid-input' : 'unknown',
      message: '命中输出解析失败。',
      triggerPending,
      reactionMode,
      requestFrame,
    };
  }
  const data = options.data ?? runtime.data;
  const hitMeta = resolved.frame.hit;
  if (!hitMeta || !data.damageFamilies.includes(hitMeta.family)) {
    return {
      ok: false,
      reason: 'invocation',
      code: 'invalid-input',
      message: '输出引用了未声明的伤害族。',
      triggerPending,
      reactionMode,
      requestFrame,
    };
  }
  if (options.checkEventAlignment) {
    const event = resolved.evalContext.events.find(entry => entry.id === resolved.frame.eventId);
    if (
      !event
      || (event.targetIds !== null && !event.targetIds.includes(resolved.frame.targetId))
      || (event.actorId !== null && event.actorId !== resolved.frame.ownerId)
      || (event.reactionId !== undefined && event.reactionId !== hitMeta.reactionId)
      || (hitMeta.origin !== 'reaction' && (
        (event.skillId !== undefined && event.skillId !== hitMeta.skillId)
        || (event.hitId !== undefined && event.hitId !== hitMeta.hitId)
        || (event.category !== undefined && event.category !== hitMeta.category)
      ))
    ) {
      return {
        ok: false,
        reason: 'guard',
        code: 'invalid-input',
        message: '输出读取帧与已确认事件事实冲突。',
        triggerPending,
        reactionMode,
      };
    }
  }
  return {
    ok: true,
    evalContext: resolved.evalContext,
    evalPrepared: resolved.evalPrepared,
    invocation: resolved.invocation,
    frame: resolved.frame,
    selected,
    triggerPending,
    assumptions: resolved.hitAssumptions,
  };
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
  const program = runtime.data;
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
  const result = evaluateStructuredReactionPrepared(runtime.team, runtimePreparedContext(runtime), output, { attributeReader });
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
  const prebuilt = !record.reactionEvent && damage && build ? buildProjectFrame(runtime, actorId, record, conditions) : undefined;
  const panel = readRuntimePanel(runtime, actorId, record, conditions, record.damage, 'before', prebuilt);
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
  if (!damage || !build || !prebuilt) return empty([issue('unknown', '尚未选择角色和明确输出。')]);
  const resolved = resolveStructuredHitExecution(runtime, actorId, record, {
    conditions,
    prebuilt,
    allowTriggerPending: true,
    collectAssumptions: true,
  });
  if (!resolved.ok && resolved.reason === 'guard') {
    return empty([issue(resolved.code, resolved.message)]);
  }
  const { frame, assumptions: frameAssumptions } = prebuilt;
  const target = runtime.context.targets.find(entry => entry.id === frame.targetId);
  const assumptions: CalculationAssumption[] = [...frameAssumptions, ...defaultEnemyAssumption(target)];
  const selected = resolved.ok ? resolved.selected : findBuildHit(build, damage.hit);
  const triggerPending = resolved.triggerPending;
  const skill = selected?.talent;
  const hit = selected?.hit;
  let result: StructuredDamageEvaluation;
  if (resolved.ok) {
    const rawResult = evaluateDamageQueryPrepared(
      resolved.evalPrepared,
      {
        kind: 'hit',
        output: {
          eventId: resolved.frame.eventId,
          outputId: resolved.selected.hit.id,
          actorId: resolved.frame.ownerId,
          contributorIds: resolved.selected.hit.coordinated ? [actorId] : [],
          family: resolved.frame.hit!.family,
          computation: { kind: 'formula', invocation: resolved.invocation, frame: resolved.frame },
        },
      },
      { limits: { trace: calculationBudgets.trace - 2 }, attributeReader, feasibility: runtime.feasibility },
    );
    result = resolved.assumptions.length
      ? { ...rawResult, assumptions: [...resolved.assumptions, ...(rawResult.assumptions ?? [])] }
      : rawResult;
  } else {
    result = evaluateStructuredHitPrepared(
      runtime.team,
      runtimePreparedContext(runtime),
      { actorId, hit: damage.hit, frame: resolved.requestFrame!, critMode: damage.crit, reactionMode: resolved.reactionMode },
      { attributeReader, resolvedElement: !hit?.coordinated ? frame.hit?.element : undefined },
    );
  }
  const issues = resultIssues(result);
  if (triggerPending) issues.push(issue('unknown', '反应触发归属尚未确认。'));
  const base = authoredHit(build.character.metadata, skill?.id, hit?.id)?.base;
  const primary = Array.isArray(base) ? base[0] : undefined;
  const selectedMultiplier = skill ? talentParameterAt(skill, primary?.parameter, runtime.team.talentRank(build, skill.category)) : undefined;
  const dealer = hit?.coordinated ? result.outputs[0]?.actorId : actorId;
  const dealtPanel = dealer && dealer !== actorId ? readRuntimePanel(runtime, dealer, record) : panel;
  const dealtElement = dealer && hit?.coordinated ? runtime.builds.get(dealer)?.character.identity.element : undefined;
  const resolvedElement = dealtElement ?? frame.hit?.element;
  const resolvedHit = hit && resolvedElement ? { ...hit, element: resolvedElement } : hit;
  const breakdown = damageBreakdown(runtime.data, damage, resolvedHit, result);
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
