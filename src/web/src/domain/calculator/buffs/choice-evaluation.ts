import { buffEndMs } from '@leyline/engine';
import { isDamageConditionalTarget, type CalculationFact, type DamageRequest, type Project } from '@leyline/schema';
import {
  bindingFactFields,
  calculatorIntervals,
  derivedTeamFactKeys,
  type CalculatorFactSetting,
} from '../hits';
import { collectMatchedGrants, resolveBuffQueryContext, shouldSkipSharedResistanceGrant } from './choice-context';
import type { BuffQueryContext, MatchedGrant } from './choice-context';
import { collectConsumedStats, evalHitPredicate } from './choice-aggregation';
import {
  buildActiveInstanceChoice,
  buildTriggerableChoice,
  resolveCastTriggerContext,
  selectActiveEffectSources,
  type CastTriggerContext,
} from './choice-instances';
import { calculatorEffectControls } from './controls';
import type { CalculatorBuffEvaluationEntry, RuntimeBuffContext } from './types';

export interface ChoiceEvaluationFlags {
  relevant: boolean;
  nonDamageWhenUnused: boolean;
  teammate: boolean;
  hasPredicateFact: boolean;
  hasValueFact: boolean;
  hitSatisfied: boolean;
}

interface EvaluationCommonFacts {
  derived: Record<string, Record<string, CalculationFact>> | undefined;
  derivedTeamFacts: RuntimeBuffContext['teamFacts'];
}

interface EvaluationCommonInput {
  grant: MatchedGrant;
  controls: ReturnType<typeof calculatorEffectControls>;
  fields: CalculatorBuffEvaluationEntry['fields'];
  facts: EvaluationCommonFacts;
  flags: ChoiceEvaluationFlags;
}

export interface EvaluatedInstanceItem {
  entry: CalculatorBuffEvaluationEntry;
  kind: 'triggerable-cast' | 'triggerable-confirm' | 'active-instance';
  endMs?: number;
}

export interface EvaluatedGrantChoices {
  grant: MatchedGrant;
  controls: ReturnType<typeof calculatorEffectControls>;
  castContext: CastTriggerContext;
  items: EvaluatedInstanceItem[];
}

export interface EvaluatedChoiceBatch {
  rank: BuffQueryContext['party']['rank'];
  timeMs: number;
  grants: EvaluatedGrantChoices[];
}

