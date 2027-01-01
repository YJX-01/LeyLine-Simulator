import {
  calculatorIntervals,
  classifyEffectRecipientScope,
  compareNumericRelation,
  formulaTemplateOf,
  mergeEvaluationChoices,
  resolveEvaluatedGrantChoices,
  selectionFacts,
  staticRankSatisfied,
  type BuffEntity,
  type BuffRecipientScope,
  type CalculatorFactSetting,
} from '@leyline/engine';
import {
  createTalentRankReader,
  definitionKey,
  talentParameterAt,
  type Build,
  type CalculationBinding,
  type DamageRequest,
  type EffectDefinition,
  type Project,
} from '@leyline/schema';
import {
  attackCategoryLabels,
  compactAttackCategoryLabels,
  ratioStat,
  realElementLabel,
} from '../../../shared/lib/workbench-labels';
import { resolveGrantDisplayNote, resolveGrantMeta, type GrantWithBuild } from './grant-meta';
import { buffFactNames, buffStatLabel, buffTargetLabel, isRatioBuffFact } from './labels';
import type { BuffAutoScale, BuffEffectPart, CalculatorBuff } from './labels';
import { formatBuffTargetAmount, formatEffectValue, isMultiplierTarget } from './readouts';

type FormulaTemplate = BuffEntity['calculation']['bundle']['formulas'][number]['template'];
type FormulaBinding = Extract<CalculationBinding, { kind: 'formula' }>;
export type RankReader = ReturnType<typeof createTalentRankReader>;
type TeamActor = Project['candidate']['actors'][number];
export type TeamContext = { ownerId: string; members: readonly TeamActor[] };

function evalTeamCount(
  binding: Extract<CalculationBinding, { kind: 'team-count' }>,
  ownerId: string,
  members: readonly TeamActor[],
): number | undefined {
  if (!members.length) return undefined;
  const resolved = members.map(actor => ({
    id: actor.id,
    element: actor.build?.character.identity.element ?? actor.element,
  }));
  if (resolved.some(actor => !actor.element)) return undefined;
  const ownerEl = resolved.find(actor => actor.id === ownerId)?.element;
  if (binding.elements === 'owner' && !ownerEl) return undefined;
  const allowed = binding.elements === 'owner' ? [ownerEl!] : binding.elements;
  const matched = resolved
    .filter(actor => !binding.excludeOwner || actor.id !== ownerId)
    .filter(actor => (binding.match === 'include') === allowed.includes(actor.element!));
  const raw = binding.distinctElements ? new Set(matched.map(actor => actor.element)).size : matched.length;
  return binding.cap !== undefined ? Math.min(raw, binding.cap) : raw;
}

function evalTeamCountPredicate(
  binding: CalculationBinding | undefined,
  bundle: BuffEntity['calculation']['bundle'],
  ownerId: string,
  members: readonly TeamActor[],
): boolean | undefined {
  if (!binding || binding.kind !== 'formula') return undefined;
  const tpl = bundle.formulas.find(entry => definitionKey(entry.identity) === definitionKey(binding.formula))?.template;
  if (!tpl) return undefined;
  if (tpl.id === 'condition-group') {
    const values = Object.values(binding.inputs).map(term => evalTeamCountPredicate(term, bundle, ownerId, members));
    const reduced = tpl.operator === 'all'
      ? (values.includes(false) ? false : values.every(v => v === true) ? true : undefined)
      : (values.includes(true) ? true : values.every(v => v === false) ? false : undefined);
    return reduced === undefined ? undefined : tpl.negate ? !reduced : reduced;
  }
  if ((tpl.id === 'quantity-condition' || tpl.id === 'threshold-condition') && tpl.threshold !== undefined) {
    const input = binding.inputs[tpl.input];
    if (input?.kind !== 'team-count') return undefined;
    const count = evalTeamCount(input, ownerId, members);
    return count === undefined ? undefined : compareNumericRelation(count, tpl.relation, tpl.threshold);
  }
  return undefined;
}

function isZeroTeamCountContribution(
  effect: EffectDefinition,
  entity: BuffEntity,
  teamContext: TeamContext,
): boolean {
  const value = effect.value;
  if (teamContext.members.length < 2 || value.kind !== 'formula') return false;
  const tpl = entity.calculation.bundle.formulas.find(
    entry => definitionKey(entry.identity) === definitionKey(value.formula),
  )?.template;
  if (tpl?.id !== 'linear-bonus' || tpl.inputUnit !== 'count' || tpl.offset !== 0) return false;
  const input = value.inputs[tpl.input];
  if (input?.kind !== 'team-count') return false;
  return evalTeamCount(input, teamContext.ownerId, teamContext.members) === 0;
}

/** Keep only the highest-priority unlocked grant for each exclusive `highest-priority` single-stack group. */
export function filterExclusivePriorityGrants<T extends { effect: EffectDefinition }>(grants: readonly T[]): T[] {
  const maxPriorityByGroup = new Map<string, number>();
  for (const grant of grants) {
    const stacking = grant.effect.stacking;
    if (stacking?.retain !== 'highest-priority' || stacking.maxStacks !== 1) continue;
    const key = `${stacking.group}|${stacking.scope}`;
    const priority = grant.effect.priority ?? 0;
    const prev = maxPriorityByGroup.get(key);
    if (prev === undefined || priority > prev) maxPriorityByGroup.set(key, priority);
  }
  return grants.filter(grant => {
    const stacking = grant.effect.stacking;
    if (stacking?.retain !== 'highest-priority' || stacking.maxStacks !== 1) return true;
    const key = `${stacking.group}|${stacking.scope}`;
    return (grant.effect.priority ?? 0) === maxPriorityByGroup.get(key);
  });
}

/** Drop team-count branches that evaluate to false or contribute zero under the current party composition. */
export function filterGrantsByTeamContext<T extends { effect: EffectDefinition; entity: BuffEntity }>(
  grants: readonly T[],
  teamContext: TeamContext | undefined,
): T[] {
  if (!teamContext || teamContext.members.length < 2) return [...grants];
  const filtered = grants.filter(grant =>
    evalTeamCountPredicate(grant.effect.predicate, grant.entity.calculation.bundle, teamContext.ownerId, teamContext.members) !== false
    && !isZeroTeamCountContribution(grant.effect, grant.entity, teamContext),
  );
  return filtered.length ? filtered : [...grants];
}

