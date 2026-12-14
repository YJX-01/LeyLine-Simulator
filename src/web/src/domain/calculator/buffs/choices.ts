import {
  buffEndMs,
  buildRecipientIdentity,
  calculationEffectInstanceId,
  effectRecipientMatches,
  formulaTemplateOf,
  grantedBuildEffects,
  grantedGleamEffects,
  grantedPolarFieldEffects,
  grantedResonances,
  hitMatches,
  instanceActive,
  isGrantVisibleInView,
  projectBuffContext,
  resolveConfirmedBuffPredicateDefaults,
} from '@leyline/engine';
import {
  buffEventSelectors,
  createTalentRankReader,
  definitionKey,
  findBuildHit,
  isDamageConditionalTarget,
  isTransformative,
  subjectFacts,
  type Build,
  type CombatFrame,
  type DamageRequest,
  type Project,
} from '@leyline/schema';
import {
  bindingFactFields,
  calculatorHitElement,
  calculatorIntervals,
  calculatorOnFieldActor,
  derivedTeamFactKeys,
  setCalculatorFact,
  withCurrentConditions,
} from '../hits';
import {
  collectConsumedStats,
  collectHitFactValues,
  collectHitTargets,
  collectInheritedFacts,
  evalHitPredicate,
  mergeBuffChoices,
  type TalentParameterBinding,
} from './choice-helpers';
import { buffConditionsMet, calculatorEffectControls, resolveBuffRecipientScope } from './controls';
import { describeBuffEffectPart, sourceAttributes } from './describe';
import { describeBuffAutoNote } from './note';
import type { CalculatorBuff } from './types';

