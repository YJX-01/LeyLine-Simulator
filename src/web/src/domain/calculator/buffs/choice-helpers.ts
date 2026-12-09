import {
  definitionKey,
  findBuildHit,
  isTransformative,
  partyInfusionFact,
  type Build,
  type CalculationBinding,
  type CalculationBundle,
  type CalculationFact,
  type CombatFrame,
  type DamageRequest,
  type EffectDefinition,
  type ProjectReaction,
} from '@leyline/schema';
import {
  bindingSubject,
  calculatorFactValue,
  calculatorHitRadiance,
  calculatorPersonalInfusion,
  derivedTeamFactKeys,
  hitPremiseFacts,
  selectedHitBranchPredicate,
  type CalculatorFactSetting,
} from '../hits';
import { formatMergedEffectParts } from './describe';
import type { CalculatorBuff, RuntimeBuffContext } from './types';

export type TalentParameterBinding = Extract<CalculationBinding, { kind: 'talent-parameter' }>;

export function collectHitFactValues(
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

export function collectHitTargets(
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
export function collectConsumedStats(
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

export function evalHitPredicate(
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

export function collectInheritedFacts(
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

export function mergeBuffChoices(choices: CalculatorBuff[]): CalculatorBuff[] {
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
