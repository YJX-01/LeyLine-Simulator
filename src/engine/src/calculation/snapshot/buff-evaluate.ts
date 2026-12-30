import {
  buffEventSelectors,
  createTalentRankReader,
  definitionKey,
  findBuildHit,
  isDamageConditionalTarget,
  isTransformative,
  partyInfusionFact,
  subjectFacts,
  type Build,
  type CalculationBinding,
  type CalculationBundle,
  type CalculationFact,
  type CombatFrame,
  type DamageRequest,
  type EffectDefinition,
  type Project,
  type ProjectReaction,
  type Value,
} from '@leyline/schema';
import { projectBuffContext } from '../project/project';
import {
  bindingSubject,
  calculatorHitRadiance,
  calculatorPersonalInfusion,
  hitPremiseFacts,
  selectedHitBranchPredicate,
  selectionFacts,
  type CalculatorFactField,
  type CalculatorFactSetting,
} from '../runtime/condition-presets';
import {
  buildStaticTeamFacts,
  compareNumericRelation,
  derivedTeamFactKeys,
  effectDynamicFactDeps,
  entityHitInputKeys,
  evaluateStaticPermanentPredicate,
  formulaTemplateOf,
  isUnconditionalPermanentEffect,
  reduceConditionGroup,
} from '../runtime/effect-predicates';
import { resolveConfirmedBuffPredicateDefaults } from '../runtime/effect-resolution';
import {
  buffEndMs,
  buildRecipientIdentity,
  calculationEffectInstanceId,
  effectRecipientMatches,
  grantedBuildEffects,
  grantedGleamEffects,
  grantedPolarFieldEffects,
  grantedResonances,
  hitMatches,
  instanceActive,
  isGrantVisibleInView,
} from '../runtime/effects';
import {
  buffConditionsMet,
  calculatorEffectControls,
  type BuffControlSpec,
  type BuffRuntimeFacts,
  type BuffTriggerMeta,
  type CalculatorBuffEvaluationEntry,
  type RuntimeBuffContext,
  type RuntimeEffectInstance,
} from './buffs';
import {
  calculatorFactValue,
  calculatorHitElement,
  calculatorIntervals,
  calculatorOnFieldActor,
  setCalculatorFact,
  withCurrentConditions,
} from './conditions';

// ---------------------------------------------------------------------------
// Grant choice evaluation
// ---------------------------------------------------------------------------

type TalentParam = Extract<CalculationBinding, { kind: 'talent-parameter' }>;
type MatchedGrant = ReturnType<typeof grantedBuildEffects>[number] & {
  ownerId: string;
  build: Build;
  target: string;
  card: NonNullable<NonNullable<Build['character']['metadata']['calculator']>['buffs']>[string] | undefined;
  interval?: NonNullable<Project['sceneEffects']>[number];
};
type BuffQueryState = NonNullable<ReturnType<typeof resolveBuffQueryState>>;
type CastTriggerInfo = ReturnType<typeof resolveCastTriggerInfo>;
type EvaluatedItem = {
  entry: CalculatorBuffEvaluationEntry;
  kind: 'triggerable-cast' | 'triggerable-confirm' | 'active-instance';
  endMs?: number;
};

const STAT_COMPONENT_EXPANSIONS: readonly [string, readonly string[]][] = [
  ['attribute.attack', ['attribute.attackPercent', 'attribute.flatAttack', 'attribute.whiteAttack']],
  ['attribute.hp', ['attribute.hpPercent', 'attribute.flatHp', 'attribute.whiteHp']],
  ['attribute.defense', ['attribute.defensePercent', 'attribute.flatDefense', 'attribute.whiteDefense']],
];

const expandStatTargets = (targets: Set<string>) => {
  for (const [stat, components] of STAT_COMPONENT_EXPANSIONS) {
    if (targets.has(stat)) for (const c of components) targets.add(c);
  }
};

function collectBindingDeps(binding: CalculationBinding | undefined, out: Set<string> | undefined, readParam: (b: TalentParam) => void) {
  if (!binding) return;
  if (binding.kind === 'attribute' || binding.kind === 'enemy' || binding.kind === 'team-attribute') out?.add(binding.key.id);
  else if (binding.kind === 'talent-parameter') readParam(binding);
  else if (binding.kind === 'formula') {
    for (const input of Object.values(binding.inputs)) collectBindingDeps(input, out, readParam);
  }
}

function collectHitFactValues(
  selected: NonNullable<ReturnType<typeof findBuildHit>>,
  sourceId: string,
  ownerBuild: Build | undefined,
  current: DamageRequest,
): Map<string, boolean | number | string> {
  const values = new Map<string, boolean | number | string>();
  const record = (subject: object, key: string, value: unknown) => {
    if (value != null && typeof value !== 'object') values.set(JSON.stringify([subject, key]), value as boolean | number | string);
  };
  const { talent: skill, hit } = selected;
  const actorSubject = { kind: 'actor', id: sourceId } as const;
  const eventSubject = { kind: 'event' } as const;
  const radiance = calculatorHitRadiance(selected);
  if (radiance) {
    const cur = calculatorFactValue(current, 'radiance', sourceId);
    record(actorSubject, 'radiance', typeof cur === 'string' && radiance.validOptions.includes(cur) ? cur : radiance.defaultValue);
  }
  const branchPredicate = selectedHitBranchPredicate(selected);
  const premise = branchPredicate
    ? hitPremiseFacts(branchPredicate, selected.entity.calculation.bundle, {
      constellation: ownerBuild?.constellation ?? 0,
      ascension: ownerBuild?.ascension ?? 6,
      hitInputs: skill?.inputs,
      recipient: sourceId,
    })
    : [];
  for (const setting of premise) {
    if (!(radiance && setting.key === 'radiance')) record(setting.subject ?? actorSubject, setting.key, setting.value.value);
  }
  const infusion = calculatorPersonalInfusion(selected, ownerBuild?.constellation ?? 0, sourceId);
  if (infusion) {
    const val = calculatorFactValue(current, infusion.key, sourceId);
    record(actorSubject, infusion.key, typeof val === 'boolean' ? val : infusion.defaultValue);
  }
  for (const key of [hit.elementBy, partyInfusionFact, ...(skill?.inputs ?? []).map(i => i.id)]) {
    if (key) record(eventSubject, key, calculatorFactValue(current, key, sourceId, eventSubject));
  }
  return values;
}