function resonanceElement(effectId: string): string | undefined {
  return /^resonance\.(pyro|hydro|cryo|dendro|geo|anemo|electro)\b/.exec(effectId)?.[1];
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
  const polarField = grantedPolarFieldEffects(members);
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
      ...(polarField?.ownerId === ownerId ? polarField.grants : []),
      ...(gleamGrants.get(ownerId) ?? []),
      ...(context.sceneGrants.get(ownerId) ?? []),
    ]) {
      const { effect, resonance, gleam, field, scene } = grant;
      const interval = scene && project.sceneEffects?.find(s => s.definition.id === scene.id && s.startMs <= timeMs && timeMs < s.endMs);
      if (scene && !interval) continue;
      if (hitMatches(effect.appliesTo, frame) === false) continue;
      if (effectRecipientMatches(effect.recipient, ownerId, recipientId, buildRecipientIdentity(builds.get(recipientId))) === false) continue;
      const target = effect.target.kind === 'attribute' ? effect.target.attribute.id : effect.target.port;
      if (family && target.startsWith('attribute.reaction.stellar-') && !target.startsWith('attribute.reaction.' + family + '.')) continue;
      const card = scene || resonance || gleam || field ? undefined : grant.entity.metadata.calculator?.buffs?.[effect.buff?.id ?? effect.identity.id];
      if (!isGrantVisibleInView(grant, 'damage-hit')) continue;
      matchedGrants.push({ ...grant, ownerId, build, target, card, ...(interval ? { interval } : {}) });
    }
  }

  const consumedStats = hasQueryTarget
    ? collectConsumedStats(hitTargets, matchedGrants, Boolean(hit?.damage.ordinary), readTalentParameter)
    : hitTargets;

  for (const grant of matchedGrants) {
    const { ownerId, build, entity, effect, passive, constellation, talent, set, resonance, gleam, field, scene, target, card, interval } = grant;
    const { character } = build;
    const portrait = character.derivedFrom?.id ?? character.id;
    const nonDamageWhenUnused = isDamageConditionalTarget(target, entity.calculation.bundle.attributes);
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

    const isSuperconductField = field && effect.identity.id === 'reaction.superconduct.physical-resistance';
    const source = scene ? '场景效果' : field ? (isSuperconductField ? '超导' : '星超导') : resonance ? '元素共鸣' : character.identity.name;
    const name = scene?.name ?? field ?? resonance ?? gleam ?? passive?.name ?? constellation?.name ?? talent?.name
      ?? (entity.kind === 'character-definition' ? source : entity.name + (set ? ' ' + set.pieces + '件套' : ''));
    const category: CalculatorBuff['category'] = scene || field ? 'scene'
      : resonance ? 'resonance'
      : gleam ? 'gleam'
      : entity.kind === 'weapon-definition' ? 'weapon'
      : entity.kind === 'artifact-set-definition' ? 'artifact'
      : 'character';
    const originTag = scene ? '场景'
      : field ? (isSuperconductField ? '反应' : '领域')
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
      : field ? { kind: 'elements', id: 'cryo' }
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
    const controls = calculatorEffectControls(effect, entity.calculation.bundle, ownerId, recipientId, sourceId, build.constellation);
    const declarations = scene ? interval?.definition.facts : entity.metadata.facts;
    const fields = controls.fields.filter(field => field.key !== scene?.id).map(field => ({
      ...field,
      label: declarations?.[field.key]?.label,
      inherited: inherited.get(JSON.stringify(field.subject))?.[field.key]?.value ?? undefined,
    }));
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
    const rawSources = (context.instances.get(calculationEffectInstanceId(ownerId, effect.identity, null)) ?? [])
      .filter(instance => {
        if (!(trigger.kind === 'permanent' || instance.source || instance.buffInterval)) return false;
        if (instance.buffInterval?.recipientId && instance.buffInterval.recipientId !== recipientId) return false;
        return instanceActive(instance, position, 'before') === true;
      });
    const hasActiveEnabledInterval = rawSources.some(instance => {
      if (!instance.buffInterval || instance.buffInterval.disabled) return false;
      const instId = calculationEffectInstanceId(ownerId, effect.buff ?? effect.identity, instance.buffInterval.id);
      if (disabled.has(instId) || applications.get(instId) === false) return false;
      return true;
    });
    const sources = hasActiveEnabledInterval
      ? rawSources.filter(instance => Boolean(instance.source || instance.buffInterval))
      : rawSources;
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
        : buffEndMs(effect, sourceEvent, instance.until);
      const explicit = choiceCommon.explicit;
      const id = calculationEffectInstanceId(ownerId, effect.buff ?? effect.identity, sourceKey);
      const isDisabled = disabled.has(id) || Boolean(buffInterval?.disabled);
      const intervalFacts = buffInterval?.facts;
      const confirmedDefaults = buffInterval
        ? resolveConfirmedBuffPredicateDefaults(
            entity.calculation.bundle.effects,
            definitionKey(effect.buff ?? effect.identity),
            ref => formulaTemplateOf(entity.calculation.bundle, ref),
            definitionKey,
          )
        : undefined;
      const instanceCurrent = buffInterval
        ? (() => {
            const cloned: DamageRequest = {
              ...current,
              facts: current.facts ? current.facts.map(row => ({ subject: row.subject, values: { ...row.values } })) : [],
            };
            const hasExplicit = (subj: NonNullable<CalculatorBuff['fields'][number]['subject']>, key: string) => {
              const existing = subjectFacts(cloned.facts, subj)?.[key];
              return existing !== undefined && existing.provenance !== 'preset' && existing.value != null;
            };
            for (const field of choiceCommon.fields) {
              if (field.inherited === undefined) continue;
              const subj = field.subject ?? { kind: 'actor' as const, id: ownerId };
              if (!hasExplicit(subj, field.key)) {
                setCalculatorFact(cloned, { key: field.key, subject: subj, value: field.inherited }, ownerId, 'preset');
              }
            }
            if (confirmedDefaults) {
              for (const [key, val] of confirmedDefaults) {
                if (key.startsWith('source:')) continue;
                if (key === 'recipient:onField') {
                  if (buffInterval.recipientId === recipientId) {
                    const subj = { kind: 'actor' as const, id: recipientId };
                    if (!hasExplicit(subj, 'onField')) {
                      setCalculatorFact(cloned, { key: 'onField', subject: subj, value: val }, ownerId, 'preset');
                    }
                  }
                  continue;
                }
                const matchedFields = choiceCommon.fields.filter(f => f.key === key);
                if (matchedFields.length) {
                  for (const field of matchedFields) {
                    const subj = field.subject ?? { kind: 'actor' as const, id: ownerId };
                    if (!hasExplicit(subj, key)) {
                      setCalculatorFact(cloned, { key, subject: subj, value: val }, ownerId, 'preset');
                    }
                  }
                } else {
                  const subj = { kind: 'actor' as const, id: ownerId };
                  if (!hasExplicit(subj, key)) {
                    setCalculatorFact(cloned, { key, subject: subj, value: val }, ownerId, 'preset');
                  }
                }
              }
            }
            if (intervalFacts) {
              for (const [key, val] of Object.entries(intervalFacts)) {
                const matchedFields = choiceCommon.fields.filter(f => f.key === key);
                if (matchedFields.length) {
                  for (const field of matchedFields) {
                    setCalculatorFact(cloned, { key, subject: field.subject, value: val }, ownerId, 'explicit');
                  }
                } else {
                  setCalculatorFact(cloned, { key, value: val }, ownerId, 'explicit');
                }
              }
            }
            return cloned;
          })()
        : current;
      const instanceFields = intervalFacts && Object.keys(intervalFacts).length
        ? choiceCommon.fields.map(field => Object.hasOwn(intervalFacts, field.key)
            ? { ...field, inherited: intervalFacts[field.key] }
            : field)
        : choiceCommon.fields;
      const instanceValueFactsActive = !hasValueFact || valueFields.every(field =>
        (intervalFacts && Object.hasOwn(intervalFacts, field.key))
        || hasExplicitFact(field.key, ownerId, field.subject),
      );
      const checked = !isDisabled && (explicit ? applications.get(id) === true : (Boolean(buffInterval) || predicateFactsExplicit) && instanceValueFactsActive)
        && buffConditionsMet(choiceCommon, instanceCurrent);
      const inherent = Boolean(
        !sourceEvent
        && !buffInterval
        && trigger.kind === 'permanent'
        && !explicit
        && !hasPredicateFact
        && !hasValueFact
        && !controls.toggleFact
        && !controls.stacks
        && !controls.hp
        && !effect.windowFact
        && buffConditionsMet(choiceCommon, instanceCurrent),
      );
      const effectiveIntervalFacts = buffInterval
        ? (() => {
            const merged: Record<string, NonNullable<typeof intervalFacts>[string]> = {};
            if (confirmedDefaults) {
              for (const [key, val] of confirmedDefaults) {
                if (key.startsWith('source:') || key === 'recipient:onField') continue;
                merged[key] = val;
              }
            }
            if (intervalFacts) Object.assign(merged, intervalFacts);
            return Object.keys(merged).length ? merged : undefined;
          })()
        : undefined;
      choices.push({
        ...choiceCommon,
        fields: instanceFields,
        ...(effectiveIntervalFacts ? { intervalFacts: effectiveIntervalFacts } : {}),
        id,
        explicit,
        unknownExpiry: false,
        guaranteedTrigger: false,
        inherent,
        disabled: isDisabled,
        checked,
        triggerTime: buffInterval?.startMs ?? sourceEvent?.timeMs,
        ...(buffInterval && buffInterval.startMs === timeMs && timing
          ? { timing: { ...timing, maxLayers: 1, source: buffInterval.id, remainingMs: Math.max(1, endMs - timeMs) } }
          : {}),
        ...(sourceEvent && captured.length ? { capturedStats: { recordId: sourceEvent.id, attributes: captured } } : {}),
        note: (buffInterval || sourceEvent) && timing ? '剩余' + (endMs - timeMs) / 1000 + '秒' : undefined,
      });
    }
  }
  return mergeBuffChoices(choices);
}