/** Extract conjunctive fact sets inside `not(and(...))` predicates, which `selectionFacts` leaves open. */
export function extractNegatedRequirements(
  binding: CalculationBinding | undefined,
  bundle: BuffEntity['calculation']['bundle'],
  recipient?: string,
): CalculatorFactSetting[][] {
  if (binding?.kind !== 'formula') return [];
  const tpl = formulaTemplateOf(bundle, binding.formula);
  if (!tpl || tpl.id !== 'condition-group') return [];
  if (!tpl.negate && tpl.operator === 'all') {
    return Object.values(binding.inputs).flatMap(term => extractNegatedRequirements(term, bundle, recipient));
  }
  if (tpl.negate && tpl.terms === 1) {
    const inner = Object.values(binding.inputs)[0];
    const innerTpl = inner?.kind === 'formula' ? formulaTemplateOf(bundle, inner.formula) : undefined;
    if (inner && innerTpl?.id === 'condition-group' && !innerTpl.negate && innerTpl.operator === 'all') {
      const reqs = selectionFacts(inner, bundle, true, recipient);
      return reqs.length >= 2 ? [reqs] : [];
    }
  }
  return [];
}

const ALL_RESISTANCE_ELEMENTS = ['anemo', 'geo', 'electro', 'hydro', 'pyro', 'cryo', 'dendro', 'physical'] as const;
const hasAllResistances = (els: readonly string[]) => ALL_RESISTANCE_ELEMENTS.every(el => els.includes(el));
const PANEL_AUTO_SCALE_KEYS = new Set<BuffAutoScale['statKey']>([
  'attack', 'whiteAttack', 'hp', 'whiteHp', 'defense', 'whiteDefense', 'elementalMastery', 'energyRecharge',
]);
const FLAT_PRODUCT_TARGETS = new Set([
  'attack', 'flatAttack', 'whiteAttack', 'hp', 'flatHp', 'whiteHp', 'defense', 'flatDefense', 'whiteDefense', 'elementalMastery', 'base-flat', 'baseDamageBonus',
]);
const MS_COOLDOWN_TARGETS = new Set([
  'elementalSkillCooldownReductionMs',
  'elementalBurstCooldownReductionMs',
  'currentCastSkillCooldownReductionMs',
  'northernSpearArrayBaseCooldownOverrideMs',
  'passionOverloadCooldownAfterPassivesMs',
]);
const SPECIAL_AMOUNT_FORMATS: Record<string, (value: number, label: string) => string> = {
  aimChargeInstant: () => '本次免蓄力',
  confirmedSkillChargesRestored: (v, label) => `${label} ${fmtNum(v)} 次`,
  aimChargeTimeReductionPerEnergy: (v, label) => `${label} ${fmtNum(v / 1000)} 秒（至多计入20点）`,
  aimChargeTimeReductionMs: (v, label) => `${label} ${fmtNum(v / 1000)} 秒`,
};

const fmtNum = (value: number, maximumFractionDigits = 3) =>
  value.toLocaleString('zh-CN', { useGrouping: false, maximumFractionDigits });
const fmtPct = (value: number, digits = 3) => `${fmtNum(Math.abs(value) * 100, digits)}%`;
const fmtCapValue = (cap: number, pct: boolean, isMultiplier: boolean) =>
  isMultiplier ? `×${fmtNum(cap)}` : pct ? fmtPct(cap) : fmtNum(cap);
const stripAttr = (raw: string) => raw.replace(/^attribute\./, '');
const panelStatKey = (raw: string): BuffAutoScale['statKey'] | undefined => {
  const clean = stripAttr(raw);
  return PANEL_AUTO_SCALE_KEYS.has(clean as BuffAutoScale['statKey']) ? (clean as BuffAutoScale['statKey']) : undefined;
};
const isFlatProductTarget = (target: string) => {
  const clean = stripAttr(target);
  return FLAT_PRODUCT_TARGETS.has(clean) || clean.endsWith('.baseDamageBonus') || clean.endsWith('.flatBaseBonus');
};
const formatAmount = (target: string, amount: number, unit: string) =>
  ` ${formatEffectValue(target, amount, unit, { signed: true, signedZero: true, compactMultiplier: true, maxDigits: 3, pctDigits: 3 })}`;

function magnitude(
  binding: CalculationBinding | undefined,
  build: Build,
  entity: BuffEntity,
  rank: RankReader,
): { value: number; unit: string } | undefined {
  if (!binding) return undefined;
  if (binding.kind === 'constant' && binding.value.kind === 'quantity') return binding.value;
  if (binding.kind === 'refinement-parameter') return { value: binding.values[build.refinement - 1], unit: binding.type.unit };
  if (binding.kind === 'talent-parameter' && binding.actor.role === 'owner' && binding.type.kind === 'quantity') {
    const talent = build.character.talents.find(entry => entry.id === binding.skillId);
    const value = talent && talentParameterAt(talent, binding.parameterId, rank(build, talent.category));
    if (value !== undefined) return { value, unit: binding.type.unit };
  }
  if (binding.kind === 'formula') {
    const formula = entity.calculation.bundle.formulas.find(entry => definitionKey(entry.identity) === definitionKey(binding.formula));
    if (formula?.template.id === 'constant-bonus' && formula.template.value.kind === 'quantity') return formula.template.value;
    if (formula?.template.id === 'stat-product') {
      const basis = magnitude(binding.inputs.basis, build, entity, rank);
      const rate = magnitude(binding.inputs.rate, build, entity, rank);
      if (basis && rate && rate.unit === 'scalar') return { value: basis.value * rate.value, unit: basis.unit };
    }
  }
  return undefined;
}

function bindingInputs(binding: CalculationBinding, entity: BuffEntity): string[] {
  if (binding.kind === 'attribute' || binding.kind === 'team-attribute') return [buffTargetLabel(binding.key.id)];
  if (binding.kind === 'fact') {
    const label = entity.metadata.facts?.[binding.key]?.label ?? buffFactNames[binding.key] ?? binding.key;
    return [label.replace(/（[^）]*）/g, '').trim()];
  }
  if (binding.kind === 'team-count') {
    if (binding.elements === 'owner') {
      return [`${binding.match === 'include' ? '同元素' : '异元素'}${binding.excludeOwner ? '队友' : '队员'}人数`];
    }
    if (binding.match === 'include' && binding.elements.length >= 7) {
      return [binding.distinctElements ? '不同元素种数' : binding.excludeOwner ? '其他队员人数' : '队员人数'];
    }
    const prefix = `${binding.match === 'exclude' ? '非' : ''}${binding.elements.map(realElementLabel).join('、')}`;
    const role = binding.distinctElements ? '元素种数' : binding.excludeOwner ? '元素队友人数' : '元素队员人数';
    return [`${prefix}${role}`];
  }
  if (binding.kind === 'team-region') return [`${binding.match === 'exclude' ? '非' : ''}${binding.region}队员人数`];
  return binding.kind === 'formula' ? Object.values(binding.inputs).flatMap(input => bindingInputs(input, entity)) : [];
}