function collectHitPremiseValues(
  selected: NonNullable<ReturnType<typeof findBuildHit>>,
  sourceId: string,
): Map<string, boolean | number | string> {
  const values = new Map<string, boolean | number | string>();
  const branchPredicate = selectedHitBranchPredicate(selected);
  if (!branchPredicate) return values;
  const actorSubject = { kind: 'actor', id: sourceId } as const;
  for (const setting of selectionFacts(branchPredicate, selected.entity.calculation.bundle, true, sourceId)) {
    if (setting.value.value != null && typeof setting.value.value !== 'object') {
      values.set(JSON.stringify([setting.subject ?? actorSubject, setting.key]), setting.value.value as boolean | number | string);
    }
  }
  return values;
}

function collectHitTargets(
  hit: NonNullable<ReturnType<typeof findBuildHit>>['hit'] | undefined,
  family: string | undefined,
  frame: CombatFrame['hit'],
  reaction: ProjectReaction | undefined,
  damageReaction: DamageRequest['reaction'] | undefined,
  readParam: (b: TalentParam) => void,
  hasReactionAttribute: (id: string) => boolean,
): Set<string> {
  const targets = new Set<string>();
  for (const [key, output] of Object.entries(hit?.damage ?? {})) {
    if (!family || key === family) {
      for (const b of Object.values(output.bindings)) collectBindingDeps(b, targets, readParam);
      collectBindingDeps(output.predicate, undefined, readParam);
    }
  }
  if (family === 'ordinary' && (!damageReaction || damageReaction === 'none')) {
    const baseTargets = new Set<string>();
    for (const b of Object.values(hit?.base.bindings ?? {})) collectBindingDeps(b, baseTargets, readParam);
    if (!baseTargets.has('attribute.elementalMastery')) targets.delete('attribute.elementalMastery');
    targets.delete('attribute.amplifyingReactionBonus');
    targets.delete('attribute.additiveReactionBonus');
  } else if (damageReaction && damageReaction !== 'none') {
    targets.add('attribute.elementalMastery');
    if (damageReaction.type === 'melt' || damageReaction.type === 'vaporize') targets.add('attribute.amplifyingReactionBonus');
    if (damageReaction.type === 'aggravate' || damageReaction.type === 'spread') targets.add('attribute.additiveReactionBonus');
  }
  if (frame?.element) targets.add('target.resistance.' + frame.element);
  if (reaction) {
    const group = reaction.family.startsWith('lunar-') ? 'lunar' : family;
    targets.add('attribute.elementalMastery');
    targets.add(`attribute.reaction.${group}.damageBonus`);
    targets.add(`attribute.reaction.${group}.flatBaseBonus`);
    if (isTransformative(reaction.family)) {
      targets.add(`attribute.reaction.${reaction.family}.coefficient`);
      targets.add('attribute.reaction.transformative.critRate');
      targets.add('attribute.reaction.transformative.critDamage');
    } else {
      targets.add('attribute.critRate');
      targets.add('attribute.critDamage');
      targets.add(`attribute.reaction.${group}.baseBonus`);
      targets.add(`attribute.reaction.${group}.elevation`);
      const coeffBonusAttr = `attribute.reaction.${group}.coefficientBonus`;
      if (hasReactionAttribute(coeffBonusAttr)) targets.add(coeffBonusAttr);
    }
  }
  expandStatTargets(targets);
  return targets;
}

function collectConsumedStats(
  initialTargets: Set<string>,
  applicableEffects: readonly { effect: EffectDefinition; ownerId: string }[],
  hasOrdinaryHit: boolean,
  readParam: (b: TalentParam, ownerId: string) => void,
): Set<string> {
  const consumed = new Set(initialTargets);
  let changed = true;
  while (changed) {
    changed = false;
    for (const { effect, ownerId } of applicableEffects) {
      const target = effect.target.kind === 'attribute' ? effect.target.attribute.id : effect.target.port;
      if (!consumed.has(target) && !(target === 'base-flat' && hasOrdinaryHit)) continue;
      const before = consumed.size;
      const read = (b: TalentParam) => readParam(b, ownerId);
      collectBindingDeps(effect.value, consumed, read);
      collectBindingDeps(effect.predicate, undefined, read);
      expandStatTargets(consumed);
      if (consumed.size > before) changed = true;
    }
  }
  return consumed;
}

function evalHitPredicate(
  binding: CalculationBinding | undefined,
  bundle: CalculationBundle,
  ownerId: string,
  recipientId: string,
  sourceId: string,
  build: Build,
  hitFactValues: ReadonlyMap<string, boolean | number | string>,
  teamFacts: Record<string, CalculationFact>,
): boolean | undefined {
  if (!binding) return undefined;
  const readFact = (scope: Extract<CalculationBinding, { kind: 'fact' }>['scope'], key: string) => {
    if (scope === 'team' && derivedTeamFactKeys.has(key)) return teamFacts[key]?.value?.value ?? undefined;
    const subject = bindingSubject(scope, ownerId, recipientId, sourceId);
    return subject ? hitFactValues.get(JSON.stringify([subject, key])) : undefined;
  };
  if (binding.kind === 'fact') {
    const v = readFact(binding.scope, binding.key);
    return typeof v === 'boolean' ? v : undefined;
  }
  if (binding.kind !== 'formula') return undefined;
  const tpl = formulaTemplateOf(bundle, binding.formula);
  if (!tpl) return undefined;
  if (tpl.id === 'condition-group') {
    const terms = Object.values(binding.inputs).map(term => evalHitPredicate(term, bundle, ownerId, recipientId, sourceId, build, hitFactValues, teamFacts));
    return reduceConditionGroup(tpl.operator, tpl.negate, terms);
  }
  if (tpl.id === 'enum-condition') {
    const input = binding.inputs[tpl.input];
    if (input?.kind !== 'fact') return undefined;
    const v = readFact(input.scope, input.key);
    return v === undefined ? undefined : v === tpl.equals;
  }
  if ((tpl.id === 'threshold-condition' || tpl.id === 'quantity-condition') && tpl.threshold !== undefined) {
    const input = binding.inputs[tpl.input];
    const num = input?.kind === 'actor-state'
      ? (input.property === 'constellation' ? build.constellation : build.ascension)
      : input?.kind === 'fact' ? readFact(input.scope, input.key) : undefined;
    return typeof num === 'number' ? compareNumericRelation(num, tpl.relation, tpl.threshold) : undefined;
  }
  return undefined;
}

