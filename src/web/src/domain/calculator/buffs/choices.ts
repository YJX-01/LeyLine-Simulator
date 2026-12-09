import {
  buffEndMs,
  buildRecipientIdentity,
  calculationEffectInstanceId,
  effectRecipientMatches,
  grantedBuildEffects,
  grantedGleamEffects,
  grantedResonances,
  hitMatches,
  instanceActive,
  projectBuffContext,
  stackExpiryUncertain,
} from '@leyline/engine';
import {
  buffEventSelectors,
  createTalentRankReader,
  definitionKey,
  findBuildHit,
  isCalculatorDamageModifier,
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
} from '@leyline/schema';
import {
  bindingFactFields,
  bindingSubject,
  calculatorFactValue,
  calculatorHitElement,
  calculatorHitRadiance,
  calculatorIntervals,
  calculatorOnFieldActor,
  calculatorPersonalInfusion,
  derivedTeamFactKeys,
  hitPremiseFacts,
  selectedHitBranchPredicate,
  withCurrentConditions,
} from '../conditions';
import { buffConditionsMet, calculatorEffectControls, resolveBuffRecipientScope } from './controls';
import { describeBuffEffectPart, formatMergedEffectParts, sourceAttributes } from './describe';
import { describeBuffAutoNote } from './note';
import type { CalculatorFactSetting } from '../conditions';
import type { BuffEntity, CalculatorBuff, RuntimeBuffContext } from './types';

const conditionalNonDamageTargets = new Set(['attribute.energyRecharge', 'attribute.healingBonus']);

function resonanceElement(effectId: string): string | undefined {
  return /^resonance\.(pyro|hydro|cryo|dendro|geo|anemo|electro)\b/.exec(effectId)?.[1];
}

function collectHitFactValues(
  selected: NonNullable<ReturnType<typeof findBuildHit>>,
  sourceId: string,
  ownerBuild: Build | undefined,
  current: DamageRequest,
): Map<string, boolean | number | string> {
  const hitFactValues = new Map<string, boolean | number | string>();
  const { talent: skill, hit } = selected;
  const radiance = calculatorHitRadiance(selected);
  const currentRadiance = radiance ? calculatorFactValue(current, 'radiance', sourceId) : undefined;
  const radianceValue = radiance
    ? (typeof currentRadiance === 'string' && radiance.validOptions.includes(currentRadiance) ? currentRadiance : radiance.defaultValue)
    : undefined;
  if (radiance && radianceValue !== undefined) {
    hitFactValues.set(JSON.stringify([{ kind: 'actor', id: sourceId }, 'radiance']), radianceValue);
  }
  const branchPredicate = selectedHitBranchPredicate(selected);
  const premise = branchPredicate ? hitPremiseFacts(branchPredicate, selected.entity.calculation.bundle, {
    constellation: ownerBuild?.constellation ?? 0,
    ascension: ownerBuild?.ascension ?? 6,
    hitInputs: skill?.inputs, recipient: sourceId,
  }) : [];
  for (const setting of premise) {
    if (radiance && setting.key === 'radiance') continue;
    hitFactValues.set(JSON.stringify([setting.subject ?? { kind: 'actor', id: sourceId }, setting.key]), setting.value.value);
  }
  const infusion = calculatorPersonalInfusion(selected, ownerBuild?.constellation ?? 0, sourceId);
  if (infusion) {
    const value = calculatorFactValue(current, infusion.key, sourceId);
    hitFactValues.set(JSON.stringify([{ kind: 'actor', id: sourceId }, infusion.key]), typeof value === 'boolean' ? value : infusion.defaultValue);
  }
  if (hit.elementBy) {
    const value = calculatorFactValue(current, hit.elementBy, sourceId, { kind: 'event' });
    if (value != null && typeof value !== 'object') {
      hitFactValues.set(JSON.stringify([{ kind: 'event' }, hit.elementBy]), value as boolean | number | string);
    }
  }
  const partyInfusion = calculatorFactValue(current, partyInfusionFact, sourceId, { kind: 'event' });
  if (partyInfusion != null && typeof partyInfusion !== 'object') {
    hitFactValues.set(JSON.stringify([{ kind: 'event' }, partyInfusionFact]), partyInfusion as boolean | number | string);
  }
  for (const input of skill?.inputs ?? []) {
    const value = calculatorFactValue(current, input.id, sourceId, { kind: 'event' });
    if (value != null && typeof value !== 'object') {
      hitFactValues.set(JSON.stringify([{ kind: 'event' }, input.id]), value as boolean | number | string);
    }
  }
  return hitFactValues;
}

type TalentParameterBinding = Extract<CalculationBinding, { kind: 'talent-parameter' }>;

function collectBindingDependencies(
  binding: CalculationBinding | undefined,
  out: Set<string> | undefined,
  readTalentParameter: (binding: TalentParameterBinding) => void,
) {
  if (!binding) return;
  if (binding.kind === 'attribute' || binding.kind === 'enemy' || binding.kind === 'team-attribute') {
    out?.add(binding.key.id);
  } else if (binding.kind === 'talent-parameter') {
    readTalentParameter(binding);
  } else if (binding.kind === 'formula') {
    for (const input of Object.values(binding.inputs)) collectBindingDependencies(input, out, readTalentParameter);
  }
}