function resolveBasisMeta(
  binding: CalculationBinding | undefined,
  fallbackUnit: string,
  entity: BuffEntity,
  maxInput?: number,
) {
  const unitName = binding?.kind === 'attribute' ? stripAttr(binding.key.id) : binding?.kind === 'fact' ? binding.key : fallbackUnit;
  const statKey = panelStatKey(unitName);
  const factUnit = !statKey && binding?.kind === 'fact' && binding.type.kind === 'quantity' ? binding.type.unit : unitName;
  const customLabel = !statKey && binding?.kind === 'fact' ? bindingInputs(binding, entity)[0] : undefined;
  const isInputPct = binding?.kind === 'fact'
    ? isRatioBuffFact(binding.key, binding.type, entity.metadata.facts?.[binding.key]?.label ?? customLabel, maxInput)
    : binding?.kind === 'attribute'
      ? ratioStat(unitName as Parameters<typeof ratioStat>[0])
      : factUnit === 'scalar' || factUnit === 'energyRecharge';
  return { unitName, statKey, factUnit, customLabel, isInputPct };
}

function formatScaledUnit(
  unit: string,
  per: number,
  rate: number,
  outputUnit: string,
  threshold: number | undefined,
  cap: number | undefined,
  isMultiplier: boolean,
  customLabel?: string,
  isInputPctOverride?: boolean,
): string {
  const unitLabel = customLabel ?? buffTargetLabel(unit);
  const isInputPct = isInputPctOverride ?? (unit === 'scalar' || unit === 'energyRecharge');
  let displayPer = per;
  if (per === 1) {
    if (unit === 'hp') displayPer = 1000;
    else if (unit === 'attack' || unit === 'defense') displayPer = 100;
    else if (unit === 'elementalMastery' && Math.abs(rate) < 0.005) displayPer = 100;
    else if (isInputPct) displayPer = 0.01;
  }
  const scaledRate = rate * (displayPer / per);
  const isPct = outputUnit === 'scalar' && !isMultiplier;
  const thresholdText = threshold && threshold > 0
    ? `超过 ${isInputPct ? fmtNum(threshold * 100) + '%' : fmtNum(threshold)} 的`
    : '';
  const perText = isInputPct
    ? `每 ${fmtNum(displayPer * 100)}% ${thresholdText}${unitLabel}`
    : displayPer === 1
      ? `每点${thresholdText}${unitLabel}`
      : `每 ${fmtNum(displayPer)} 点${thresholdText}${unitLabel}`;
  const rateText = `${scaledRate >= 0 ? '+' : '-'}${isPct ? fmtPct(scaledRate) : fmtNum(Math.abs(scaledRate), 3)}`;
  const capText = cap !== undefined ? `，上限 ${fmtCapValue(cap, isPct, isMultiplier)}` : '';
  return `${perText} ${rateText}${capText}`;
}

function buildScaledEffectPart(opts: {
  rawTarget: string;
  target: string;
  label: string;
  scope: BuffRecipientScope;
  basisBinding: CalculationBinding | undefined;
  fallbackUnit: string;
  kind: 'linear' | 'capped';
  offset?: number;
  threshold?: number;
  maxInput?: number;
  per: number;
  rate: number;
  cap?: number;
  outputUnit: string;
  isMultiplier: boolean;
  entity: BuffEntity;
}): BuffEffectPart {
  const { rawTarget, target, label, scope, basisBinding, fallbackUnit, kind, offset, threshold, maxInput, per, rate, cap, outputUnit, isMultiplier, entity } = opts;
  const { statKey, factUnit, customLabel, isInputPct } = resolveBasisMeta(basisBinding, fallbackUnit, entity, maxInput);
  if (!statKey && factUnit === 'scalar' && !customLabel) {
    const inputs = basisBinding ? [...new Set(bindingInputs(basisBinding, entity))] : [];
    return { target: rawTarget, scope, kind: 'other', text: inputs.length ? `${label}（按${inputs.join('、')}计算）` : label };
  }
  const summary = formatScaledUnit(factUnit, per, rate, outputUnit, threshold, cap, isMultiplier, customLabel, isInputPct);
  if (!statKey) {
    const text = isMultiplier && offset === 1 && cap !== undefined
      ? `${label} ×1~${fmtNum(cap)}（${summary}）`
      : `${label} ${summary}`;
    return { target: rawTarget, scope, kind: 'other', text };
  }
  const statLabel = buffTargetLabel(statKey);
  const text = isMultiplier && offset === 1 && cap !== undefined
    ? `${label} ×1~${fmtNum(cap)}（按${statLabel}自动计算）`
    : kind === 'linear' && threshold === 0 && cap === undefined && !isMultiplier
      ? `${label}${rate >= 0 ? ' +' : ' -'}${statLabel} × ${fmtPct(rate, 4)}`
      : cap !== undefined
        ? `${label} 最高 ${formatAmount(target, cap, outputUnit).trim()}（按${statLabel}自动计算）`
        : `${label} 按${statLabel}自动计算`;
  return {
    target: rawTarget,
    scope,
    kind: 'other',
    text,
    autoScale: {
      kind,
      statKey,
      statLabel,
      ...(offset !== undefined ? { offset } : {}),
      threshold,
      per,
      rate,
      cap,
      outputUnit,
      isMultiplier,
      formulaHint: summary,
    },
  };
}

function resolvedLinearCap(
  template: Extract<FormulaTemplate, { id: 'linear-bonus' }>,
  inputs: Record<string, CalculationBinding>,
  build: Build,
  entity: BuffEntity,
): number | undefined {
  let cap = template.cap;
  if (cap !== undefined && template.capIncreases) {
    for (const inc of template.capIncreases) {
      const bound = inputs[inc.input];
      const satisfied = (bound?.kind === 'actor-state' && bound.property === 'constellation' && build.constellation >= 1)
        || (bound?.kind === 'constant' && bound.value.kind === 'boolean' && bound.value.value)
        || (bound?.kind === 'formula' && staticRankSatisfied(bound, entity.calculation.bundle, { constellation: build.constellation, ascension: build.ascension }));
      if (satisfied) cap += inc.amount;
    }
  }
  if (cap === undefined && template.inputUnit === 'count' && template.maxInput !== undefined && template.threshold === 0) {
    cap = template.offset + template.rate * template.maxInput;
  }
  return cap;
}