function collectInheritedFacts(
  context: RuntimeBuffContext,
  timeMs: number,
  event: RuntimeBuffContext['events'][number] | undefined,
  derived: Record<string, Record<string, CalculationFact>> | undefined,
): Map<string, Record<string, CalculationFact>> {
  const inherited = new Map<string, Record<string, CalculationFact>>();
  const merge = (subject: object, facts: Record<string, CalculationFact>) => {
    const key = JSON.stringify(subject);
    inherited.set(key, { ...inherited.get(key), ...facts });
  };
  merge({ kind: 'team' }, context.teamFacts);
  for (const interval of context.factIntervals) {
    if (interval.startMs <= timeMs && timeMs < interval.endMs) merge(interval.subject, interval.facts);
  }
  for (const [id, facts] of Object.entries(derived ?? {})) merge({ kind: 'actor', id }, facts);
  for (const row of event?.subjectFacts ?? []) {
    const nonPreset = Object.fromEntries(Object.entries(row.values).filter(([, f]) => f.provenance !== 'preset'));
    if (Object.keys(nonPreset).length) merge(row.subject, nonPreset);
  }
  if (event) merge({ kind: 'event' }, event.facts);
  return inherited;
}

function resolveBuffQueryState(
  project: Project,
  sourceId: string,
  damage: DamageRequest,
  timeMs: number,
  recordId: string | undefined,
  intervals: ReturnType<typeof calculatorIntervals>,
  precomputedContext?: RuntimeBuffContext,
) {
  const members = project.candidate.actors;
  const rank = createTalentRankReader(members);
  const builds = new Map(members.map(m => [m.id, m.build]));
  const context = precomputedContext ?? projectBuffContext(project, true);
  if (!context) return null;
  const selected = findBuildHit(builds.get(sourceId), damage.hit);
  const reaction = !damage.hit.hitId ? project.timeline.find(r => r.id === recordId)?.reactionEvent : undefined;
  const skill = selected?.talent;
  const hit = selected?.hit;
  const dealer = hit?.coordinated ? calculatorOnFieldActor(project, damage, timeMs, recordId) : undefined;
  if (hit?.coordinated && !dealer) return null;
  const recipientId = dealer?.id ?? sourceId;
  const recipientIntervals = recipientId === sourceId ? intervals : calculatorIntervals(project, recipientId, timeMs, recordId);
  const current = withCurrentConditions(damage, recipientIntervals, recipientId);
  const families = Object.keys(hit?.damage ?? {});
  const family = reaction ? (isTransformative(reaction.family) ? 'transformative' : reaction.family) : families.length === 1 ? families[0] : undefined;
  let frame: CombatFrame['hit'] = null;
  if (reaction && family) {
    frame = { skillId: null, hitId: null, category: null, element: reaction.element, family, origin: 'reaction', reactionId: reaction.family };
  } else if (selected && hit && family) {
    const element = dealer?.build?.character.identity.element ?? dealer?.element
      ?? calculatorHitElement(project, current, selected, sourceId, timeMs, recordId, family);
    frame = {
      skillId: skill?.id ?? null, hitId: hit.id, category: hit.category, element, family, origin: hit.origin,
      reactionId: damage.reaction && damage.reaction !== 'none' ? damage.reaction.type : null,
    };
  }
  const hitFactValues = selected && hit ? collectHitFactValues(selected, sourceId, builds.get(sourceId), current) : new Map<string, boolean | number | string>();
  const hitPremiseValues = selected && hit ? collectHitPremiseValues(selected, sourceId) : new Map<string, boolean | number | string>();
  const order = project.timeline.find(r => r.id === recordId)?.order ?? Infinity;
  const skillRankActors = new Set<string>();
  const readTalentParameter = (binding: TalentParam, ownerId = recipientId) => {
    const actorId = binding.actor.role === 'owner'
      ? ownerId
      : binding.actor.role === 'recipient' ? recipientId : binding.actor.role === 'contributor' && hit?.coordinated ? sourceId : undefined;
    if (!actorId || skillRankActors.has(actorId)) return;
    const t = builds.get(actorId)?.character.talents.find(e => e.id === binding.skillId);
    if (t?.category === 'skill' && t.parameters.some(p => p.id === binding.parameterId)) skillRankActors.add(actorId);
  };
  const hasReactionAttribute = (id: string) => context.attributes.has(definitionKey({ namespace: 'builtin', id }));
  const targets = collectHitTargets(hit, family, frame, reaction, damage.reaction, readTalentParameter, hasReactionAttribute);
  const disabled = new Set(project.effectRevisions?.filter(e => e.disabled).map(e => e.instanceId));
  const applications = new Map(damage.effectApplications?.map(e => [e.instanceId, e.active]));
  const event = context.events.find(item => item.id === recordId && item.timeMs === timeMs);
  const derived = event?.derivedStates?.before;
  const inherited = collectInheritedFacts(context, timeMs, event, derived);
  const hasExplicitFact = (factKey: string, defaultOwner: string, subject?: CalculatorFactField['subject']) => {
    const targetSubject = subject ?? { kind: 'actor', id: defaultOwner };
    const fact = subjectFacts(current.facts, targetSubject)?.[factKey];
    if (fact) return fact.provenance !== 'preset' && fact.value != null;
    if (targetSubject.kind === 'actor' && ['onField', 'hpRatio', 'shielded'].includes(factKey)) return false;
    const inheritedFact = inherited.get(JSON.stringify(targetSubject))?.[factKey];
    return inheritedFact !== undefined && inheritedFact.provenance !== 'preset' && inheritedFact.value != null;
  };
  const staticTeamFacts = buildStaticTeamFacts(members);
  return {
    project, staticTeamFacts,
    sourceId, recipientId, selected, reaction, hasQueryTarget: Boolean(selected || reaction), skill, hit, family, frame,
    targets, skillRankActors, hitFactValues, hitPremiseValues, derived, inherited, readTalentParameter, hasExplicitFact,
    members, builds, rank, context, current, timeMs, recordId, order, disabled, applications,
  };
}