function buildEvaluationCommon(input: EvaluationCommonInput): Omit<CalculatorBuffEvaluationEntry, 'id' | 'checked' | 'disabled' | 'inherent' | 'guaranteedTrigger'> {
  const { grant, controls, fields, facts, flags } = input;
  const { ownerId, effect, target } = grant;
  return {
    ownerId,
    effect: effect.buff ?? effect.identity,
    relevant: flags.relevant,
    nonDamageWhenUnused: flags.nonDamageWhenUnused,
    target,
    derivedFacts: facts.derived?.[ownerId],
    derivedTeamFacts: facts.derivedTeamFacts,
    modifiers: [{ id: effect.identity.id, target }],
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

const subjectKeySig = (item: { key: string; subject?: object }) => JSON.stringify([item.subject ?? null, item.key]);
const reqSig = (req: CalculatorFactSetting) => JSON.stringify([req.subject ?? null, req.key, req.value]);

function appendUniqueBySubjectKey<T extends { key: string; subject?: object }>(target: T[], additions: readonly T[]) {
  const seen = new Set(target.map(subjectKeySig));
  for (const item of additions) {
    const sig = subjectKeySig(item);
    if (!seen.has(sig)) {
      seen.add(sig);
      target.push(item);
    }
  }
}

function mergeDuplicateEvaluationEntry(previous: CalculatorBuffEvaluationEntry, choice: CalculatorBuffEvaluationEntry) {
  previous.relevant ||= choice.relevant;
  if (choice.fieldMaxes) {
    previous.fieldMaxes = { ...(previous.fieldMaxes ?? {}) };
    for (const [key, max] of Object.entries(choice.fieldMaxes)) {
      previous.fieldMaxes[key] = previous.fieldMaxes[key] === undefined ? max : Math.max(previous.fieldMaxes[key], max);
    }
  }
  appendUniqueBySubjectKey(previous.fields, choice.fields);
  previous.modifiers.push(...choice.modifiers);
  appendUniqueBySubjectKey(previous.requirements, choice.requirements);
  if (choice.anyRequirements?.length) {
    const mergedAny = previous.anyRequirements ?? [];
    const seenAny = new Set(mergedAny.map(group => JSON.stringify(group)));
    for (const group of choice.anyRequirements) {
      const sig = JSON.stringify(group);
      if (!seenAny.has(sig)) {
        seenAny.add(sig);
        mergedAny.push(group);
      }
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
  previous.checked &&= choice.checked;
  if (choice.intervalFacts) {
    previous.intervalFacts = { ...(previous.intervalFacts ?? {}), ...choice.intervalFacts };
  }
  previous.inherent = Boolean(previous.inherent && choice.inherent);
  if (choice.capturedStats) {
    if (previous.capturedStats) {
      for (const attr of choice.capturedStats.attributes) {
        if (!previous.capturedStats.attributes.includes(attr)) previous.capturedStats.attributes.push(attr);
      }
    } else {
      previous.capturedStats = choice.capturedStats;
    }
  }
}

function reconcileMultiSpecRequirements(
  item: CalculatorBuffEvaluationEntry,
  specRequirements: readonly (readonly CalculatorFactSetting[])[],
  specChecked: readonly boolean[],
) {
  if (specRequirements.length < 2 || specChecked.length !== specRequirements.length) return;
  const specMaps = specRequirements.map(reqs => new Map(reqs.map(req => [reqSig(req), req])));
  const commonReqs = specRequirements[0].filter(req => specMaps.every(map => map.has(reqSig(req))));
  const commonSigs = new Set(commonReqs.map(reqSig));
  const triggerReady = !item.confirmTrigger && (!item.triggerSkill || Boolean(item.guaranteedTrigger));
  const hasBaseSpec = specRequirements.some(reqs => reqs.length === commonReqs.length);
  const hasExtraSpec = specRequirements.some(reqs => reqs.length > commonReqs.length);
  if (hasBaseSpec && hasExtraSpec) {
    const optionalMap = new Map<string, CalculatorFactSetting>();
    for (const reqs of specRequirements) {
      for (const req of reqs) {
        const sig = reqSig(req);
        if (!commonSigs.has(sig) && !optionalMap.has(sig)) optionalMap.set(sig, req);
      }
    }
    item.requirements = commonReqs;
    if (optionalMap.size) item.optionalRequirements = [...optionalMap.values()];
    const baseChecked = specRequirements.some((reqs, index) => reqs.length === commonReqs.length && specChecked[index]);
    item.checked = triggerReady && baseChecked;
    return;
  }
  const extras = specRequirements.map(reqs => reqs.filter(req => !commonSigs.has(reqSig(req))));
  if (!extras.every(list => list.length === 1 && list[0].value.kind === 'quantity' && list[0].value.unit === 'count' && Number(list[0].value.value) >= 1)) {
    return;
  }
  const firstFieldSig = subjectKeySig(extras[0][0]);
  if (!extras.every(list => subjectKeySig(list[0]) === firstFieldSig)) return;
  const byCount = new Map<number, CalculatorFactSetting>();
  for (const [req] of extras) {
    const count = Number(req.value.value);
    if (!byCount.has(count)) byCount.set(count, req);
  }
  if (byCount.size < 2) return;
  // Sort descending so enableCalculatorBuff defaults to the maximum tier when enabling the card.
  item.requirements = commonReqs;
  item.anyRequirements = [...(item.anyRequirements ?? []), [...byCount.entries()].sort((a, b) => b[0] - a[0]).map(([, req]) => [req])];
  item.checked = triggerReady && specChecked.some(Boolean);
}

/** Merge duplicate pure evaluation entries by instance ID without building display text or effect part metadata. */
export function mergeEvaluationChoices(choices: readonly CalculatorBuffEvaluationEntry[]): CalculatorBuffEvaluationEntry[] {
  const grouped = new Map<string, CalculatorBuffEvaluationEntry>();
  const checkedById = new Map<string, boolean[]>();
  const specsById = new Map<string, CalculatorFactSetting[][]>();
  for (const choice of choices) {
    const previous = grouped.get(choice.id);
    if (!previous) {
      grouped.set(choice.id, {
        ...choice,
        fields: [...choice.fields],
        modifiers: [...choice.modifiers],
        requirements: [...choice.requirements],
      });
      checkedById.set(choice.id, [choice.checked]);
      specsById.set(choice.id, [[...choice.requirements]]);
      continue;
    }
    checkedById.get(choice.id)!.push(choice.checked);
    specsById.get(choice.id)!.push([...choice.requirements]);
    mergeDuplicateEvaluationEntry(previous, choice);
  }
  const merged = [...grouped.values()];
  for (const item of merged) {
    const specChecked = checkedById.get(item.id);
    const specRequirements = specsById.get(item.id);
    if (specChecked && specRequirements) reconcileMultiSpecRequirements(item, specRequirements, specChecked);
  }
  return merged;
}

/** Evaluate all applicable buff grants and runtime instances with zero UI display metadata assembly. */
export function resolveEvaluatedGrantChoices(
  project: Project,
  sourceId: string,
  damage: DamageRequest,
  timeMs: number,
  recordId?: string,
  intervals = calculatorIntervals(project, sourceId, timeMs, recordId),
): EvaluatedChoiceBatch | null {
  const query = resolveBuffQueryContext(project, sourceId, damage, timeMs, recordId, intervals);
  if (!query) return null;
  const { target: qTarget, hit: qHit, facts: qFacts, party: qParty, timeline: qTimeline } = query;
  const matchedGrants = collectMatchedGrants(project, query, timeMs);
  const consumedStats = qTarget.hasQueryTarget
    ? collectConsumedStats(qHit.targets, matchedGrants, Boolean(qHit.hit?.damage.ordinary), qFacts.readTalentParameter)
    : qHit.targets;
  const position = { id: recordId ?? '', timeMs, order: qTimeline.order };
  const grants: EvaluatedGrantChoices[] = [];

  for (const grant of matchedGrants) {
    const { ownerId, build, entity, effect, scene, target, interval } = grant;
    const nonDamageWhenUnused = isDamageConditionalTarget(target, entity.calculation.bundle.attributes);
    const relevant = !qTarget.hasQueryTarget || consumedStats.has(target) || (target === 'base-flat' && Boolean(qHit.hit?.damage.ordinary))
      || (target === 'attribute.skillTalentLevelBonus' && qHit.skillRankActors.has(qTarget.recipientId));
    if (qTarget.hasQueryTarget && nonDamageWhenUnused && !relevant) continue;
    if (shouldSkipSharedResistanceGrant(grant, qHit.frame, matchedGrants)) continue;

    const controls = calculatorEffectControls(effect, entity.calculation.bundle, ownerId, qTarget.recipientId, sourceId, build.constellation);
    const declarations = scene ? interval?.definition.facts : entity.metadata.facts;
    const fields = controls.fields.filter(field => field.key !== scene?.id).map(field => ({
      ...field,
      label: declarations?.[field.key]?.label,
      inherited: qFacts.inherited.get(JSON.stringify(field.subject))?.[field.key]?.value ?? undefined,
    }));
    const nonDerivedPredicateFields = bindingFactFields(effect.predicate, ownerId, qTarget.recipientId, sourceId)
      .filter(field => !field.fromTrigger && !(field.subject?.kind === 'team' && derivedTeamFactKeys.has(field.key)));
    const valueFields = bindingFactFields(effect.value, ownerId, qTarget.recipientId, sourceId)
      .filter(field => !field.fromTrigger && field.key !== 'hpRatio' && field.subject?.kind !== 'event'
        && !(field.subject?.kind === 'team' && derivedTeamFactKeys.has(field.key)));
    const hasPredicateFact = nonDerivedPredicateFields.length > 0 || Boolean(controls.hp);
    const hasValueFact = valueFields.length > 0;
    const teammate = ownerId !== sourceId;

    const sources = selectActiveEffectSources(qParty.context, ownerId, effect, qTarget.recipientId, position, qTimeline.disabled, qTimeline.applications);
    const hitSatisfied = Boolean(
      !teammate && effect.trigger.kind === 'permanent' && nonDerivedPredicateFields.length > 0 && effect.application !== 'explicit' && !controls.hp && !controls.stacks && !hasValueFact
      && evalHitPredicate(effect.predicate, entity.calculation.bundle, ownerId, qTarget.recipientId, sourceId, build, qFacts.hitFactValues, qParty.context.teamFacts) === true,
    );
    const predicateFactsExplicit = (!nonDerivedPredicateFields.length || hitSatisfied
      || nonDerivedPredicateFields.some(field => qFacts.hasExplicitFact(field.key, ownerId, field.subject)))
      && (!controls.hp || qFacts.hasExplicitFact('hpRatio', ownerId, controls.hp.subject));
    const timing = effect.lifetime.kind === 'interval' ? { durationMs: effect.lifetime.durationMs, maxLayers: effect.stacking.maxStacks } : undefined;
    const nextLayer = timing && sources.length < timing.maxLayers ? { ...timing, maxLayers: timing.maxLayers - sources.length } : undefined;
    const castContext = resolveCastTriggerContext(effect, build.character, qHit.skill, teammate);

    const common = buildEvaluationCommon({
      grant,
      controls,
      fields,
      facts: { derived: qFacts.derived, derivedTeamFacts: qParty.context.teamFacts },
      flags: { relevant, nonDamageWhenUnused, teammate, hasPredicateFact, hasValueFact, hitSatisfied },
    });

    const items: EvaluatedInstanceItem[] = [];
    const triggerable = buildTriggerableChoice({
      common,
      grant: { ownerId, effect },
      sources,
      cast: { context: castContext, teammate, skill: qHit.skill, nextLayer },
      state: { flags: { hasPredicateFact, hasValueFact }, disabled: qTimeline.disabled, current: qParty.current },
    });
    if (triggerable) {
      items.push({
        entry: triggerable,
        kind: triggerable.confirmTrigger ? 'triggerable-confirm' : 'triggerable-cast',
      });
    }
    for (const instance of sources) {
      const entry = buildActiveInstanceChoice({
        instance,
        grant,
        common,
        target: { recipientId: qTarget.recipientId, timeMs, timing },
        runtime: {
          current: qParty.current,
          disabled: qTimeline.disabled,
          applications: qTimeline.applications,
          flags: { hasPredicateFact, hasValueFact, predicateFactsExplicit, valueFields },
          hasExplicitFact: qFacts.hasExplicitFact,
        },
      });
      const showRemaining = Boolean((instance.buffInterval || instance.source) && timing);
      items.push({
        entry,
        kind: 'active-instance',
        ...(showRemaining ? { endMs: instance.buffInterval ? instance.buffInterval.endMs : buffEndMs(effect, instance.source, instance.until) } : {}),
      });
    }
    grants.push({ grant, controls, castContext, items });
  }
  return { rank: qParty.rank, timeMs, grants };
}

/** Collect and merge pure evaluation buff entries for a hit or reaction query without UI presentation decoration. */
export function evaluateCalculatorBuffChoices(
  project: Project,
  sourceId: string,
  damage: DamageRequest,
  timeMs: number,
  recordId?: string,
  intervals = calculatorIntervals(project, sourceId, timeMs, recordId),
): CalculatorBuffEvaluationEntry[] {
  const batch = resolveEvaluatedGrantChoices(project, sourceId, damage, timeMs, recordId, intervals);
  if (!batch) return [];
  return mergeEvaluationChoices(batch.grants.flatMap(item => item.items.map(entry => entry.entry)));
}