function describeNestedLinearInput(
  inputBinding: CalculationBinding,
  tpl: Extract<FormulaTemplate, { id: 'linear-bonus' }>,
  rawTarget: string,
  target: string,
  label: string,
  scope: BuffRecipientScope,
  formulas: ReadonlyMap<string, FormulaTemplate>,
  build: Build,
  entity: BuffEntity,
  rank: RankReader,
): BuffEffectPart {
  const fallback = (): BuffEffectPart => {
    const inputs = [...new Set(bindingInputs(inputBinding, entity))];
    return { target: rawTarget, scope, kind: 'other', text: inputs.length ? `${label}（按${inputs.join('、')}计算）` : label };
  };
  if (inputBinding.kind !== 'formula' || tpl.threshold !== 0 || tpl.cap !== undefined || tpl.capInput !== undefined) {
    return fallback();
  }
  const innerTpl = formulas.get(definitionKey(inputBinding.formula));
  if (innerTpl?.id !== 'stat-product') return fallback();
  const basisVal = magnitude(inputBinding.inputs.basis, build, entity, rank);
  const rateVal = magnitude(inputBinding.inputs.rate, build, entity, rank);
  const basisIsScalar = basisVal?.unit === 'scalar' || basisVal?.unit === 'ratio';
  const rateIsScalar = rateVal?.unit === 'scalar' || rateVal?.unit === 'ratio';
  if (basisIsScalar === rateIsScalar) return fallback();

  const factor = basisIsScalar ? basisVal! : rateVal!;
  const variable = basisIsScalar ? inputBinding.inputs.rate : inputBinding.inputs.basis;
  const cleanLabel = (b: CalculationBinding) => bindingInputs(b, entity)[0]?.replace(/（[^）]*）/g, '').trim();
  let varLabel: string | undefined;
  let effectiveRate = tpl.rate * factor.value;
  let capText = '';

  if (variable?.kind === 'attribute' || variable?.kind === 'fact') {
    varLabel = cleanLabel(variable);
  } else if (variable?.kind === 'formula') {
    const capTpl = formulas.get(definitionKey(variable.formula));
    const innerVar = capTpl?.id === 'linear-bonus' && capTpl.offset === 0 && capTpl.threshold === 0
      ? variable.inputs[capTpl.input]
      : undefined;
    if (capTpl?.id === 'linear-bonus' && (innerVar?.kind === 'attribute' || innerVar?.kind === 'fact')) {
      varLabel = cleanLabel(innerVar);
      effectiveRate *= capTpl.rate;
      const capBinding = capTpl.capInput ? variable.inputs[capTpl.capInput] : undefined;
      const capLabel = capBinding ? cleanLabel(capBinding) : undefined;
      if (capLabel) {
        capText = `（上限按${capLabel}计算）`;
      } else if (capTpl.cap !== undefined && effectiveRate > 0) {
        const capVal = tpl.offset + effectiveRate * capTpl.cap;
        capText = `（上限 ${fmtCapValue(capVal, tpl.outputUnit === 'scalar', isMultiplierTarget(target))}）`;
      }
    }
  }
  if (!varLabel) return fallback();

  const rateText = `${effectiveRate >= 0 ? '+' : '-'}${tpl.outputUnit === 'scalar' ? fmtPct(effectiveRate) : fmtNum(Math.abs(effectiveRate), 3)}`;
  return {
    target: rawTarget,
    scope,
    kind: 'other',
    text: `每点${varLabel} ${label} ${rateText}${capText}`,
  };
}

function describeCountBonus(opts: {
  inputBinding: CalculationBinding | undefined;
  rawTarget: string;
  target: string;
  label: string;
  scope: BuffRecipientScope;
  isMultiplier: boolean;
  rate: number;
  offset: number;
  cap: number | undefined;
  maxInput: number | undefined;
  outputUnit: string;
  entity: BuffEntity;
  teamContext?: TeamContext;
}): BuffEffectPart {
  const { inputBinding, rawTarget, target, scope, isMultiplier, offset, maxInput, outputUnit, entity, teamContext } = opts;
  let { label, rate, cap } = opts;
  if (target === 'target.ordinaryDamageReduction' && rate < 0) {
    label = '敌人受伤害提升';
    rate = -rate;
    if (cap !== undefined) cap = -cap;
  }
  if (inputBinding?.kind === 'team-count' && inputBinding.cap !== undefined && rate > 0) {
    const boundCap = offset + rate * inputBinding.cap;
    cap = cap !== undefined ? Math.min(cap, boundCap) : boundCap;
  }
  const pct = outputUnit === 'scalar' && !isMultiplier;
  let stepPrefix = '每层';
  if (inputBinding?.kind === 'team-count') {
    const inputLabel = bindingInputs(inputBinding, entity)[0] ?? '';
    stepPrefix = inputLabel.endsWith('种数')
      ? `每种${inputLabel.replace(/种数$/, '')}`
      : `每名${inputLabel.replace(/人数$/, '')}`;
    if (teamContext && teamContext.members.length >= 2) {
      const count = evalTeamCount(inputBinding, teamContext.ownerId, teamContext.members);
      if (count !== undefined && count > 0) {
        const effective = maxInput !== undefined ? Math.min(count, maxInput) : count;
        const rawTotal = offset + rate * effective;
        const total = cap !== undefined ? (rate >= 0 ? Math.min(rawTotal, cap) : Math.max(rawTotal, cap)) : rawTotal;
        const countLabel = inputLabel.endsWith('种数')
          ? `${effective}种${inputLabel.replace(/种数$/, '')}`
          : `${effective}名${inputLabel.replace(/人数$/, '')}`;
        return {
          target: rawTarget,
          scope,
          kind: 'linearCount',
          unit: outputUnit,
          rateValue: rate,
          maxCount: maxInput,
          capValue: cap,
          numericValue: total,
          text: `${label} ${total >= 0 ? '+' : '-'}${pct ? fmtPct(total) : fmtNum(Math.abs(total))}（${countLabel}）`,
        };
      }
    }
  } else if (inputBinding?.kind === 'team-region') {
    const inputLabel = bindingInputs(inputBinding, entity)[0] ?? '';
    stepPrefix = `每名${inputLabel.replace(/人数$/, '')}`;
  } else if (inputBinding?.kind === 'fact') {
    const inputLabel = bindingInputs(inputBinding, entity)[0] ?? '';
    if (/(?:队员|人)数$/.test(inputLabel)) {
      stepPrefix = `每名${inputLabel.replace(/人?数$/, '')}`;
    } else if (inputLabel.endsWith('次数')) {
      stepPrefix = '每次';
    }
  }
  const capStr = cap !== undefined ? `（上限 ${fmtCapValue(Math.abs(cap), pct, isMultiplier)}）` : '';
  return {
    target: rawTarget,
    scope,
    kind: 'linearCount',
    rateValue: rate,
    maxCount: maxInput,
    capValue: cap,
    text: `${stepPrefix} ${label} ${rate >= 0 ? '+' : '-'}${pct ? fmtPct(rate) : fmtNum(Math.abs(rate))}${capStr}`,
  };
}