function collectMatchedGrants(project: Project, query: BuffQueryState, timeMs = query.timeMs): MatchedGrant[] {
  const { members, builds, context, recipientId, frame, family } = query;
  const publicBuffs = grantedResonances(members);
  const polarField = grantedPolarFieldEffects(members);
  const gleamGrants = grantedGleamEffects(members);
  const matchedGrants: MatchedGrant[] = [];
  for (const { id: ownerId, build } of members) {
    if (!build) continue;
    const ownerGrants = [
      ...grantedBuildEffects(build),
      ...(publicBuffs?.ownerId === ownerId ? publicBuffs.grants : []),
      ...(polarField?.ownerId === ownerId ? polarField.grants : []),
      ...(gleamGrants.get(ownerId) ?? []),
      ...(context.sceneGrants.get(ownerId) ?? []),
    ];
    for (const grant of ownerGrants) {
      const { effect, resonance, gleam, field, scene } = grant;
      const interval = scene && project.sceneEffects?.find(s => s.definition.id === scene.id && s.startMs <= timeMs && timeMs < s.endMs);
      if ((scene && !interval) || hitMatches(effect.appliesTo, frame) === false) continue;
      if (effectRecipientMatches(effect.recipient, ownerId, recipientId, buildRecipientIdentity(builds.get(recipientId))) === false) continue;
      const target = effect.target.kind === 'attribute' ? effect.target.attribute.id : effect.target.port;
      if (family && target.startsWith('attribute.reaction.stellar-') && !target.startsWith('attribute.reaction.' + family + '.')) continue;
      const card = scene || resonance || gleam || field ? undefined : grant.entity.metadata.calculator?.buffs?.[effect.buff?.id ?? effect.identity.id];
      if (!isGrantVisibleInView(grant, 'damage-hit')) continue;
      matchedGrants.push({ ...grant, ownerId, build, target, card, ...(interval ? { interval } : {}) });
    }
  }
  return matchedGrants;
}

function shouldSkipSharedResistanceGrant(grant: MatchedGrant, frame: CombatFrame['hit'], matchedGrants: readonly MatchedGrant[]): boolean {
  const { ownerId, effect: { buff, predicate }, target } = grant;
  return Boolean(
    frame?.element
    && target !== 'target.resistance.' + frame.element
    && buff
    && target.startsWith('target.resistance.')
    && predicate?.kind === 'fact'
    && predicate.type.kind === 'boolean'
    && matchedGrants.some(
      o => o.ownerId === ownerId
        && o.effect.buff && definitionKey(o.effect.buff) === definitionKey(buff)
        && o.target.startsWith('target.resistance.')
        && o.effect.predicate?.kind === 'fact' && o.effect.predicate.type.kind === 'boolean'
        && o.effect.predicate.key !== predicate.key,
    ),
  );
}

function resolveCastTriggerInfo(
  effect: EffectDefinition,
  character: Build['character'],
  skill: Build['character']['talents'][number] | undefined,
  teammate: boolean,
) {
  const castSelectors = effect.trigger.kind === 'event'
    ? buffEventSelectors(effect.trigger.selector).filter(b => b.kinds.includes('action') && !b.observation)
    : [];
  const matchesCast = (t: Build['character']['talents'][number]) => castSelectors.some(
    b => (!b.skillIds || b.skillIds.includes(t.id)) && (!b.categories || b.categories.includes(t.category)),
  );
  const matchedCastSkills = castSelectors.length ? character.talents.filter(matchesCast) : [];
  const matchedCastSkill = castSelectors.length
    ? (!teammate && skill && matchesCast(skill) ? skill : matchedCastSkills[0])
    : undefined;
  return {
    castSelectors,
    matchedCastSkills,
    matchedCastSkill,
    castCategories: [...new Set(matchedCastSkills.map(t => t.category))],
  };
}

function selectActiveEffectSources(
  context: RuntimeBuffContext,
  ownerId: string,
  effect: EffectDefinition,
  recipientId: string,
  position: { id: string; timeMs: number; order: number },
  disabled: ReadonlySet<string>,
  applications: ReadonlyMap<string, boolean | null>,
): RuntimeEffectInstance[] {
  const rawSources = (context.instances.get(calculationEffectInstanceId(ownerId, effect.identity, null)) ?? []).filter(
    i => (effect.trigger.kind === 'permanent' || i.source || i.buffInterval)
      && (!i.buffInterval?.recipientId || i.buffInterval.recipientId === recipientId)
      && instanceActive(i, position, 'before') === true,
  );
  const hasActiveInterval = rawSources.some(i => {
    if (!i.buffInterval || i.buffInterval.disabled) return false;
    const instId = calculationEffectInstanceId(ownerId, effect.buff ?? effect.identity, i.buffInterval.id);
    return !disabled.has(instId) && applications.get(instId) !== false;
  });
  return hasActiveInterval ? rawSources.filter(i => Boolean(i.source || i.buffInterval)) : rawSources;
}