function expandStatTargets(targets: Set<string>) {
  if (targets.has('attribute.attack')) {
    targets.add('attribute.attackPercent');
    targets.add('attribute.flatAttack');
    targets.add('attribute.whiteAttack');
  }
  if (targets.has('attribute.hp')) {
    targets.add('attribute.hpPercent');
    targets.add('attribute.flatHp');
    targets.add('attribute.whiteHp');
  }
  if (targets.has('attribute.defense')) {
    targets.add('attribute.defensePercent');
    targets.add('attribute.flatDefense');
    targets.add('attribute.whiteDefense');
  }
}

function collectHitTargets(
  hit: NonNullable<ReturnType<typeof findBuildHit>>['hit'] | undefined,
  family: string | undefined,
  frame: CombatFrame['hit'],
  reaction: ProjectReaction | undefined,
  damageReaction: DamageRequest['reaction'] | undefined,
  readTalentParameter: (binding: TalentParameterBinding) => void,
): Set<string> {
  const hitTargets = new Set<string>();
  for (const [key, output] of Object.entries(hit?.damage ?? {})) {
    if (!family || key === family) {
      for (const binding of Object.values(output.bindings)) collectBindingDependencies(binding, hitTargets, readTalentParameter);
      collectBindingDependencies(output.predicate, undefined, readTalentParameter);
    }
  }
  if (family === 'ordinary' && (!damageReaction || damageReaction === 'none')) {
    const baseTargets = new Set<string>();
    for (const binding of Object.values(hit?.base.bindings ?? {})) collectBindingDependencies(binding, baseTargets, readTalentParameter);
    if (!baseTargets.has('attribute.elementalMastery')) hitTargets.delete('attribute.elementalMastery');
    hitTargets.delete('attribute.amplifyingReactionBonus');
    hitTargets.delete('attribute.additiveReactionBonus');
  } else if (damageReaction && damageReaction !== 'none') {
    hitTargets.add('attribute.elementalMastery');
    if (damageReaction.type === 'melt' || damageReaction.type === 'vaporize') hitTargets.add('attribute.amplifyingReactionBonus');
    if (damageReaction.type === 'aggravate' || damageReaction.type === 'spread') hitTargets.add('attribute.additiveReactionBonus');
  }
  if (frame?.element) hitTargets.add('target.resistance.' + frame.element);
  if (reaction) {
    hitTargets.add('attribute.elementalMastery');
    const group = reaction.family.startsWith('lunar-') ? 'lunar' : family;
    hitTargets.add('attribute.reaction.' + group + '.damageBonus');
    hitTargets.add('attribute.reaction.' + group + '.flatBaseBonus');
    if (isTransformative(reaction.family)) {
      hitTargets.add('attribute.reaction.' + reaction.family + '.coefficient');
      hitTargets.add('attribute.reaction.transformative.critRate');
      hitTargets.add('attribute.reaction.transformative.critDamage');
    } else {
      hitTargets.add('attribute.critRate');
      hitTargets.add('attribute.critDamage');
      hitTargets.add('attribute.reaction.' + group + '.baseBonus');
      hitTargets.add('attribute.reaction.' + group + '.elevation');
    }
  }
  expandStatTargets(hitTargets);
  return hitTargets;
}