function describeLinearBonus(
  tpl: Extract<FormulaTemplate, { id: 'linear-bonus' }>,
  binding: FormulaBinding,
  rawTarget: string,
  target: string,
  label: string,
  scope: BuffRecipientScope,
  isMultiplier: boolean,
  formulas: ReadonlyMap<string, FormulaTemplate>,
  build: Build,
  entity: BuffEntity,
  rank: RankReader,
  teamContext?: TeamContext,
): BuffEffectPart {
  const inputBinding = binding.inputs[tpl.input];
  if (tpl.inputUnit === 'count') {
    return describeCountBonus({
      inputBinding,
      rawTarget,
      target,
      label,
      scope,
      isMultiplier,
      rate: tpl.rate,
      offset: tpl.offset,
      cap: resolvedLinearCap(tpl, binding.inputs, build, entity),
      maxInput: tpl.maxInput,
      outputUnit: tpl.outputUnit,
      entity,
      teamContext,
    });
  }
  if (inputBinding?.kind === 'formula') {
    return describeNestedLinearInput(inputBinding, tpl, rawTarget, target, label, scope, formulas, build, entity, rank);
  }
  const { statKey } = resolveBasisMeta(inputBinding, tpl.inputUnit, entity);
  if (inputBinding?.kind === 'talent-parameter' && !statKey && tpl.cap === undefined && tpl.capInput === undefined) {
    const val = magnitude(inputBinding, build, entity, rank);
    if (val) return { target: rawTarget, scope, kind: 'other', text: `${label}${formatAmount(target, tpl.offset + tpl.rate * val.value, tpl.outputUnit)}` };
  }
  return buildScaledEffectPart({
    rawTarget, target, label, scope, basisBinding: inputBinding, fallbackUnit: tpl.inputUnit,
    kind: 'linear', offset: tpl.offset, threshold: tpl.threshold, maxInput: tpl.maxInput, per: 1, rate: tpl.rate, cap: tpl.cap,
    outputUnit: tpl.outputUnit, isMultiplier, entity,
  });
}

function describeAttributeConversion(
  tpl: Extract<FormulaTemplate, { id: 'attribute-conversion' }>,
  binding: FormulaBinding,
  rawTarget: string,
  target: string,
  label: string,
  scope: BuffRecipientScope,
  isMultiplier: boolean,
  build: Build,
  entity: BuffEntity,
  rank: RankReader,
): BuffEffectPart | undefined {
  const rate = magnitude(binding.inputs[tpl.rate], build, entity, rank);
  const basis = binding.inputs[tpl.attribute];
  if (!rate || (rate.unit !== 'scalar' && rate.unit !== tpl.target)) return undefined;
  const { unitName: basisKey } = resolveBasisMeta(basis, tpl.stat, entity);
  const basisLabel = basis ? bindingInputs(basis, entity)[0] : buffTargetLabel(tpl.stat);
  const statKey = panelStatKey(basisKey);
  const cond = tpl.conditionalRate;
  const condInput = cond ? binding.inputs[cond.input] : undefined;
  const extraRate = cond ? magnitude(binding.inputs[cond.rate], build, entity, rank) : undefined;
  const hasCond = Boolean(cond && extraRate && (extraRate.unit === 'scalar' || extraRate.unit === tpl.target));
  const condFactKey = condInput?.kind === 'fact' ? condInput.key : undefined;
  const isLowHp = Boolean(hasCond && cond && condFactKey === 'hpRatio' && cond.relation === 'lt');
  const condPct = cond ? fmtNum(cond.threshold * 100) : '';
  const extraPct = hasCond && extraRate ? fmtPct(extraRate.value, 4) : '';
  const condSuffix = hasCond ? (isLowHp ? `（生命低于 ${condPct}% 额外 +${extraPct}）` : `（条件额外 +${extraPct}）`) : '';
  const ratePct = fmtPct(rate.value, 4);
  return {
    target: rawTarget,
    scope,
    kind: 'other',
    text: `${label}${rate.value >= 0 ? ' +' : ' -'}${basisLabel} × ${ratePct}${condSuffix}`,
    ...(statKey ? {
      autoScale: {
        kind: 'product',
        statKey,
        statLabel: basisLabel,
        rate: rate.value,
        outputUnit: tpl.target === 'scalar' && !isFlatProductTarget(target) ? 'scalar' : target,
        isMultiplier,
        formulaHint: `按${basisLabel}的 ${ratePct} 提升${label}${isLowHp ? `，生命低于 ${condPct}% 时额外提升 ${extraPct}` : ''}`,
        ...(hasCond && cond && condFactKey && extraRate
          ? { conditionalRate: { factKey: condFactKey, relation: cond.relation, threshold: cond.threshold, extraRate: extraRate.value } }
          : {}),
      },
    } : {}),
  };
}