function materializeIntervalCurrent(
  current: DamageRequest,
  buffInterval: NonNullable<RuntimeEffectInstance['buffInterval']>,
  ownerId: string,
  recipientId: string,
  fields: readonly CalculatorFactField[],
  confirmedDefaults?: ReadonlyMap<string, Value>,
): DamageRequest {
  const cloned: DamageRequest = {
    ...current,
    facts: current.facts ? current.facts.map(r => ({ subject: r.subject, values: { ...r.values } })) : [],
  };
  const setPresetIfMissing = (subj: NonNullable<CalculatorFactField['subject']>, key: string, value: Value) => {
    const existing = subjectFacts(cloned.facts, subj)?.[key];
    if (existing === undefined || existing.provenance === 'preset' || existing.value == null) {
      setCalculatorFact(cloned, { key, subject: subj, value }, ownerId, 'preset');
    }
  };
  for (const field of fields) {
    if (field.inherited !== undefined) setPresetIfMissing(field.subject ?? { kind: 'actor', id: ownerId }, field.key, field.inherited);
  }
  for (const [key, val] of confirmedDefaults ?? []) {
    if (key.startsWith('source:')) continue;
    if (key === 'recipient:onField') {
      if (buffInterval.recipientId === recipientId) setPresetIfMissing({ kind: 'actor', id: recipientId }, 'onField', val);
      continue;
    }
    const matched = fields.filter(f => f.key === key);
    const targetSubjects = matched.length
      ? matched.map(f => f.subject ?? { kind: 'actor' as const, id: ownerId })
      : [{ kind: 'actor' as const, id: ownerId }];
    for (const subj of targetSubjects) setPresetIfMissing(subj, key, val);
  }
  for (const [key, val] of Object.entries(buffInterval.facts ?? {})) {
    const matched = fields.filter(f => f.key === key);
    if (matched.length) {
      for (const field of matched) setCalculatorFact(cloned, { key, subject: field.subject, value: val }, ownerId, 'explicit');
    } else {
      setCalculatorFact(cloned, { key, value: val }, ownerId, 'explicit');
    }
  }
  return cloned;
}

function mergeEffectiveIntervalFacts(
  confirmedDefaults: ReadonlyMap<string, Value> | undefined,
  intervalFacts: Readonly<Record<string, Value>> | undefined,
): Record<string, Value> | undefined {
  const merged: Record<string, Value> = {};
  for (const [k, v] of confirmedDefaults ?? []) {
    if (!k.startsWith('source:') && k !== 'recipient:onField') merged[k] = v;
  }
  if (intervalFacts) Object.assign(merged, intervalFacts);
  return Object.keys(merged).length ? merged : undefined;
}

type GrantPremise = {
  grant: MatchedGrant;
  isUnconditional: boolean;
  staticPredicateMet: boolean;
  controls: BuffControlSpec;
  castInfo: CastTriggerInfo;
  teammate: boolean;
  sources: RuntimeEffectInstance[];
  valueFields: readonly Pick<CalculatorFactField, 'key' | 'subject'>[];
  hasPredicateFact: boolean;
  hasValueFact: boolean;
  predicateFactsExplicit: boolean;
  timing?: { durationMs: number; maxLayers: number };
  nextLayer?: { durationMs: number; maxLayers: number };
  baseFacts?: BuffRuntimeFacts;
  baseEntry: Omit<CalculatorBuffEvaluationEntry, 'id' | 'disabled' | 'inherent' | 'checked'>;
};

/** Phase 1: check relevance, derive editable controls, predicate/value explicitness, and active instances. */
function resolveGrantPremise(
  grant: MatchedGrant,
  query: BuffQueryState,
  consumedStats: ReadonlySet<string>,
  position: { id: string; timeMs: number; order: number },
  sourceId: string,
): GrantPremise | undefined {
  const { ownerId, build, entity, effect, scene, target, interval } = grant;
  const relevant = !query.hasQueryTarget
    || consumedStats.has(target)
    || (target === 'base-flat' && Boolean(query.hit?.damage.ordinary))
    || (target === 'attribute.skillTalentLevelBonus' && query.skillRankActors.has(query.recipientId));
  if (query.hasQueryTarget && isDamageConditionalTarget(target, entity.calculation.bundle.attributes) && !relevant) return undefined;

  const hitInputKeys = scene ? undefined : entityHitInputKeys(entity);
  const depOptions = scene ? { excludeKeys: new Set([scene.id]), hitInputKeys } : { hitInputKeys };
  const deps = effectDynamicFactDeps(effect, depOptions);
  const withSubject = (dep: (typeof deps.predicate)[number]) => ({
    key: dep.key,
    subject: bindingSubject(dep.scope, ownerId, query.recipientId, sourceId),
  });
  const nonDerivedPredicateFields = deps.predicate.filter(f => f.at !== 'source-event').map(withSubject);
  const teammate = ownerId !== sourceId;
  if (!teammate && query.hitPremiseValues.size > 0 && nonDerivedPredicateFields.length > 0
    && evalHitPredicate(effect.predicate, entity.calculation.bundle, ownerId, query.recipientId, sourceId, build, query.hitPremiseValues, {}) === false) {
    return undefined;
  }

  const rawControls = calculatorEffectControls(effect, entity.calculation.bundle, ownerId, query.recipientId, sourceId, build.constellation);
  const declarations = scene ? interval?.definition.facts : entity.metadata.facts;
  const controls: BuffControlSpec = {
    ...rawControls,
    fields: rawControls.fields
      .filter(f => f.key !== scene?.id && !query.hitPremiseValues.has(JSON.stringify([f.subject ?? { kind: 'actor', id: ownerId }, f.key])))
      .map(f => ({ ...f, label: declarations?.[f.key]?.label, inherited: query.inherited.get(JSON.stringify(f.subject))?.[f.key]?.value ?? undefined })),
  };
  const valueFields = deps.value.filter(f => f.at !== 'source-event' && f.key !== 'hpRatio').map(withSubject);
  const hasPredicateFact = deps.predicate.length > 0 || Boolean(controls.hp);
  const hasValueFact = deps.value.length > 0;
  const explicit = effect.application === 'explicit';
  const isUnconditional = isUnconditionalPermanentEffect(effect, depOptions);
  const staticPredicateMet = effect.trigger.kind !== 'permanent'
    || evaluateStaticPermanentPredicate(effect.predicate, entity.calculation.bundle, ownerId, query.project, query.staticTeamFacts) !== false;
  const sources = selectActiveEffectSources(query.context, ownerId, effect, query.recipientId, position, query.disabled, query.applications);
  const hitSatisfied = Boolean(
    !teammate && effect.trigger.kind === 'permanent' && !explicit
    && !controls.hp && !controls.stacks && !hasValueFact && nonDerivedPredicateFields.length > 0
    && evalHitPredicate(effect.predicate, entity.calculation.bundle, ownerId, query.recipientId, sourceId, build, query.hitFactValues, query.context.teamFacts) === true,
  );
  const predicateFactsExplicit = (!nonDerivedPredicateFields.length || hitSatisfied || nonDerivedPredicateFields.some(f => query.hasExplicitFact(f.key, ownerId, f.subject)))
    && (!controls.hp || query.hasExplicitFact('hpRatio', ownerId, controls.hp.subject));
  const timing = effect.lifetime.kind === 'interval'
    ? { durationMs: effect.lifetime.durationMs, maxLayers: effect.stacking.maxStacks }
    : undefined;
  const nextLayer = timing && sources.length < timing.maxLayers
    ? { ...timing, maxLayers: timing.maxLayers - sources.length }
    : undefined;
  const castInfo = resolveCastTriggerInfo(effect, build.character, query.skill, teammate);
  const exclusive = effect.stacking?.retain === 'highest-priority' && effect.stacking.maxStacks === 1
    ? { group: effect.stacking.group, priority: effect.priority ?? 0 }
    : undefined;
  const hasDerived = Boolean(query.derived?.[ownerId]);
  const hasTeam = Object.keys(query.context.teamFacts).length > 0;
  const baseFacts: BuffRuntimeFacts | undefined = hasDerived || hasTeam
    ? { ...(hasDerived ? { derived: query.derived![ownerId] } : {}), ...(hasTeam ? { team: query.context.teamFacts } : {}) }
    : undefined;
  const baseEntry: GrantPremise['baseEntry'] = {
    ownerId, effect: effect.buff ?? effect.identity, relevant, target, modifiers: [{ id: effect.identity.id, target }],
    explicit, ...(exclusive ? { exclusive } : {}), ...(baseFacts ? { facts: baseFacts } : {}), controls,
  };
  return { grant, isUnconditional, staticPredicateMet, controls, castInfo, teammate, sources, valueFields, hasPredicateFact, hasValueFact, predicateFactsExplicit, timing, nextLayer, baseFacts, baseEntry };
}