/** Propagate attribute dependencies backward through conversion effects so consumed ER/healing/stat buffs stay reachable. */
function collectConsumedStats(
  initialTargets: Set<string>,
  applicableEffects: readonly { effect: EffectDefinition; ownerId: string }[],
  hasOrdinaryHit: boolean,
  readTalentParameter: (binding: TalentParameterBinding, ownerId: string) => void,
): Set<string> {
  const consumed = new Set(initialTargets);
  let changed = true;
  while (changed) {
    changed = false;
    for (const { effect, ownerId } of applicableEffects) {
      const target = effect.target.kind === 'attribute' ? effect.target.attribute.id : effect.target.port;
      const matches = consumed.has(target) || (target === 'base-flat' && hasOrdinaryHit);
      if (!matches) continue;
      const before = consumed.size;
      const readEffectParameter = (binding: TalentParameterBinding) => readTalentParameter(binding, ownerId);
      collectBindingDependencies(effect.value, consumed, readEffectParameter);
      collectBindingDependencies(effect.predicate, undefined, readEffectParameter);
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
    if (!subject) return undefined;
    return hitFactValues.get(JSON.stringify([subject, key]));
  };
  if (binding.kind === 'fact') {
    const value = readFact(binding.scope, binding.key);
    return typeof value === 'boolean' ? value : undefined;
  }
  if (binding.kind !== 'formula') return undefined;
  const template = bundle.formulas.find(entry => definitionKey(entry.identity) === definitionKey(binding.formula))?.template;
  if (!template) return undefined;
  if (template.id === 'condition-group') {
    const results = Object.values(binding.inputs).map(term =>
      evalHitPredicate(term, bundle, ownerId, recipientId, sourceId, build, hitFactValues, teamFacts));
    if (template.terms === 1) return results[0] === undefined ? undefined : results[0] !== template.negate;
    if (template.operator === 'all') {
      const value = results.includes(false) ? false : results.every(v => v === true) ? true : undefined;
      return value === undefined ? undefined : value !== template.negate;
    }
    const value = results.includes(true) ? true : results.every(v => v === false) ? false : undefined;
    return value === undefined ? undefined : value !== template.negate;
  }
  if (template.id === 'enum-condition') {
    const input = binding.inputs[template.input];
    if (input?.kind !== 'fact') return undefined;
    const value = readFact(input.scope, input.key);
    return value === undefined ? undefined : value === template.equals;
  }
  if ((template.id === 'threshold-condition' || template.id === 'quantity-condition') && template.threshold !== undefined) {
    const input = binding.inputs[template.input];
    const num = input?.kind === 'actor-state'
      ? (input.property === 'constellation' ? build.constellation : build.ascension)
      : input?.kind === 'fact'
        ? readFact(input.scope, input.key)
        : undefined;
    if (typeof num !== 'number') return undefined;
    switch (template.relation) {
      case 'gt': return num > template.threshold;
      case 'gte': return num >= template.threshold;
      case 'lt': return num < template.threshold;
      case 'lte': return num <= template.threshold;
      case 'eq': return num === template.threshold;
    }
  }
  return undefined;
}

function collectInheritedFacts(
  context: RuntimeBuffContext,
  timeMs: number,
  recordId: string | undefined,
  event: RuntimeBuffContext['events'][number] | undefined,
  derived: Record<string, Record<string, CalculationFact>> | undefined,
): Map<string, Record<string, CalculationFact>> {
  const inherited = new Map<string, Record<string, CalculationFact>>();
  function mergeFacts(subject: object, facts: Record<string, CalculationFact>) {
    const key = JSON.stringify(subject);
    inherited.set(key, { ...inherited.get(key), ...facts });
  }
  mergeFacts({ kind: 'team' }, context.teamFacts);
  for (const interval of context.factIntervals) {
    if (interval.startMs <= timeMs && timeMs < interval.endMs) mergeFacts(interval.subject, interval.facts);
  }
  for (const [id, facts] of Object.entries(derived ?? {})) mergeFacts({ kind: 'actor', id }, facts);
  for (const stateFrame of context.stateFrames ?? []) {
    if (stateFrame.eventId === recordId && stateFrame.phase === 'before') mergeFacts(stateFrame.subject, stateFrame.facts);
  }
  for (const row of event?.subjectFacts ?? []) {
    const nonPreset = Object.fromEntries(Object.entries(row.values).filter(([, fact]) => fact.provenance !== 'preset'));
    if (Object.keys(nonPreset).length) mergeFacts(row.subject, nonPreset);
  }
  if (event) mergeFacts({ kind: 'event' }, event.facts);
  return inherited;
}

function mergeBuffChoices(choices: CalculatorBuff[]): CalculatorBuff[] {
  const grouped = new Map<string, CalculatorBuff>();
  const checkedById = new Map<string, boolean[]>();
  for (const choice of choices) {
    const previous = grouped.get(choice.id);
    if (!previous) {
      grouped.set(choice.id, { ...choice, requirements: [...choice.requirements] });
      checkedById.set(choice.id, [choice.checked]);
      continue;
    }
    checkedById.get(choice.id)!.push(choice.checked);
    previous.relevant ||= choice.relevant;
    if (choice.modifierSpecs?.length) {
      previous.modifierSpecs = [...(previous.modifierSpecs ?? []), ...choice.modifierSpecs];
    }
    if (choice.fieldMaxes) {
      previous.fieldMaxes = { ...(previous.fieldMaxes ?? {}) };
      for (const [key, max] of Object.entries(choice.fieldMaxes)) {
        previous.fieldMaxes[key] = previous.fieldMaxes[key] === undefined ? max : Math.max(previous.fieldMaxes[key], max);
      }
    }
    if (previous.effectParts && choice.effectParts) {
      previous.effectParts.push(...choice.effectParts);
      previous.description = formatMergedEffectParts(previous.effectParts);
    } else {
      previous.description += '；' + choice.description;
    }
    for (const field of choice.fields) {
      if (!previous.fields.some(existing => existing.key === field.key && JSON.stringify(existing.subject) === JSON.stringify(field.subject))) {
        previous.fields.push(field);
      }
    }
    previous.modifiers.push(...choice.modifiers);
    for (const req of choice.requirements) {
      if (!previous.requirements.some(existing => existing.key === req.key && JSON.stringify(existing.subject) === JSON.stringify(req.subject))) {
        previous.requirements.push(req);
      }
    }
    if (choice.anyRequirements?.length) {
      const mergedAny = previous.anyRequirements ?? [];
      for (const group of choice.anyRequirements) {
        const sig = JSON.stringify(group);
        if (!mergedAny.some(existing => JSON.stringify(existing) === sig)) mergedAny.push(group);
      }
      previous.anyRequirements = mergedAny;
    }
    previous.explicit ||= choice.explicit;
    previous.disabled ||= choice.disabled;
    if (choice.priority !== undefined && (previous.priority === undefined || choice.priority > previous.priority)) {
      previous.priority = choice.priority;
    }
    previous.stacking ??= choice.stacking;
    const hitSatisfied = (!previous.hasPredicateFact || Boolean(previous.hitSatisfied))
      && (!choice.hasPredicateFact || Boolean(choice.hitSatisfied));
    previous.hasPredicateFact = Boolean(previous.hasPredicateFact || choice.hasPredicateFact);
    previous.hasValueFact = Boolean(previous.hasValueFact || choice.hasValueFact);
    previous.hitSatisfied = previous.hasPredicateFact && hitSatisfied;
    previous.teammate = Boolean(previous.teammate || choice.teammate);
    previous.guaranteedTrigger = Boolean((previous.guaranteedTrigger || choice.guaranteedTrigger)
      && (!previous.triggerSkill || previous.guaranteedTrigger) && (!choice.triggerSkill || choice.guaranteedTrigger));
    previous.toggleFact ??= choice.toggleFact;
    previous.toggleSubject ??= choice.toggleSubject;
    previous.hp ??= choice.hp;
    previous.stacks ??= choice.stacks;
    previous.autoNote ??= choice.autoNote;
    previous.checked &&= choice.checked;
    if (previous.recipientScope === 'owner' && choice.recipientScope && choice.recipientScope !== 'owner') {
      previous.recipientScope = choice.recipientScope;
    }
    previous.inherent = Boolean(previous.inherent && choice.inherent);
    if (choice.capturedStats) {
      if (previous.capturedStats) {
        for (const attr of choice.capturedStats.attributes) {
          if (!previous.capturedStats.attributes.includes(attr)) previous.capturedStats.attributes.push(attr);
        }
      } else previous.capturedStats = choice.capturedStats;
    }
  }
  const reqSig = (req: CalculatorFactSetting) => JSON.stringify([req.subject ?? null, req.key, req.value]);
  const reqFieldSig = (req: CalculatorFactSetting) => JSON.stringify([req.subject ?? null, req.key]);
  const merged = [...grouped.values()];
  for (const item of merged) {
    const specs = item.modifierSpecs;
    const specChecked = checkedById.get(item.id);
    if (!specs || specs.length < 2 || !specChecked || specChecked.length !== specs.length) continue;
    const specMaps = specs.map(spec => new Map(spec.requirements.map(req => [reqSig(req), req])));
    const commonReqs = specs[0].requirements.filter(req => {
      const sig = reqSig(req);
      return specMaps.every(map => map.has(sig));
    });
    const commonSigs = new Set(commonReqs.map(reqSig));
    const hasBaseSpec = specs.some(spec => spec.requirements.length === commonReqs.length);
    const hasExtraSpec = specs.some(spec => spec.requirements.length > commonReqs.length);
    if (hasBaseSpec && hasExtraSpec) {
      const optionalReqs: CalculatorFactSetting[] = [];
      const seenOptional = new Set<string>();
      for (const spec of specs) {
        for (const req of spec.requirements) {
          const sig = reqSig(req);
          if (commonSigs.has(sig) || seenOptional.has(sig)) continue;
          seenOptional.add(sig);
          optionalReqs.push(req);
        }
      }
      item.requirements = commonReqs;
      if (optionalReqs.length) item.optionalRequirements = optionalReqs;
      const baseChecked = specs.some((spec, index) => spec.requirements.length === commonReqs.length && specChecked[index]);
      item.checked = !item.confirmTrigger && (!item.triggerSkill || Boolean(item.guaranteedTrigger)) && baseChecked;
      continue;
    }

    const extras = specs.map(spec => spec.requirements.filter(req => !commonSigs.has(reqSig(req))));
    if (!extras.every(list =>
      list.length === 1
      && list[0].value.kind === 'quantity'
      && list[0].value.unit === 'count'
      && Number(list[0].value.value) >= 1)) {
      continue;
    }
    const firstFieldSig = reqFieldSig(extras[0][0]);
    if (!extras.every(list => reqFieldSig(list[0]) === firstFieldSig)) continue;
    const byCount = new Map<number, CalculatorFactSetting>();
    for (const [req] of extras) {
      const count = Number(req.value.value);
      if (!byCount.has(count)) byCount.set(count, req);
    }
    if (byCount.size < 2) continue;
    // Sort descending so enableCalculatorBuff defaults to the maximum tier when enabling the card.
    const tierBranches = [...byCount.entries()]
      .sort((a, b) => b[0] - a[0])
      .map(([, req]) => [req]);
    item.requirements = commonReqs;
    item.anyRequirements = [...(item.anyRequirements ?? []), tierBranches];
    const anyChecked = specChecked.some(Boolean);
    item.checked = !item.confirmTrigger && (!item.triggerSkill || Boolean(item.guaranteedTrigger)) && anyChecked;
  }
  return merged;
}

/** Collect and group all applicable buff options for a hit or reaction query at a given timestamp. */
export function calculatorBuffChoices(
  project: Project,
  sourceId: string,
  damage: DamageRequest,
  timeMs: number,
  recordId?: string,
  intervals = calculatorIntervals(project, sourceId, timeMs, recordId),
): CalculatorBuff[] {
  const members = project.candidate.actors;
  const rank = createTalentRankReader(members);
  const builds = new Map(members.map(member => [member.id, member.build]));
  const context = projectBuffContext(project, true);
  if (!context) return [];
  const selected = findBuildHit(builds.get(sourceId), damage.hit);
  const reaction = !damage.hit.hitId ? project.timeline.find(record => record.id === recordId)?.reactionEvent : undefined;
  const skill = selected?.talent;
  const hit = selected?.hit;
  const dealer = hit?.coordinated ? calculatorOnFieldActor(project, damage, timeMs, recordId) : undefined;
  if (hit?.coordinated && !dealer) return [];
  const recipientId = dealer?.id ?? sourceId;
  const current = withCurrentConditions(damage, recipientId === sourceId ? intervals : calculatorIntervals(project, recipientId, timeMs, recordId), recipientId);
  const families = Object.keys(hit?.damage ?? {});
  const family = reaction ? (isTransformative(reaction.family) ? 'transformative' : reaction.family)
    : families.length === 1 ? families[0] : undefined;
  const frame: CombatFrame['hit'] = reaction && family
    ? { skillId: null, hitId: null, category: null, element: reaction.element, family, origin: 'reaction', reactionId: reaction.family }
    : selected && hit && family
      ? {
        skillId: skill?.id ?? null,
        hitId: hit.id,
        category: hit.category,
        element: dealer?.build?.character.identity.element ?? dealer?.element ?? calculatorHitElement(project, current, selected, sourceId, timeMs, recordId, family),
        family,
        origin: hit.origin,
        reactionId: damage.reaction && damage.reaction !== 'none' ? damage.reaction.type : null,
      }
      : null;
  const hasQueryTarget = Boolean(selected || reaction);
  const hitFactValues = selected && hit ? collectHitFactValues(selected, sourceId, builds.get(sourceId), current) : new Map();
  const order = project.timeline.find(record => record.id === recordId)?.order ?? Infinity;
  const skillRankActors = new Set<string>();
  function readTalentParameter(binding: TalentParameterBinding, ownerId = recipientId) {
    const actorId = binding.actor.role === 'owner' ? ownerId
      : binding.actor.role === 'recipient' ? recipientId
      : binding.actor.role === 'contributor' && hit?.coordinated ? sourceId : undefined;
    if (!actorId || skillRankActors.has(actorId)) return;
    const talent = builds.get(actorId)?.character.talents.find(talent => talent.id === binding.skillId);
    if (talent?.category === 'skill' && talent.parameters.some(parameter => parameter.id === binding.parameterId)) {
      skillRankActors.add(actorId);
    }
  }
  const hitTargets = collectHitTargets(hit, family, frame, reaction, damage.reaction, readTalentParameter);
  const disabled = new Set(project.effectRevisions?.filter(entry => entry.disabled).map(entry => entry.instanceId));
  const applications = new Map(damage.effectApplications?.map(entry => [entry.instanceId, entry.active]));
  const choices: CalculatorBuff[] = [];
  const publicBuffs = grantedResonances(members);
  const gleamGrants = grantedGleamEffects(members);
  const event = context.events.find(item => item.id === recordId && item.timeMs === timeMs);
  const derived = event?.derivedStates?.before;
  const inherited = collectInheritedFacts(context, timeMs, recordId, event, derived);
  const hasExplicitFact = (factKey: string, defaultOwner: string, subject?: CalculatorBuff['fields'][number]['subject']) => {
    const targetSubject = subject ?? { kind: 'actor', id: defaultOwner };
    const fact = subjectFacts(current.facts, targetSubject)?.[factKey];
    if (fact) return fact.provenance !== 'preset' && fact.value != null;
    if (targetSubject.kind === 'actor' && ['onField', 'hpRatio', 'shielded'].includes(factKey)) return false;
    const inheritedFact = inherited.get(JSON.stringify(targetSubject))?.[factKey];
    return inheritedFact !== undefined && inheritedFact.provenance !== 'preset' && inheritedFact.value != null;
  };

  type MatchedGrant = ReturnType<typeof grantedBuildEffects>[number] & {
    ownerId: string;
    build: Build;
    target: string;
    card: NonNullable<NonNullable<Build['character']['metadata']['calculator']>['buffs']>[string] | undefined;
    interval?: NonNullable<Project['sceneEffects']>[number];
  };
  const matchedGrants: MatchedGrant[] = [];

  for (const { id: ownerId, build } of members) {
    if (!build) continue;
    for (const grant of [
      ...grantedBuildEffects(build),
      ...(publicBuffs?.ownerId === ownerId ? publicBuffs.grants : []),
      ...(gleamGrants.get(ownerId) ?? []),
      ...(context.sceneGrants.get(ownerId) ?? []),
    ]) {
      const { effect, resonance, gleam, scene } = grant;
      const interval = scene && project.sceneEffects?.find(s => s.definition.id === scene.id && s.startMs <= timeMs && timeMs < s.endMs);
      if (scene && !interval) continue;
      if (hitMatches(effect.appliesTo, frame) === false) continue;
      if (effectRecipientMatches(effect.recipient, ownerId, recipientId, buildRecipientIdentity(builds.get(recipientId))) === false) continue;
      const target = effect.target.kind === 'attribute' ? effect.target.attribute.id : effect.target.port;
      if (family && target.startsWith('attribute.reaction.stellar-') && !target.startsWith('attribute.reaction.' + family + '.')) continue;
      const card = scene || resonance || gleam ? undefined : grant.entity.metadata.calculator?.buffs?.[effect.buff?.id ?? effect.identity.id];
      if (!isCalculatorDamageModifier(target, card)) continue;
      matchedGrants.push({ ...grant, ownerId, build, target, card, ...(interval ? { interval } : {}) });
    }
  }

  const consumedStats = hasQueryTarget
    ? collectConsumedStats(hitTargets, matchedGrants, Boolean(hit?.damage.ordinary), readTalentParameter)
    : hitTargets;

  for (const grant of matchedGrants) {
    const { ownerId, build, entity, effect, passive, constellation, talent, set, resonance, gleam, scene, target, card, interval } = grant;
    const { character } = build;
    const portrait = character.derivedFrom?.id ?? character.id;
    const nonDamageWhenUnused = conditionalNonDamageTargets.has(target);
    const relevant = !hasQueryTarget || consumedStats.has(target) || (target === 'base-flat' && Boolean(hit?.damage.ordinary))
      || (target === 'attribute.skillTalentLevelBonus' && skillRankActors.has(recipientId));
    if (hasQueryTarget && nonDamageWhenUnused && !relevant) continue;
    const { buff, predicate } = effect;
    // Independent resistance conditions share a card, so only merge the ones used by this damage query.
    if (frame?.element && target !== 'target.resistance.' + frame.element && buff && target.startsWith('target.resistance.')
      && predicate?.kind === 'fact' && predicate.type.kind === 'boolean'
      && matchedGrants.some(other => other.ownerId === ownerId && other.effect.buff
        && definitionKey(other.effect.buff) === definitionKey(buff) && other.target.startsWith('target.resistance.')
        && other.effect.predicate?.kind === 'fact' && other.effect.predicate.type.kind === 'boolean'
        && other.effect.predicate.key !== predicate.key)) continue;

    const source = scene ? '场景效果' : resonance ? '元素共鸣' : character.identity.name;
    const name = scene?.name ?? resonance ?? gleam ?? passive?.name ?? constellation?.name ?? talent?.name
      ?? (entity.kind === 'character-definition' ? source : entity.name + (set ? ' ' + set.pieces + '件套' : ''));
    const category: CalculatorBuff['category'] = scene ? 'scene'
      : resonance ? 'resonance'
      : gleam ? 'gleam'
      : entity.kind === 'weapon-definition' ? 'weapon'
      : entity.kind === 'artifact-set-definition' ? 'artifact'
      : 'character';
    const originTag = scene ? '场景'
      : resonance ? '共鸣'
      : gleam ? '满辉'
      : entity.kind === 'weapon-definition' ? '武器'
      : entity.kind === 'artifact-set-definition' || set ? '圣遗物'
      : constellation ? '命座'
      : passive ? '天赋'
      : talent ? ({ normal: '普攻', skill: '战技', burst: '爆发' }[talent.category])
      : undefined;
    const recipientScope = resolveBuffRecipientScope(effect, entity.calculation.bundle);

    const resElement = resonance ? resonanceElement(effect.buff?.id ?? effect.identity.id) : undefined;
    const icon: CalculatorBuff['icon'] = scene ? { kind: 'buffs', id: 'crystal-link-crashdamage' }
      : resonance ? (resElement ? { kind: 'elements', id: resElement } : { kind: 'buffs', id: 'crystal-link-all' })
      : gleam ? { kind: 'buffs', id: 'crystal-link-all' }
      : entity.kind === 'weapon-definition' ? { kind: 'weapons', id: entity.id }
      : entity.kind === 'artifact-set-definition' ? { kind: 'artifacts', id: entity.id }
      : constellation ? { kind: 'constellations', id: portrait + '-c' + constellation.rank }
      : passive ? { kind: 'skills', id: portrait + '-passive' + (character.passives.indexOf(passive) + 1) }
      : talent ? { kind: 'skills', id: portrait + '-combat' + ({ normal: 1, skill: 2, burst: 3 }[talent.category]) }
      : { kind: 'characters', id: portrait };
    const effectPart = describeBuffEffectPart(effect, build, entity, rank);
    const description = effectPart.text;
    const controls = calculatorEffectControls(effect, entity.calculation.bundle, ownerId, recipientId, sourceId);
    const declarations = scene ? interval?.definition.facts : entity.metadata.facts;
    const fields = controls.fields.filter(field => field.key !== scene?.id).map(field => ({
      ...field,
      label: declarations?.[field.key]?.label,
      inherited: inherited.get(JSON.stringify(field.subject))?.[field.key]?.value ?? undefined,
    }));
    const counterFacts = effect.counter && [effect.counter.fact, ...(effect.counter.overflowFact ? [effect.counter.overflowFact] : [])];
    const predicateFields = bindingFactFields(effect.predicate, ownerId, recipientId, sourceId).filter(field => !field.fromTrigger);
    const nonDerivedPredicateFields = predicateFields.filter(field => !(field.subject?.kind === 'team' && derivedTeamFactKeys.has(field.key)));
    const valueFields = bindingFactFields(effect.value, ownerId, recipientId, sourceId)
      .filter(field => !field.fromTrigger && field.key !== 'hpRatio' && field.subject?.kind !== 'event'
        && !(field.subject?.kind === 'team' && derivedTeamFactKeys.has(field.key)));
    const hasPredicateFact = nonDerivedPredicateFields.length > 0 || Boolean(controls.hp);
    const hasValueFact = valueFields.length > 0;
    const teammate = ownerId !== sourceId;

    const trigger = effect.trigger;
    const timing = effect.lifetime.kind === 'interval' ? { durationMs: effect.lifetime.durationMs, maxLayers: effect.stacking.maxStacks } : undefined;
    const position = { id: recordId ?? '', timeMs, order };
    const sources = (context.instances.get(calculationEffectInstanceId(ownerId, effect.identity, null)) ?? [])
      .filter(instance => (trigger.kind === 'permanent' || instance.source || instance.buffInterval) && (instanceActive(instance, position, 'before') === true
        || stackExpiryUncertain(instance, timeMs)));
    const hitSatisfied = Boolean(
      !teammate && trigger.kind === 'permanent' && nonDerivedPredicateFields.length > 0 && effect.application !== 'explicit' && !controls.hp && !controls.stacks && !hasValueFact
      && evalHitPredicate(effect.predicate, entity.calculation.bundle, ownerId, recipientId, sourceId, build, hitFactValues, context.teamFacts) === true,
    );
    const hpExplicit = !controls.hp || hasExplicitFact('hpRatio', ownerId, controls.hp.subject);
    const predicateFactsExplicit = (!nonDerivedPredicateFields.length || hitSatisfied
      || nonDerivedPredicateFields.some(field => hasExplicitFact(field.key, ownerId, field.subject))) && hpExplicit;
    const valueFactsActive = !hasValueFact || valueFields.every(field => hasExplicitFact(field.key, ownerId, field.subject));
    const nextLayer = timing && sources.length < timing.maxLayers ? { ...timing, maxLayers: timing.maxLayers - sources.length } : undefined;
    const castSelectors = trigger.kind === 'event' ? buffEventSelectors(trigger.selector).filter(branch => branch.kinds.includes('action') && !branch.observation) : [];
    const matchesCast = (candidateTalent: NonNullable<typeof skill>) => castSelectors.some(branch => (!branch.skillIds || branch.skillIds.includes(candidateTalent.id))
      && (!branch.categories || branch.categories.includes(candidateTalent.category)));
    const matchedCastSkills = castSelectors.length ? character.talents.filter(matchesCast) : [];
    const matchedCastSkill = castSelectors.length
      ? (!teammate && skill && matchesCast(skill) ? skill : matchedCastSkills[0])
      : undefined;
    const castCategoryLabels = [...new Set(matchedCastSkills.map(t => ({ normal: '普通攻击', skill: '元素战技', burst: '元素爆发' }[t.category])))];

    const autoNoteBase = describeBuffAutoNote(effect, entity, {
      castSkillName: matchedCastSkills.length === 1 ? matchedCastSkills[0].name : undefined,
      castCategories: matchedCastSkills.length > 1 ? castCategoryLabels : undefined,
      hp: controls.hp,
      resonance,
      gleam,
      scene: scene?.name,
      hasStacks: Boolean(controls.stacks),
    });
    const formulaHint = gleam ? undefined : effectPart.autoScale?.formulaHint;
    const autoNote = formulaHint && !autoNoteBase.includes(formulaHint)
      ? (autoNoteBase ? `${formulaHint}；${autoNoteBase}` : formulaHint)
      : autoNoteBase;

    const common = {
      ownerId,
      effect: effect.buff ?? effect.identity,
      name,
      alias: card?.alias,
      code: card?.code,
      intro: card?.note,
      category,
      originTag,
      recipientScope,
      autoNote,
      relevant,
      nonDamageWhenUnused,
      source,
      description,
      icon,
      target,
      derivedFacts: derived?.[ownerId],
      derivedTeamFacts: context.teamFacts,
      modifiers: [{ id: effect.identity.id, target }],
      modifierSpecs: [{ id: effect.identity.id, target, requirements: [...controls.requirements], part: effectPart }],
      effectParts: [effectPart],
      ...(effect.priority !== undefined ? { priority: effect.priority } : {}),
      ...(effect.stacking ? { stacking: effect.stacking } : {}),
      explicit: effect.application === 'explicit',
      ...controls,
      fields,
      counterFacts,
      teammate,
      hasPredicateFact,
      hasValueFact,
    };
    const choiceCommon = { ...common, hitSatisfied };

    if ((!sources.length || nextLayer) && castSelectors.length) {
      if (matchedCastSkill) {
        const id = calculationEffectInstanceId(ownerId, effect.buff ?? effect.identity, null);
        const guaranteedTrigger = Boolean(
          !sources.length && !teammate && skill && matchedCastSkill.id === skill.id && !choiceCommon.explicit
          && !controls.toggleFact && !controls.requirements.length && !controls.anyRequirements.length && !controls.hp && !controls.stacks
          && !hasPredicateFact && !hasValueFact && !effect.windowFact,
        );
        const triggerLabel = matchedCastSkills.length === 1 ? matchedCastSkill.name : castCategoryLabels.join('或');
        choices.push({
          ...choiceCommon,
          id,
          checked: guaranteedTrigger && !disabled.has(id) && buffConditionsMet(choiceCommon, current),
          disabled: disabled.has(id),
          triggerSkill: matchedCastSkill.id,
          guaranteedTrigger,
          inherent: false,
          timing: nextLayer,
          note: '施放' + triggerLabel + '后' + (effect.lifetime.kind === 'interval' ? '持续' + effect.lifetime.durationMs / 1000 + '秒' : '生效'),
        });
      }
    } else if (nextLayer && trigger.kind === 'event' && effect.lifetime.kind === 'interval') {
      choices.push({
        ...choiceCommon,
        id: calculationEffectInstanceId(ownerId, effect.buff ?? effect.identity, null),
        checked: false,
        disabled: false,
        confirmTrigger: true,
        guaranteedTrigger: false,
        inherent: false,
        timing: nextLayer,
        note: '确认命中前已触发，持续' + effect.lifetime.durationMs / 1000 + '秒',
      });
    }
    for (const instance of sources) {
      const sourceEvent = instance.source;
      const buffInterval = instance.buffInterval;
      const sourceKey = buffInterval?.id ?? sourceEvent?.id ?? null;
      const captured = sourceEvent?.kind === 'action' ? sourceAttributes(effect.value) : [];
      const endMs = buffInterval
        ? buffInterval.endMs
        : Math.min(buffEndMs(effect, sourceEvent, instance.until), instance.replacedBy?.timeMs ?? Infinity);
      const unknownExpiry = stackExpiryUncertain(instance, timeMs);
      const explicit = choiceCommon.explicit || unknownExpiry;
      const id = calculationEffectInstanceId(ownerId, effect.buff ?? effect.identity, sourceKey);
      const isDisabled = disabled.has(id) || Boolean(buffInterval?.disabled);
      const checked = !isDisabled && (explicit ? applications.get(id) === true : predicateFactsExplicit && valueFactsActive)
        && buffConditionsMet(choiceCommon, current);
      const inherent = Boolean(
        !sourceEvent
        && !buffInterval
        && trigger.kind === 'permanent'
        && !explicit
        && !unknownExpiry
        && !hasPredicateFact
        && !hasValueFact
        && !controls.toggleFact
        && !controls.stacks
        && !controls.hp
        && !effect.windowFact
        && buffConditionsMet(choiceCommon, current),
      );
      choices.push({
        ...choiceCommon,
        id,
        explicit,
        unknownExpiry,
        guaranteedTrigger: false,
        inherent,
        disabled: isDisabled,
        checked,
        triggerTime: buffInterval?.startMs ?? sourceEvent?.timeMs,
        ...(buffInterval && buffInterval.startMs === timeMs && timing
          ? { timing: { ...timing, maxLayers: 1, source: buffInterval.id, remainingMs: Math.max(1, endMs - timeMs) } }
          : sourceEvent?.confirmedBuff && sourceEvent.timeMs === timeMs && timing
            ? { timing: { ...timing, maxLayers: 1, source: sourceEvent.id, remainingMs: endMs - timeMs } }
            : {}),
        ...(sourceEvent && captured.length ? { capturedStats: { recordId: sourceEvent.id, attributes: captured } } : {}),
        note: unknownExpiry ? '缺少本层的刷新记录' : (buffInterval || sourceEvent) && timing ? '剩余' + (endMs - timeMs) / 1000 + '秒' : undefined,
      });
    }
  }
  return mergeBuffChoices(choices);
}