function describeFormulaTemplate(
  tpl: FormulaTemplate,
  binding: FormulaBinding,
  effect: EffectDefinition,
  rawTarget: string,
  target: string,
  label: string,
  scope: BuffRecipientScope,
  isMultiplier: boolean,
  formulas: Map<string, FormulaTemplate>,
  build: Build,
  entity: BuffEntity,
  rank: RankReader,
  teamContext?: TeamContext,
): BuffEffectPart | undefined {
  if (tpl.id === 'stat-product') {
    const rate = magnitude(binding.inputs.rate, build, entity, rank);
    const basis = binding.inputs.basis;
    if (rate?.unit === 'scalar' && (basis?.kind === 'attribute' || basis?.kind === 'fact')) {
      const basisKey = basis.kind === 'attribute' ? stripAttr(basis.key.id) : basis.key;
      const basisLabel = bindingInputs(basis, entity)[0];
      const statKey = panelStatKey(basisKey);
      return {
        target: rawTarget,
        scope,
        kind: 'statProduct',
        basisKey,
        basisLabel,
        rateValue: rate.value,
        text: `${label}${rate.value >= 0 ? ' +' : ' -'}${basisLabel} × ${fmtPct(rate.value, 4)}`,
        ...(statKey ? {
          autoScale: { kind: 'product', statKey, statLabel: basisLabel, rate: rate.value, outputUnit: isFlatProductTarget(target) ? target : 'scalar', isMultiplier },
        } : {}),
      };
    }
    if (rate?.unit === 'scalar' && basis?.kind === 'formula') {
      const innerTpl = formulas.get(definitionKey(basis.formula));
      if (innerTpl?.id === 'linear-bonus' && innerTpl.inputUnit === 'count' && innerTpl.outputUnit === 'scalar') {
        const perStep = rate.value * innerTpl.rate;
        const cap = innerTpl.cap !== undefined
          ? rate.value * innerTpl.cap
          : innerTpl.maxInput !== undefined ? rate.value * innerTpl.maxInput * innerTpl.rate : undefined;
        return {
          target: rawTarget, scope, kind: 'linearCount', rateValue: perStep, capValue: cap,
          text: `每层 ${label} ${perStep >= 0 ? '+' : '-'}${fmtPct(perStep)}${cap !== undefined ? `（上限 ${fmtPct(cap)}）` : ''}`,
        };
      }
    }
    return undefined;
  }
  if (tpl.id === 'count-coefficient') {
    const table = entity.calculation.bundle.tables.find(entry => definitionKey(entry.identity) === definitionKey(tpl.table));
    const nums = table?.kind === 'integer' ? table.values.flatMap(entry => (entry?.kind === 'quantity' ? [entry.value] : [])) : [];
    if (!nums.length) return undefined;
    const minVal = Math.min(...nums);
    const maxVal = Math.max(...nums);
    const fmtBound = (v: number, plus: boolean) => v < 0 ? `-${fmtPct(-v)}` : `${plus && v > 0 ? '+' : ''}${fmtPct(v)}`;
    const rangeText = (target.endsWith('.coefficient') || isMultiplier)
      ? ` ×${fmtNum(minVal)}～${fmtNum(maxVal)}`
      : minVal < 0 && maxVal <= 0
        ? ` ${fmtBound(minVal, false)}～${fmtBound(maxVal, false)}`
        : ` ${fmtBound(minVal, true)}～${fmtPct(maxVal)}`;
    const displayLabel = target === 'damageBonus' && effect.appliesTo.elements?.length
      ? `${effect.appliesTo.elements.map(realElementLabel).join('/')}伤`
      : label;
    return { target: rawTarget, scope, kind: 'other', text: `${displayLabel}${rangeText}` };
  }
  if (tpl.id === 'linear-bonus') {
    return describeLinearBonus(tpl, binding, rawTarget, target, label, scope, isMultiplier, formulas, build, entity, rank, teamContext);
  }
  if (tpl.id === 'capped-conversion') {
    const rate = magnitude(binding.inputs.rate, build, entity, rank);
    if (!rate) return undefined;
    const cap = magnitude(binding.inputs.cap, build, entity, rank);
    if (tpl.from === 'count' && tpl.per === 1 && !tpl.threshold) {
      return describeCountBonus({
        inputBinding: binding.inputs.basis,
        rawTarget,
        target,
        label,
        scope,
        isMultiplier,
        rate: rate.value,
        offset: 0,
        cap: cap?.value,
        maxInput: binding.inputs.basis?.kind === 'team-count' ? binding.inputs.basis.cap : undefined,
        outputUnit: tpl.to,
        entity,
        teamContext,
      });
    }
    return buildScaledEffectPart({
      rawTarget, target, label, scope, basisBinding: binding.inputs.basis, fallbackUnit: tpl.from,
      kind: 'capped', threshold: tpl.threshold, per: tpl.per, rate: rate.value, cap: cap?.value,
      outputUnit: tpl.to, isMultiplier, entity,
    });
  }
  if (tpl.id === 'attribute-conversion') {
    return describeAttributeConversion(tpl, binding, rawTarget, target, label, scope, isMultiplier, build, entity, rank);
  }
  if (tpl.id === 'bounded-stat-bonus') {
    const channel = tpl.channels.find(entry => entry.output === binding.output) ?? tpl.channels[0];
    if (!channel) return undefined;
    let cap = channel.cap;
    const inner = binding.inputs[tpl.input];
    if (inner?.kind === 'formula') {
      const innerTpl = formulas.get(definitionKey(inner.formula));
      if (innerTpl?.id === 'linear-bonus' && innerTpl.cap !== undefined) cap = Math.min(cap, innerTpl.cap * channel.rate);
    }
    const inputLabel = bindingInputs(inner, entity)[0] ?? '点数';
    return { target: rawTarget, scope, kind: 'other', text: `每点${inputLabel} ${label} +${fmtPct(channel.rate)}（上限 ${fmtPct(cap)}）` };
  }
  if (tpl.id === 'conditional-bonus') {
    const negated = target === 'target.ordinaryDamageReduction' && tpl.value < 0;
    return negated
      ? { target: rawTarget, scope, kind: 'constant', unit: 'scalar', numericValue: -tpl.value, text: `敌人受伤害提升 +${fmtPct(-tpl.value)}` }
      : { target: rawTarget, scope, kind: 'constant', unit: 'scalar', numericValue: tpl.value, text: `${label}${formatAmount(target, tpl.value, 'scalar')}` };
  }
  return undefined;
}

/** Build a structured, normalized effect summary part for one EffectDefinition. */
export function describeBuffEffectPart(
  effect: EffectDefinition,
  build: Build,
  entity: BuffEntity,
  rank: RankReader,
  teamContext?: TeamContext,
): BuffEffectPart {
  const scope = classifyEffectRecipientScope(effect, entity.calculation.bundle);
  const rawTarget = effect.target.kind === 'port' ? effect.target.port : effect.target.attribute.id;
  const target = stripAttr(rawTarget);
  const label = buffStatLabel(target);
  const isMultiplier = isMultiplierTarget(target);
  if (effect.value.kind === 'formula') {
    const formulas = new Map(entity.calculation.bundle.formulas.map(entry => [definitionKey(entry.identity), entry.template]));
    const tpl = formulas.get(definitionKey(effect.value.formula));
    const described = tpl && describeFormulaTemplate(tpl, effect.value, effect, rawTarget, target, label, scope, isMultiplier, formulas, build, entity, rank, teamContext);
    if (described) return described;
  }
  const amount = magnitude(effect.value, build, entity, rank);
  if (amount) {
    if (Object.hasOwn(SPECIAL_AMOUNT_FORMATS, target)) {
      return { target: rawTarget, scope, kind: 'other', text: SPECIAL_AMOUNT_FORMATS[target](amount.value, label) };
    }
    if (amount.unit === 'milliseconds' && MS_COOLDOWN_TARGETS.has(target)) {
      return { target: rawTarget, scope, kind: 'other', text: `${label} ${fmtNum(amount.value / 1000)} 秒` };
    }
    if (target === 'target.ordinaryDamageReduction' && amount.value < 0) {
      return { target: rawTarget, scope, kind: 'constant', unit: amount.unit, numericValue: -amount.value, text: `敌人受伤害提升 +${fmtPct(-amount.value)}` };
    }
    const elementMatch = /^target\.resistance\.([a-z]+)$/.exec(target);
    const selfResMatch = /^resistance\.([a-z]+)$/.exec(target);
    const bonusMatch = /^(anemo|geo|electro|hydro|pyro|cryo|dendro|physical)Bonus$/.exec(target);
    const element = elementMatch?.[1] ?? selfResMatch?.[1] ?? bonusMatch?.[1];
    return {
      target: rawTarget,
      scope,
      kind: elementMatch ? 'resistance' : selfResMatch ? 'selfResistance' : bonusMatch ? 'elementBonus' : 'constant',
      ...(element ? { element } : {}),
      unit: amount.unit,
      numericValue: amount.value,
      text: `${label}${formatAmount(target, amount.value, amount.unit)}`,
    };
  }
  const inputs = [...new Set(bindingInputs(effect.value, entity))];
  return { target: rawTarget, scope, kind: 'other', text: inputs.length ? `${label}（按${inputs.join('、')}计算）` : label };
}