/** Phase 2: build triggerable cast/confirm choice when the grant can still be newly applied. */
function buildTriggerableChoice(premise: GrantPremise, query: BuffQueryState): EvaluatedItem | undefined {
  const { grant: { ownerId, effect }, controls, castInfo, teammate, sources, hasPredicateFact, hasValueFact, nextLayer, baseEntry } = premise;
  if ((!sources.length || nextLayer) && castInfo.castSelectors.length && castInfo.matchedCastSkill) {
    const id = calculationEffectInstanceId(ownerId, effect.buff ?? effect.identity, null);
    const guaranteed = Boolean(
      !sources.length && !teammate && query.skill && castInfo.matchedCastSkill.id === query.skill.id
      && !baseEntry.explicit && !controls.toggleFact && !controls.requirements.length && !controls.anyRequirements?.length
      && !controls.hp && !controls.stacks && !hasPredicateFact && !hasValueFact && !effect.windowFact,
    );
    const trigger: BuffTriggerMeta = {
      skill: castInfo.matchedCastSkill.id,
      ...(guaranteed ? { guaranteed: true } : {}),
      ...(nextLayer ? { timing: nextLayer } : {}),
    };
    return {
      kind: 'triggerable-cast',
      entry: { ...baseEntry, id, disabled: query.disabled.has(id), inherent: false, trigger, checked: guaranteed && !query.disabled.has(id) && buffConditionsMet(baseEntry, query.current) },
    };
  }
  if (nextLayer && effect.trigger.kind === 'event' && effect.lifetime.kind === 'interval') {
    const id = calculationEffectInstanceId(ownerId, effect.buff ?? effect.identity, null);
    return {
      kind: 'triggerable-confirm',
      entry: { ...baseEntry, id, checked: false, disabled: false, inherent: false, trigger: { confirm: true, timing: nextLayer } },
    };
  }
  return undefined;
}

/** Phase 3: materialize one active runtime instance (permanent or timed interval) into a choice entry. */
function buildActiveInstanceChoice(premise: GrantPremise, instance: RuntimeEffectInstance, query: BuffQueryState, timeMs: number): EvaluatedItem {
  const { grant: { ownerId, entity, effect }, isUnconditional, staticPredicateMet, controls, valueFields, hasValueFact, predicateFactsExplicit, timing, baseFacts, baseEntry } = premise;
  const { source: sourceEvent, buffInterval } = instance;
  const endMs = buffInterval ? buffInterval.endMs : buffEndMs(effect, sourceEvent, instance.until);
  const id = calculationEffectInstanceId(ownerId, effect.buff ?? effect.identity, buffInterval?.id ?? sourceEvent?.id ?? null);
  const isDisabled = query.disabled.has(id) || Boolean(buffInterval?.disabled);
  const intervalFacts = buffInterval?.facts;
  const confirmedDefaults = buffInterval
    ? resolveConfirmedBuffPredicateDefaults(entity.calculation.bundle.effects, definitionKey(effect.buff ?? effect.identity), ref => formulaTemplateOf(entity.calculation.bundle, ref), definitionKey, effect.recipient)
    : undefined;
  const instanceCurrent = buffInterval
    ? materializeIntervalCurrent(query.current, buffInterval, ownerId, query.recipientId, controls.fields, confirmedDefaults)
    : query.current;
  const instanceControls: BuffControlSpec = intervalFacts && Object.keys(intervalFacts).length
    ? { ...controls, fields: controls.fields.map(f => (Object.hasOwn(intervalFacts, f.key) ? { ...f, inherited: intervalFacts[f.key] } : f)) }
    : controls;
  const instanceValueFactsActive = !hasValueFact || valueFields.every(f => (intervalFacts && Object.hasOwn(intervalFacts, f.key)) || query.hasExplicitFact(f.key, ownerId, f.subject));
  const instanceConditionsMet = buffConditionsMet({ ownerId, controls: instanceControls, facts: baseFacts }, instanceCurrent);
  const checked = !isDisabled
    && staticPredicateMet
    && (baseEntry.explicit ? query.applications.get(id) === true : (Boolean(buffInterval) || predicateFactsExplicit) && instanceValueFactsActive)
    && instanceConditionsMet;
  const inherent = Boolean(
    !sourceEvent && !buffInterval && isUnconditional && staticPredicateMet
    && !controls.toggleFact && !controls.stacks && !controls.hp && instanceConditionsMet,
  );
  const effectiveIntervalFacts = buffInterval ? mergeEffectiveIntervalFacts(confirmedDefaults, intervalFacts) : undefined;
  const instanceFacts = effectiveIntervalFacts ? { ...(baseFacts ?? {}), interval: effectiveIntervalFacts } : baseFacts;
  const instanceTiming = buffInterval && buffInterval.startMs === timeMs && timing
    ? { ...timing, maxLayers: 1, source: buffInterval.id, remainingMs: Math.max(1, endMs - timeMs) }
    : undefined;
  return {
    kind: 'active-instance',
    ...((buffInterval || sourceEvent) && timing ? { endMs } : {}),
    entry: {
      ...baseEntry, id, controls: instanceControls,
      ...(instanceFacts ? { facts: instanceFacts } : {}),
      ...(instanceTiming ? { trigger: { timing: instanceTiming } } : {}),
      inherent, disabled: isDisabled, checked,
    },
  };
}

