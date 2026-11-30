import {
  buffEndMs,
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
  findBuildHit,
  isCalculatorDamageModifier,
  isTransformative,
  partyInfusionFact,
  subjectFacts,
  type Build,
  type CalculationBinding,
  type CalculationFact,
  type CombatFrame,
  type DamageRequest,
  type Project,
  type ProjectReaction,
} from '@leyline/schema';
import {
  bindingFactFields,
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
import { buffConditionsMet, calculatorEffectControls } from './controls';
import { describeBuffEffect, sourceAttributes } from './describe';
import type { CalculatorBuff, RuntimeBuffContext } from './types';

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
    hitInputs: skill?.inputs,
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

function collectHitTargets(
  hit: NonNullable<ReturnType<typeof findBuildHit>>['hit'] | undefined,
  family: string | undefined,
  frame: CombatFrame['hit'],
  reaction: ProjectReaction | undefined,
): Set<string> {
  const hitTargets = new Set<string>();
  function readTargets(binding: CalculationBinding) {
    if (binding.kind === 'attribute' || binding.kind === 'enemy') hitTargets.add(binding.key.id);
    if (binding.kind === 'formula') Object.values(binding.inputs).forEach(readTargets);
  }
  for (const [key, output] of Object.entries(hit?.damage ?? {})) {
    if (!family || key === family) Object.values(output.bindings).forEach(readTargets);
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
  return hitTargets;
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
  for (const row of event?.subjectFacts ?? []) mergeFacts(row.subject, row.values);
  if (event) mergeFacts({ kind: 'event' }, event.facts);
  return inherited;
}

function mergeBuffChoices(choices: CalculatorBuff[]): CalculatorBuff[] {
  const grouped = new Map<string, CalculatorBuff>();
  for (const choice of choices) {
    const previous = grouped.get(choice.id);
    if (!previous) {
      grouped.set(choice.id, choice);
      continue;
    }
    previous.relevant ||= choice.relevant;
    previous.description += '；' + choice.description;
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
    previous.explicit ||= choice.explicit;
    previous.disabled ||= choice.disabled;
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
    previous.checked &&= choice.checked;
    if (choice.capturedStats) {
      if (previous.capturedStats) {
        for (const attr of choice.capturedStats.attributes) {
          if (!previous.capturedStats.attributes.includes(attr)) previous.capturedStats.attributes.push(attr);
        }
      } else previous.capturedStats = choice.capturedStats;
    }
  }
  return [...grouped.values()];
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
  const hitFactValues = selected && hit ? collectHitFactValues(selected, sourceId, builds.get(sourceId), current) : new Map();
  const order = project.timeline.find(record => record.id === recordId)?.order ?? Infinity;
  const hitTargets = collectHitTargets(hit, family, frame, reaction);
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

  for (const { id: ownerId, build } of members) {
    if (!build) continue;
    const { character } = build;
    const portrait = character.derivedFrom?.id ?? character.id;
    for (const { entity, effect, passive, constellation, talent, set, resonance, gleam, scene } of [
      ...grantedBuildEffects(build),
      ...(publicBuffs?.ownerId === ownerId ? publicBuffs.grants : []),
      ...(gleamGrants.get(ownerId) ?? []),
      ...(context.sceneGrants.get(ownerId) ?? []),
    ]) {
      const interval = scene && project.sceneEffects?.find(s => s.definition.id === scene.id && s.startMs <= timeMs && timeMs < s.endMs);
      if (scene && !interval) continue;
      if (hitMatches(effect.appliesTo, frame) === false) continue;
      if (effectRecipientMatches(effect.recipient, ownerId, recipientId, builds.get(recipientId)?.character.identity) === false) continue;
      const target = effect.target.kind === 'attribute' ? effect.target.attribute.id : effect.target.port;
      if (family && target.startsWith('attribute.reaction.stellar-') && !target.startsWith('attribute.reaction.' + family + '.')) continue;
      const source = scene ? '场景效果' : resonance ? '元素共鸣' : character.identity.name;
      const name = scene?.name ?? resonance ?? gleam ?? passive?.name ?? constellation?.name ?? talent?.name
        ?? (entity.kind === 'character-definition' ? source : entity.name + (set ? ' ' + set.pieces + '件套' : ''));
      const card = scene || resonance || gleam ? undefined : entity.metadata.calculator?.buffs?.[effect.buff?.id ?? effect.identity.id];
      if (!isCalculatorDamageModifier(target, card)) continue;
      const relevant = hitTargets.has(target) || hitTargets.has(target.replace(/Percent$/, ''))
        || target === 'base-flat' && !!hit?.damage.ordinary;
      const icon: CalculatorBuff['icon'] = entity.kind === 'weapon-definition' ? { kind: 'weapons', id: entity.id }
        : entity.kind === 'artifact-set-definition' ? { kind: 'artifacts', id: entity.id }
        : constellation ? { kind: 'constellations', id: portrait + '-c' + constellation.rank }
        : passive ? { kind: 'skills', id: portrait + '-passive' + (character.passives.indexOf(passive) + 1) }
        : talent ? { kind: 'skills', id: portrait + '-combat' + ({ normal: 1, skill: 2, burst: 3 }[talent.category]) }
        : { kind: 'characters', id: portrait };
      const description = describeBuffEffect(effect, build, entity, rank);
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
      const common = {
        ownerId,
        effect: effect.buff ?? effect.identity,
        name,
        alias: card?.alias,
        code: card?.code,
        intro: card?.note,
        relevant,
        source,
        description,
        icon,
        target,
        derivedFacts: derived?.[ownerId],
        derivedTeamFacts: context.teamFacts,
        modifiers: [{ id: effect.identity.id, target }],
        explicit: effect.application === 'explicit',
        ...controls,
        fields,
        counterFacts,
        teammate,
        hasPredicateFact,
        hasValueFact,
      };
      const trigger = effect.trigger;
      const timing = effect.lifetime.kind === 'interval' ? { durationMs: effect.lifetime.durationMs, maxLayers: effect.stacking.maxStacks } : undefined;
      const position = { id: recordId ?? '', timeMs, order };
      const sources = (context.instances.get(calculationEffectInstanceId(ownerId, effect.identity, null)) ?? [])
        .filter(instance => (trigger.kind === 'permanent' || instance.source) && (instanceActive(instance, position, 'before') === true
          || stackExpiryUncertain(instance, timeMs)));
      const hitSatisfied = Boolean(
        !teammate && trigger.kind === 'permanent' && nonDerivedPredicateFields.length > 0 && !common.explicit && !controls.hp && !controls.stacks && !hasValueFact
        && controls.requirements.length > 0
        && nonDerivedPredicateFields.every(field => hitFactValues.has(JSON.stringify([field.subject ?? { kind: 'actor', id: ownerId }, field.key])))
        && controls.requirements.every(req => {
          const subject = req.subject ?? { kind: 'actor', id: ownerId };
          return subject.kind === 'team' && derivedTeamFactKeys.has(req.key)
            ? context.teamFacts[req.key]?.value?.value === req.value.value
            : hitFactValues.get(JSON.stringify([subject, req.key])) === req.value.value;
        }),
      );
      const hpExplicit = !controls.hp || hasExplicitFact('hpRatio', ownerId);
      const predicateFactsExplicit = (!nonDerivedPredicateFields.length || hitSatisfied
        || nonDerivedPredicateFields.some(field => hasExplicitFact(field.key, ownerId, field.subject))) && hpExplicit;
      const valueFactsActive = !hasValueFact || valueFields.every(field => hasExplicitFact(field.key, ownerId, field.subject));
      const choiceCommon = { ...common, hitSatisfied };
      const nextLayer = timing && sources.length < timing.maxLayers ? { ...timing, maxLayers: timing.maxLayers - sources.length } : undefined;
      const castSelectors = trigger.kind === 'event' ? buffEventSelectors(trigger.selector).filter(branch => branch.kinds.includes('action') && !branch.observation) : [];
      const matchesCast = (candidateTalent: NonNullable<typeof skill>) => castSelectors.some(branch => (!branch.skillIds || branch.skillIds.includes(candidateTalent.id))
        && (!branch.categories || branch.categories.includes(candidateTalent.category)));
      if ((!sources.length || nextLayer) && castSelectors.length) {
        const castSkill = !teammate && skill && matchesCast(skill) ? skill : character.talents.find(matchesCast);
        if (castSkill) {
          const id = calculationEffectInstanceId(ownerId, effect.buff ?? effect.identity, null);
          const guaranteedTrigger = Boolean(
            !sources.length && !teammate && skill && castSkill.id === skill.id && !choiceCommon.explicit
            && !controls.toggleFact && !controls.requirements.length && !controls.hp && !controls.stacks
            && !hasPredicateFact && !hasValueFact && !effect.windowFact,
          );
          choices.push({
            ...choiceCommon,
            id,
            checked: guaranteedTrigger && !disabled.has(id) && buffConditionsMet(choiceCommon, current),
            disabled: disabled.has(id),
            triggerSkill: castSkill.id,
            guaranteedTrigger,
            timing: nextLayer,
            note: '施放' + castSkill.name + '后' + (effect.lifetime.kind === 'interval' ? '持续' + effect.lifetime.durationMs / 1000 + '秒' : '生效'),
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
          timing: nextLayer,
          note: '确认命中前已触发，持续' + effect.lifetime.durationMs / 1000 + '秒',
        });
      }
      for (const instance of sources) {
        const sourceEvent = instance.source;
        const captured = sourceEvent?.kind === 'action' ? sourceAttributes(effect.value) : [];
        const endMs = Math.min(buffEndMs(effect, sourceEvent, instance.until), instance.replacedBy?.timeMs ?? Infinity);
        const unknownExpiry = stackExpiryUncertain(instance, timeMs);
        const explicit = choiceCommon.explicit || unknownExpiry;
        const id = calculationEffectInstanceId(ownerId, effect.buff ?? effect.identity, sourceEvent?.id ?? null);
        choices.push({
          ...choiceCommon,
          id,
          explicit,
          unknownExpiry,
          guaranteedTrigger: false,
          disabled: disabled.has(id),
          checked: !disabled.has(id) && (explicit ? applications.get(id) === true : predicateFactsExplicit && valueFactsActive)
            && buffConditionsMet(choiceCommon, current),
          triggerTime: sourceEvent?.timeMs,
          ...(sourceEvent?.confirmedBuff && sourceEvent.timeMs === timeMs && timing
            ? { timing: { ...timing, maxLayers: 1, source: sourceEvent.id, remainingMs: endMs - timeMs } }
            : {}),
          ...(sourceEvent && captured.length ? { capturedStats: { recordId: sourceEvent.id, attributes: captured } } : {}),
          note: unknownExpiry ? '缺少本层的刷新记录' : sourceEvent && timing ? '剩余' + (endMs - timeMs) / 1000 + '秒' : undefined,
        });
      }
    }
  }
  return mergeBuffChoices(choices);
}