/** Add compact attack-category prefixes when one buff modifies the same target across distinct categories. */
export function applyCategoryPrefixesToParts(
  entries: readonly { effect: Pick<EffectDefinition, 'appliesTo'>; part: BuffEffectPart }[],
): BuffEffectPart[] {
  const byTarget = new Map<string, number[]>();
  entries.forEach(({ part }, index) => {
    const list = byTarget.get(part.target) ?? [];
    list.push(index);
    byTarget.set(part.target, list);
  });
  const result = entries.map(entry => entry.part);
  for (const indices of byTarget.values()) {
    if (indices.length < 2) continue;
    const catSigs = new Set(indices.map(i => {
      const cats = entries[i].effect.appliesTo.categories;
      return cats?.length ? [...cats].sort().join(',') : '';
    }));
    if (catSigs.size < 2) continue;
    for (const i of indices) {
      const cats = entries[i].effect.appliesTo.categories;
      if (!cats?.length || cats.length >= 5) continue;
      const prefix = cats.map(c => compactAttackCategoryLabels[c]).filter(Boolean).join('/');
      const part = result[i];
      if (!prefix || part.categoryPrefix || part.text.startsWith(prefix)) continue;
      const label = buffStatLabel(stripAttr(part.target));
      const text = part.text.startsWith(label)
        ? `${prefix}${part.text}`
        : part.text.includes(label)
          ? part.text.replace(label, `${prefix}${label}`)
          : `${prefix}${part.text}`;
      result[i] = { ...part, categoryPrefix: prefix, text };
    }
  }
  return result;
}

export function formatMergedEffectParts(parts: readonly BuffEffectPart[], options: { sumAdditive?: boolean } = {}): string {
  if (!parts.length) return '';
  const { sumAdditive = false } = options;
  const resistanceGroups = new Map<number, string[]>();
  const selfResistanceGroups = new Map<number, string[]>();
  const elementBonusGroups = new Map<number, string[]>();
  const resistanceByEl = new Map<string, number>();
  const selfResistanceByEl = new Map<string, number>();
  const elementBonusByEl = new Map<string, number>();
  const statProducts = new Map<string, { target: string; basisKey: string; basisLabel?: string; rate: number; categoryPrefix?: string }>();
  const additiveGroups = new Map<string, { target: string; unit: string; sum: number; count: number; firstText: string; categoryPrefix?: string }>();
  const orderedOthers: ({ kind: 'text'; text: string } | { kind: 'additive'; key: string })[] = [];
  const seenTexts = new Set<string>();
  const pushEl = (map: Map<number, string[]>, val: number, el: string) => {
    const list = map.get(val) ?? [];
    if (!list.includes(el)) list.push(el);
    map.set(val, list);
  };
  for (const part of parts) {
    if (part.kind === 'resistance' && part.element && part.numericValue !== undefined) {
      if (sumAdditive) resistanceByEl.set(part.element, (resistanceByEl.get(part.element) ?? 0) + part.numericValue);
      else pushEl(resistanceGroups, part.numericValue, part.element);
    } else if (part.kind === 'selfResistance' && part.element && part.numericValue !== undefined) {
      if (sumAdditive) selfResistanceByEl.set(part.element, (selfResistanceByEl.get(part.element) ?? 0) + part.numericValue);
      else pushEl(selfResistanceGroups, part.numericValue, part.element);
    } else if (part.kind === 'elementBonus' && part.element && part.numericValue !== undefined) {
      if (sumAdditive) elementBonusByEl.set(part.element, (elementBonusByEl.get(part.element) ?? 0) + part.numericValue);
      else pushEl(elementBonusGroups, part.numericValue, part.element);
    } else if (part.kind === 'statProduct' && part.basisKey && part.rateValue !== undefined) {
      const key = `${part.target}|${part.basisKey}|${part.categoryPrefix ?? ''}`;
      const existing = statProducts.get(key);
      if (existing) existing.rate += part.rateValue;
      else statProducts.set(key, { target: part.target, basisKey: part.basisKey, basisLabel: part.basisLabel, rate: part.rateValue, categoryPrefix: part.categoryPrefix });
    } else if (
      sumAdditive
      && (part.kind === 'constant' || part.kind === 'linearCount')
      && part.numericValue !== undefined
      && part.unit !== undefined
      && !isMultiplierTarget(stripAttr(part.target))
      && stripAttr(part.target) !== 'target.ordinaryDamageReduction'
    ) {
      const key = `${part.target}|${part.unit}|${part.categoryPrefix ?? ''}`;
      const existing = additiveGroups.get(key);
      if (existing) {
        existing.sum += part.numericValue;
        existing.count += 1;
      } else {
        additiveGroups.set(key, { target: part.target, unit: part.unit, sum: part.numericValue, count: 1, firstText: part.text, categoryPrefix: part.categoryPrefix });
        orderedOthers.push({ kind: 'additive', key });
      }
    } else if (!seenTexts.has(part.text)) {
      seenTexts.add(part.text);
      orderedOthers.push({ kind: 'text', text: part.text });
    }
  }
  if (sumAdditive) {
    for (const [el, val] of resistanceByEl) pushEl(resistanceGroups, val, el);
    for (const [el, val] of selfResistanceByEl) pushEl(selfResistanceGroups, val, el);
    for (const [el, val] of elementBonusByEl) pushEl(elementBonusGroups, val, el);
  }
  const others = orderedOthers.map(entry => {
    if (entry.kind === 'text') return entry.text;
    const g = additiveGroups.get(entry.key)!;
    if (g.count <= 1) return g.firstText;
    const formatted = formatBuffTargetAmount(g.target, g.sum, g.unit);
    return g.categoryPrefix ? `${g.categoryPrefix}${formatted}` : formatted;
  });
  const lines = [
    ...[...statProducts.values()].map(({ target, basisKey, basisLabel, rate, categoryPrefix }) =>
      `${categoryPrefix ?? ''}${buffStatLabel(target)}${rate >= 0 ? ' +' : ' -'}${basisLabel ?? buffTargetLabel(basisKey)} × ${fmtPct(rate, 4)}`),
    ...[...elementBonusGroups].map(([val, els]) =>
      `${els.map(realElementLabel).join('、')}元素伤害加成${val >= 0 ? ' +' : ' -'}${fmtPct(val)}`),
    ...[...selfResistanceGroups].map(([val, els]) =>
      `${hasAllResistances(els) ? '自身全元素与物理抗性' : `自身${els.map(realElementLabel).join('、')}抗性`}${val >= 0 ? ' +' : ' -'}${fmtPct(val)}`),
    ...[...resistanceGroups].map(([val, els]) =>
      `${els.map(realElementLabel).join('、')}抗性${val >= 0 ? ' +' : ' -'}${fmtPct(val)}`),
  ];
  return [...lines, ...others].join('；');
}