function evaluateSingleGrant(
  grant: MatchedGrant,
  query: BuffQueryState,
  consumedStats: ReadonlySet<string>,
  position: { id: string; timeMs: number; order: number },
  timeMs: number,
  sourceId: string,
) {
  const premise = resolveGrantPremise(grant, query, consumedStats, position, sourceId);
  if (!premise) return undefined;
  const items: EvaluatedItem[] = [];
  const triggerable = buildTriggerableChoice(premise, query);
  if (triggerable) items.push(triggerable);
  for (const instance of premise.sources) items.push(buildActiveInstanceChoice(premise, instance, query, timeMs));
  return { grant, controls: premise.controls, castContext: premise.castInfo, items };
}

/** Evaluate all applicable buff grants and runtime instances with zero UI display metadata assembly. */
export function resolveEvaluatedGrantChoices(
  project: Project,
  sourceId: string,
  damage: DamageRequest,
  timeMs: number,
  recordId?: string,
  intervals = calculatorIntervals(project, sourceId, timeMs, recordId),
  precomputedContext?: RuntimeBuffContext,
) {
  const query = resolveBuffQueryState(project, sourceId, damage, timeMs, recordId, intervals, precomputedContext);
  if (!query) return null;
  const matchedGrants = collectMatchedGrants(project, query, timeMs);
  const consumedStats = query.hasQueryTarget
    ? collectConsumedStats(query.targets, matchedGrants, Boolean(query.hit?.damage.ordinary), query.readTalentParameter)
    : query.targets;
  const position = { id: recordId ?? '', timeMs, order: query.order };
  const grants = matchedGrants.flatMap(grant => {
    if (shouldSkipSharedResistanceGrant(grant, query.frame, matchedGrants)) return [];
    const evaluated = evaluateSingleGrant(grant, query, consumedStats, position, timeMs, sourceId);
    return evaluated ? [evaluated] : [];
  });
  return { rank: query.rank, timeMs, context: query.context, grants };
}

// ---------------------------------------------------------------------------
// Choice merging
// ---------------------------------------------------------------------------

const subjectKeySig = (item: { key: string; subject?: object }) => JSON.stringify([item.subject ?? null, item.key]);
const reqSig = (req: CalculatorFactSetting) => JSON.stringify([req.subject ?? null, req.key, req.value]);

function appendUnique<T>(target: T[], additions: readonly T[], sig: (item: T) => string) {
  const seen = new Set(target.map(sig));
  for (const item of additions) {
    const s = sig(item);
    if (!seen.has(s)) {
      seen.add(s);
      target.push(item);
    }
  }
}

function mergeEntryCore(previous: CalculatorBuffEvaluationEntry, choice: CalculatorBuffEvaluationEntry) {
  previous.relevant ||= choice.relevant;
  if (choice.controls.fieldMaxes) {
    previous.controls.fieldMaxes = { ...(previous.controls.fieldMaxes ?? {}) };
    for (const [k, max] of Object.entries(choice.controls.fieldMaxes)) {
      previous.controls.fieldMaxes[k] = previous.controls.fieldMaxes[k] === undefined ? max : Math.max(previous.controls.fieldMaxes[k], max);
    }
  }
  appendUnique(previous.controls.fields, choice.controls.fields, subjectKeySig);
  previous.modifiers.push(...choice.modifiers);
  appendUnique(previous.controls.requirements, choice.controls.requirements, subjectKeySig);
  if (choice.controls.anyRequirements?.length) {
    const mergedAny = previous.controls.anyRequirements ?? [];
    appendUnique(mergedAny, choice.controls.anyRequirements, g => JSON.stringify(g));
    previous.controls.anyRequirements = mergedAny;
  }
  previous.explicit ||= choice.explicit;
  previous.disabled ||= choice.disabled;
  if (choice.exclusive && (!previous.exclusive || choice.exclusive.priority > previous.exclusive.priority)) previous.exclusive = choice.exclusive;
  if (previous.trigger || choice.trigger) {
    const prevG = Boolean(previous.trigger?.guaranteed);
    const nextG = Boolean(choice.trigger?.guaranteed);
    previous.trigger = {
      ...(previous.trigger ?? choice.trigger),
      guaranteed: (prevG || nextG) && (!previous.trigger?.skill || prevG) && (!choice.trigger?.skill || nextG),
    };
  }
  previous.controls.toggleFact ??= choice.controls.toggleFact;
  previous.controls.toggleSubject ??= choice.controls.toggleSubject;
  previous.controls.hp ??= choice.controls.hp;
  previous.controls.stacks ??= choice.controls.stacks;
  previous.checked &&= choice.checked;
  if (choice.facts?.interval) {
    previous.facts = { ...(previous.facts ?? {}), interval: { ...(previous.facts?.interval ?? {}), ...choice.facts.interval } };
  }
  previous.inherent = Boolean(previous.inherent && choice.inherent);
}

