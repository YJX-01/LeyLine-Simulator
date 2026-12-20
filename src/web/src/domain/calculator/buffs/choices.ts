import { isDamageConditionalTarget, type CalculationFact, type DamageRequest, type Project } from '@leyline/schema';
import { bindingFactFields, calculatorIntervals, derivedTeamFactKeys } from '../hits';
import { collectMatchedGrants, resolveBuffQueryContext, shouldSkipSharedResistanceGrant } from './choice-context';
import { collectConsumedStats, evalHitPredicate, mergeBuffChoices } from './choice-helpers';
import type { MatchedGrant } from './choice-context';
import {
  buildActiveInstanceChoice,
  buildTriggerableChoice,
  resolveCastTriggerContext,
  selectActiveEffectSources,
} from './choice-instances';
import { buildGrantPresentation, type GrantPresentation } from './choice-presentation';
import { calculatorEffectControls } from './controls';
import type { CalculatorBuff, RuntimeBuffContext } from './types';

function buildChoiceCommon(
  grant: MatchedGrant,
  presentation: GrantPresentation,
  controls: ReturnType<typeof calculatorEffectControls>,
  fields: CalculatorBuff['fields'],
  context: RuntimeBuffContext,
  derived: Record<string, Record<string, CalculationFact>> | undefined,
  flags: {
    relevant: boolean;
    nonDamageWhenUnused: boolean;
    teammate: boolean;
    hasPredicateFact: boolean;
    hasValueFact: boolean;
    hitSatisfied: boolean;
  },
) {
  const { ownerId, effect, target, card } = grant;
  return {
    ownerId,
    effect: effect.buff ?? effect.identity,
    name: presentation.name,
    alias: card?.alias,
    code: card?.code,
    intro: card?.note,
    category: presentation.category,
    originTag: presentation.originTag,
    recipientScope: presentation.recipientScope,
    autoNote: presentation.autoNote,
    relevant: flags.relevant,
    nonDamageWhenUnused: flags.nonDamageWhenUnused,
    source: presentation.source,
    description: presentation.description,
    icon: presentation.icon,
    target,
    derivedFacts: derived?.[ownerId],
    derivedTeamFacts: context.teamFacts,
    modifiers: [{ id: effect.identity.id, target }],
    modifierSpecs: [{ id: effect.identity.id, target, requirements: [...controls.requirements], part: presentation.effectPart }],
    effectParts: [presentation.effectPart],
    ...(effect.priority !== undefined ? { priority: effect.priority } : {}),
    ...(effect.stacking ? { stacking: effect.stacking } : {}),
    explicit: effect.application === 'explicit',
    ...controls,
    fields,
    teammate: flags.teammate,
    hasPredicateFact: flags.hasPredicateFact,
    hasValueFact: flags.hasValueFact,
    hitSatisfied: flags.hitSatisfied,
  };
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
  const query = resolveBuffQueryContext(project, sourceId, damage, timeMs, recordId, intervals);
  if (!query) return [];
  const {
    rank, context, skill, hit, recipientId, current, frame, hasQueryTarget,
    hitFactValues, order, skillRankActors, readTalentParameter, hitTargets,
    disabled, applications, derived, inherited, hasExplicitFact,
  } = query;

  const matchedGrants = collectMatchedGrants(project, query, timeMs);
  const consumedStats = hasQueryTarget
    ? collectConsumedStats(hitTargets, matchedGrants, Boolean(hit?.damage.ordinary), readTalentParameter)
    : hitTargets;
  const position = { id: recordId ?? '', timeMs, order };
  const choices: CalculatorBuff[] = [];

  for (const grant of matchedGrants) {
    const { ownerId, build, entity, effect, scene, target, interval } = grant;
    const nonDamageWhenUnused = isDamageConditionalTarget(target, entity.calculation.bundle.attributes);
    const relevant = !hasQueryTarget || consumedStats.has(target) || (target === 'base-flat' && Boolean(hit?.damage.ordinary))
      || (target === 'attribute.skillTalentLevelBonus' && skillRankActors.has(recipientId));
    if (hasQueryTarget && nonDamageWhenUnused && !relevant) continue;
    if (shouldSkipSharedResistanceGrant(grant, frame, matchedGrants)) continue;

    const controls = calculatorEffectControls(effect, entity.calculation.bundle, ownerId, recipientId, sourceId, build.constellation);
    const declarations = scene ? interval?.definition.facts : entity.metadata.facts;
    const fields = controls.fields.filter(field => field.key !== scene?.id).map(field => ({
      ...field,
      label: declarations?.[field.key]?.label,
      inherited: inherited.get(JSON.stringify(field.subject))?.[field.key]?.value ?? undefined,
    }));
    const nonDerivedPredicateFields = bindingFactFields(effect.predicate, ownerId, recipientId, sourceId)
      .filter(field => !field.fromTrigger && !(field.subject?.kind === 'team' && derivedTeamFactKeys.has(field.key)));
    const valueFields = bindingFactFields(effect.value, ownerId, recipientId, sourceId)
      .filter(field => !field.fromTrigger && field.key !== 'hpRatio' && field.subject?.kind !== 'event'
        && !(field.subject?.kind === 'team' && derivedTeamFactKeys.has(field.key)));
    const hasPredicateFact = nonDerivedPredicateFields.length > 0 || Boolean(controls.hp);
    const hasValueFact = valueFields.length > 0;
    const teammate = ownerId !== sourceId;

    const sources = selectActiveEffectSources(context, ownerId, effect, recipientId, position, disabled, applications);
    const hitSatisfied = Boolean(
      !teammate && effect.trigger.kind === 'permanent' && nonDerivedPredicateFields.length > 0 && effect.application !== 'explicit' && !controls.hp && !controls.stacks && !hasValueFact
      && evalHitPredicate(effect.predicate, entity.calculation.bundle, ownerId, recipientId, sourceId, build, hitFactValues, context.teamFacts) === true,
    );
    const predicateFactsExplicit = (!nonDerivedPredicateFields.length || hitSatisfied
      || nonDerivedPredicateFields.some(field => hasExplicitFact(field.key, ownerId, field.subject)))
      && (!controls.hp || hasExplicitFact('hpRatio', ownerId, controls.hp.subject));
    const timing = effect.lifetime.kind === 'interval' ? { durationMs: effect.lifetime.durationMs, maxLayers: effect.stacking.maxStacks } : undefined;
    const nextLayer = timing && sources.length < timing.maxLayers ? { ...timing, maxLayers: timing.maxLayers - sources.length } : undefined;
    const castContext = resolveCastTriggerContext(effect, build.character, skill, teammate);
    const presentation = buildGrantPresentation(grant, rank, {
      matchedCastSkills: castContext.matchedCastSkills,
      castCategoryLabels: castContext.castCategoryLabels,
      hp: controls.hp,
      hasStacks: Boolean(controls.stacks),
    });
    const choiceCommon = buildChoiceCommon(grant, presentation, controls, fields, context, derived, {
      relevant, nonDamageWhenUnused, teammate, hasPredicateFact, hasValueFact, hitSatisfied,
    });

    const triggerable = buildTriggerableChoice({
      choiceCommon, ownerId, effect, sources, nextLayer, castContext, teammate, skill,
      hasPredicateFact, hasValueFact, disabled, current,
    });
    if (triggerable) choices.push(triggerable);
    for (const instance of sources) {
      choices.push(buildActiveInstanceChoice({
        instance, grant, choiceCommon, recipientId, timeMs, timing, current,
        disabled, applications, predicateFactsExplicit, hasPredicateFact, hasValueFact,
        valueFields, hasExplicitFact,
      }));
    }
  }
  return mergeBuffChoices(choices);
}