function buildGrantPresentation(
  grant: GrantWithBuild,
  rank: RankReader,
  options: {
    matchedCastSkills?: readonly { name: string }[];
    castCategoryLabels?: readonly string[];
    hp?: CalculatorBuff['controls']['hp'];
    hasStacks?: boolean;
    teamContext?: TeamContext;
  } = {},
) {
  const meta = resolveGrantMeta(grant);
  const effectPart = describeBuffEffectPart(grant.effect, grant.build, grant.entity, rank, options.teamContext);
  const matchedCastSkills = options.matchedCastSkills ?? [];
  const autoNote = resolveGrantDisplayNote(
    grant,
    grant.build.character,
    { hp: options.hp, stacks: options.hasStacks ? { key: '', max: 1 } : undefined },
    {
      formulaHint: effectPart.autoScale?.formulaHint,
      castSkillName: matchedCastSkills.length === 1 ? matchedCastSkills[0].name : undefined,
      castCategories: matchedCastSkills.length > 1 ? options.castCategoryLabels : undefined,
      preferCardNote: false,
    },
  );
  return {
    ...meta,
    recipientScope: meta.scope,
    effectPart,
    description: effectPart.text,
    autoNote,
  };
}

function formatChoiceNote(
  evaluated: NonNullable<ReturnType<typeof resolveEvaluatedGrantChoices>>['grants'][number],
  item: NonNullable<ReturnType<typeof resolveEvaluatedGrantChoices>>['grants'][number]['items'][number],
  timeMs: number,
): string | undefined {
  const { grant, castContext } = evaluated;
  const lifetime = grant.effect.lifetime;
  if (item.kind === 'triggerable-cast') {
    const triggerLabel = castContext.matchedCastSkills.length === 1
      ? castContext.matchedCastSkills[0].name
      : castContext.castCategories.map(category => attackCategoryLabels[category]).join('或');
    return `施放${triggerLabel}后${lifetime.kind === 'interval' ? `持续${lifetime.durationMs / 1000}秒` : '生效'}`;
  }
  if (item.kind === 'triggerable-confirm' && lifetime.kind === 'interval') return `确认命中前已触发，持续${lifetime.durationMs / 1000}秒`;
  if (item.kind === 'active-instance' && item.endMs !== undefined) return `剩余${(item.endMs - timeMs) / 1000}秒`;
  return undefined;
}

/** Collect and lazily decorate applicable buff options with UI presentation metadata on demand. */
export function calculatorBuffChoices(
  project: Project,
  sourceId: string,
  damage: DamageRequest,
  timeMs: number,
  recordId?: string,
  intervals = calculatorIntervals(project, sourceId, timeMs, recordId),
): CalculatorBuff[] {
  const batch = resolveEvaluatedGrantChoices(project, sourceId, damage, timeMs, recordId, intervals);
  if (!batch) return [];
  const choices: CalculatorBuff[] = [];
  const teamFilteredIds = new Set<string>();
  const effectById = new Map<string, EffectDefinition>();
  const members = project.candidate.actors;
  for (const evaluated of batch.grants) {
    const { grant, controls, castContext, items } = evaluated;
    if (!items.length) continue;
    effectById.set(grant.effect.identity.id, grant.effect);
    const teamContext: TeamContext = { ownerId: grant.ownerId, members };
    const teamPredicateFalse = evalTeamCountPredicate(grant.effect.predicate, grant.entity.calculation.bundle, grant.ownerId, members) === false;
    const zeroTeamCount = isZeroTeamCountContribution(grant.effect, grant.entity, teamContext);
    if (teamPredicateFalse || zeroTeamCount) teamFilteredIds.add(grant.effect.identity.id);
    const presentation = buildGrantPresentation(grant, batch.rank, {
      matchedCastSkills: castContext.matchedCastSkills,
      castCategoryLabels: castContext.castCategories.map(category => attackCategoryLabels[category]),
      hp: controls.hp,
      hasStacks: Boolean(controls.stacks),
      teamContext,
    });
    const excludedBy = extractNegatedRequirements(grant.effect.predicate, grant.entity.calculation.bundle, grant.ownerId);
    const modifierSpec = {
      id: grant.effect.identity.id,
      target: grant.target,
      requirements: [...controls.requirements],
      ...(excludedBy.length ? { excludedBy } : {}),
      part: presentation.effectPart,
    };
    for (const item of items) {
      const note = formatChoiceNote(evaluated, item, batch.timeMs);
      choices.push({
        ...item.entry,
        name: presentation.name,
        alias: presentation.alias,
        code: presentation.code,
        intro: grant.card?.note,
        category: presentation.category,
        originTag: presentation.originTag,
        recipientScope: presentation.recipientScope,
        autoNote: presentation.autoNote,
        source: presentation.source,
        description: presentation.description,
        icon: presentation.icon,
        modifierSpecs: [modifierSpec],
        effectParts: [presentation.effectPart],
        ...(note !== undefined ? { note } : {}),
      });
    }
  }
  const merged = mergeEvaluationChoices(choices, (previous, choice) => {
    if (choice.modifierSpecs?.length) previous.modifierSpecs = [...(previous.modifierSpecs ?? []), ...choice.modifierSpecs];
    if (previous.effectParts && choice.effectParts) {
      previous.effectParts.push(...choice.effectParts);
      previous.description = formatMergedEffectParts(previous.effectParts);
    } else {
      previous.description += '；' + choice.description;
    }
    previous.autoNote ??= choice.autoNote;
    if (previous.recipientScope === 'owner' && choice.recipientScope && choice.recipientScope !== 'owner') {
      previous.recipientScope = choice.recipientScope;
    }
  });
  for (const choice of merged) {
    if (!choice.modifierSpecs || choice.modifierSpecs.length < 2) continue;
    const activeSpecs = choice.modifierSpecs.filter(spec => !teamFilteredIds.has(spec.id));
    const chosenSpecs = activeSpecs.length > 0 && activeSpecs.length < choice.modifierSpecs.length
      ? activeSpecs
      : choice.modifierSpecs;
    const prefixed = applyCategoryPrefixesToParts(
      chosenSpecs.map(spec => ({
        effect: effectById.get(spec.id) ?? { appliesTo: {} },
        part: spec.part,
      })),
    );
    const changed = prefixed.some((part, idx) => part !== chosenSpecs[idx].part);
    if (chosenSpecs !== choice.modifierSpecs || changed) {
      choice.modifierSpecs = chosenSpecs.map((spec, idx) => ({ ...spec, part: prefixed[idx] }));
      choice.effectParts = prefixed;
      choice.description = formatMergedEffectParts(prefixed);
    }
  }
  return merged;
}