function reconcileMultiSpecRequirements(
  item: CalculatorBuffEvaluationEntry,
  specRequirements: readonly (readonly CalculatorFactSetting[])[],
  specChecked: readonly boolean[],
  specInherent: readonly boolean[],
) {
  if (specRequirements.length < 2 || specChecked.length !== specRequirements.length) return;
  const isStaticControlOnly = !item.explicit
    && !item.disabled
    && !item.trigger?.confirm
    && !item.trigger?.skill
    && !item.controls.toggleFact
    && !item.controls.stacks
    && !item.controls.hp
    && !item.controls.anyRequirements?.length
    && item.controls.fields.every(f => f.fromTrigger || (f.subject?.kind === 'team' && derivedTeamFactKeys.has(f.key)));
  if (specRequirements.every(r => r.length === 0) && isStaticControlOnly && specInherent.some(Boolean)) {
    item.checked = specChecked.some(Boolean);
    item.inherent = true;
    return;
  }
  const specMaps = specRequirements.map(reqs => new Map(reqs.map(r => [reqSig(r), r])));
  const commonReqs = specRequirements[0].filter(r => specMaps.every(m => m.has(reqSig(r))));
  const commonSigs = new Set(commonReqs.map(reqSig));
  const triggerReady = !item.trigger?.confirm && (!item.trigger?.skill || Boolean(item.trigger?.guaranteed));
  if (specRequirements.some(r => r.length === commonReqs.length) && specRequirements.some(r => r.length > commonReqs.length)) {
    const optionalMap = new Map<string, CalculatorFactSetting>();
    for (const reqs of specRequirements) {
      for (const req of reqs) {
        const s = reqSig(req);
        if (!commonSigs.has(s) && !optionalMap.has(s)) optionalMap.set(s, req);
      }
    }
    item.controls.requirements = commonReqs;
    if (optionalMap.size) item.controls.optionalRequirements = [...optionalMap.values()];
    if (
      isStaticControlOnly
      && specRequirements.some((r, i) => r.length === commonReqs.length && specInherent[i])
      && [...optionalMap.values()].every(r => r.subject?.kind === 'team' && derivedTeamFactKeys.has(r.key))
    ) {
      item.inherent = true;
    }
    item.checked = triggerReady && specRequirements.some((r, i) => r.length === commonReqs.length && specChecked[i]);
    return;
  }
  const extras = specRequirements.map(reqs => reqs.filter(r => !commonSigs.has(reqSig(r))));
  const allSinglePositiveCount = extras.every(
    l => l.length === 1 && l[0].value.kind === 'quantity' && l[0].value.unit === 'count' && Number(l[0].value.value) >= 1,
  );
  if (!allSinglePositiveCount) return;
  const firstFieldSig = subjectKeySig(extras[0][0]);
  if (!extras.every(l => subjectKeySig(l[0]) === firstFieldSig)) return;
  const byCount = new Map<number, CalculatorFactSetting>();
  for (const [req] of extras) {
    const c = Number(req.value.value);
    if (!byCount.has(c)) byCount.set(c, req);
  }
  if (byCount.size < 2) return;
  item.controls.requirements = commonReqs;
  item.controls.anyRequirements = [...(item.controls.anyRequirements ?? []), [...byCount.entries()].sort((a, b) => b[0] - a[0]).map(([, req]) => [req])];
  item.checked = triggerReady && specChecked.some(Boolean);
}

/** Merge duplicate evaluation or display buff entries by instance ID, reconciling multi-spec requirements. */
export function mergeEvaluationChoices<T extends CalculatorBuffEvaluationEntry>(
  choices: readonly T[],
  mergeExtra?: (previous: T, incoming: T) => void,
): T[] {
  const grouped = new Map<string, T>();
  const checkedById = new Map<string, boolean[]>();
  const inherentById = new Map<string, boolean[]>();
  const specsById = new Map<string, CalculatorFactSetting[][]>();
  for (const choice of choices) {
    const previous = grouped.get(choice.id);
    if (!previous) {
      grouped.set(choice.id, {
        ...choice,
        modifiers: [...choice.modifiers],
        controls: {
          ...choice.controls,
          fields: [...choice.controls.fields],
          requirements: [...choice.controls.requirements],
          ...(choice.controls.anyRequirements ? { anyRequirements: [...choice.controls.anyRequirements] } : {}),
        },
      });
      checkedById.set(choice.id, [choice.checked]);
      inherentById.set(choice.id, [Boolean(choice.inherent)]);
      specsById.set(choice.id, [[...choice.controls.requirements]]);
      continue;
    }
    checkedById.get(choice.id)!.push(choice.checked);
    inherentById.get(choice.id)!.push(Boolean(choice.inherent));
    specsById.get(choice.id)!.push([...choice.controls.requirements]);
    mergeEntryCore(previous, choice);
    mergeExtra?.(previous, choice);
  }
  const merged = [...grouped.values()];
  for (const item of merged) {
    const specChecked = checkedById.get(item.id);
    const specInherent = inherentById.get(item.id);
    const specRequirements = specsById.get(item.id);
    if (specChecked && specInherent && specRequirements) {
      reconcileMultiSpecRequirements(item, specRequirements, specChecked, specInherent);
    }
  }
  return merged;
}

/** Collect and merge pure evaluation buff entries for a hit or reaction query without UI presentation decoration. */
export function evaluateCalculatorBuffChoices(
  project: Project,
  sourceId: string,
  damage: DamageRequest,
  timeMs: number,
  recordId?: string,
  intervals = calculatorIntervals(project, sourceId, timeMs, recordId),
  precomputedContext?: RuntimeBuffContext,
): CalculatorBuffEvaluationEntry[] {
  const batch = resolveEvaluatedGrantChoices(project, sourceId, damage, timeMs, recordId, intervals, precomputedContext);
  return batch ? mergeEvaluationChoices(batch.grants.flatMap(item => item.items.map(entry => entry.entry))) : [];
}
