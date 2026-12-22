import type { grantedBuildEffects } from '@leyline/engine';
import {
  buffEventSelectors,
  createTalentRankReader,
  definitionKey,
  talentParameterAt,
  type Build,
  type CalculationBinding,
  type DamageRequest,
  type EffectDefinition,
  type Project,
} from '@leyline/schema';
import { calculatorIntervals, staticRankSatisfied } from '../hits';
import { damageFamilyLabel, realElementLabel } from '../../shared/workbench-labels';
import { resolveBuffRecipientScope } from './controls';
import { mergeEvaluationChoices, resolveEvaluatedGrantChoices } from './evaluate';
import { buffFactNames, buffStatLabel, buffTargetLabel } from './labels';
import type { BuffAutoScale, BuffEffectPart, BuffEntity, BuffRecipientScope, CalculatorBuff } from './types';

type FormulaTemplate = BuffEntity['calculation']['bundle']['formulas'][number]['template'];
type FormulaBinding = Extract<CalculationBinding, { kind: 'formula' }>;
type RankReader = ReturnType<typeof createTalentRankReader>;

const PANEL_AUTO_SCALE_KEYS = new Set<BuffAutoScale['statKey']>([
  'attack',
  'whiteAttack',
  'hp',
  'whiteHp',
  'defense',
  'whiteDefense',
  'elementalMastery',
  'energyRecharge',
]);

const FLAT_PRODUCT_TARGETS = new Set([
  'attack',
  'flatAttack',
  'whiteAttack',
  'hp',
  'flatHp',
  'whiteHp',
  'defense',
  'flatDefense',
  'whiteDefense',
  'elementalMastery',
  'base-flat',
  'baseDamageBonus',
]);

const MS_COOLDOWN_TARGETS = new Set([
  'elementalSkillCooldownReductionMs',
  'elementalBurstCooldownReductionMs',
  'currentCastSkillCooldownReductionMs',
  'northernSpearArrayBaseCooldownOverrideMs',
  'passionOverloadCooldownAfterPassivesMs',
]);

const CATEGORY_LABELS: Record<string, string> = {
  normal: '普通攻击',
  charged: '重击',
  plunge: '下落攻击',
  skill: '元素战技',
  burst: '元素爆发',
  other: '追加伤害',
};

const RELATION_LABELS: Record<'gt' | 'gte' | 'lt' | 'lte' | 'eq', string> = {
  gt: '高于',
  gte: '不低于',
  lt: '低于',
  lte: '不高于',
  eq: '等于',
};

const AURA_SHORT_LABELS: Record<string, string> = {
  'aura.cryo': '冰附着',
  'aura.frozen': '冻结',
  'aura.hydro': '水附着',
  'aura.pyro': '火附着',
  'aura.electro': '雷附着',
};

const RADIANCE_SHORT_LABELS: Record<string, string> = {
  'stellar-conduct': '星超导',
  'stellar-swirl': '星扩散',
};

const STATE_CHANGE_NOTES: Record<string, string> = {
  nightsoulBurst: '队伍触发夜魂迸发后生效',
  hpRatioChange: '生命值变动后生效',
  healingReceived: '触发治疗后生效',
  healingDone: '触发治疗后生效',
  shieldCreated: '获得护盾后生效',
};

const GLEAM_PREFIX_BY_ELEMENT: Record<string, string> = {
  pyro: '每 100 点攻击力提升全队<b>0.9%月曜反应伤害</b>，上限36%',
  electro: '每 100 点攻击力提升全队<b>0.9%月曜反应伤害</b>，上限36%',
  cryo: '每 100 点攻击力提升全队<b>0.9%月曜反应伤害</b>，上限36%',
  hydro: '每 1000 点生命值上限提升全队<b>0.6%月曜反应伤害</b>，上限36%',
  geo: '每 100 点防御力提升全队<b>1%月曜反应伤害</b>，上限36%',
  anemo: '每 100 点元素精通提升全队<b>2.25%月曜反应伤害</b>，上限36%',
  dendro: '每 100 点元素精通提升全队<b>2.25%月曜反应伤害</b>，上限36%',
};

const TALENT_ORIGIN_TAGS = { normal: '普攻', skill: '战技', burst: '爆发' } as const;
const TALENT_COMBAT_INDEX = { normal: 1, skill: 2, burst: 3 } as const;

const fmtNum = (value: number, maximumFractionDigits = 3) =>
  value.toLocaleString('zh-CN', { useGrouping: false, maximumFractionDigits });
const stripAttr = (raw: string) => raw.replace(/^attribute\./, '');
const panelStatKey = (raw: string): BuffAutoScale['statKey'] | undefined => {
  const clean = stripAttr(raw);
  return PANEL_AUTO_SCALE_KEYS.has(clean as BuffAutoScale['statKey']) ? (clean as BuffAutoScale['statKey']) : undefined;
};
const isFlatProductTarget = (target: string) => {
  const clean = stripAttr(target);
  return FLAT_PRODUCT_TARGETS.has(clean) || clean.endsWith('.baseDamageBonus') || clean.endsWith('.flatBaseBonus');
};
const isScalarPercent = (target: string, unit: string) =>
  unit === 'scalar' && !['actorEndureDelta', 'lohenWillLimit'].includes(target);
const isMultiplierTarget = (target: string) =>
  target.endsWith('baseMultiplier')
  || target.endsWith('elevationFactor')
  || target === 'lohenWillGainMultiplier'
  || target === 'incomingPoiseDamageMultiplier';

function formatAmount(target: string, amount: number, unit: string, isMultiplier: boolean): string {
  if (isMultiplier) return ' ×' + fmtNum(amount);
  const abs = Math.abs(amount);
  const sign = amount >= 0 ? ' +' : ' -';
  return sign + (isScalarPercent(target, unit) ? fmtNum(abs * 100) + '%' : fmtNum(abs));
}

export function formatBuffTargetAmount(rawTarget: string, amount: number, unit: string): string {
  const target = stripAttr(rawTarget);
  return `${buffStatLabel(target)}${formatAmount(target, amount, unit, isMultiplierTarget(target))}`;
}

function magnitude(
  binding: CalculationBinding | undefined,
  build: Build,
  entity: BuffEntity,
  rank: RankReader,
): { value: number; unit: string } | undefined {
  if (!binding) return undefined;
  if (binding.kind === 'constant' && binding.value.kind === 'quantity') return binding.value;
  if (binding.kind === 'refinement-parameter') {
    return { value: binding.values[build.refinement - 1], unit: binding.type.unit };
  }
  if (binding.kind === 'talent-parameter' && binding.actor.role === 'owner' && binding.type.kind === 'quantity') {
    const talent = build.character.talents.find(entry => entry.id === binding.skillId);
    const value = talent && talentParameterAt(talent, binding.parameterId, rank(build, talent.category));
    if (value !== undefined) return { value, unit: binding.type.unit };
  }
  if (binding.kind === 'formula') {
    const formula = entity.calculation.bundle.formulas.find(
      entry => definitionKey(entry.identity) === definitionKey(binding.formula),
    );
    if (formula?.template.id === 'constant-bonus' && formula.template.value.kind === 'quantity') {
      return formula.template.value;
    }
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
      const matchText = binding.match === 'include' ? '同元素' : '异元素';
      const excludeText = binding.excludeOwner ? '（除装备者外）' : '';
      return [`${matchText}队员人数${excludeText}`];
    }
    const prefix = binding.match === 'exclude' ? '非' : '';
    const elements = binding.elements.map(realElementLabel).join('、');
    const suffix = binding.distinctElements ? '元素种数' : '元素队员人数';
    return [`${prefix}${elements}${suffix}`];
  }
  if (binding.kind === 'team-region') {
    return [`${binding.match === 'exclude' ? '非' : ''}${binding.region}队员人数`];
  }
  return binding.kind === 'formula'
    ? Object.values(binding.inputs).flatMap(input => bindingInputs(input, entity))
    : [];
}

function resolveBasisMeta(binding: CalculationBinding | undefined, fallbackUnit: string, entity: BuffEntity) {
  const unitName = binding?.kind === 'attribute'
    ? stripAttr(binding.key.id)
    : binding?.kind === 'fact'
      ? binding.key
      : fallbackUnit;
  const statKey = panelStatKey(unitName);
  const factUnit = !statKey && binding?.kind === 'fact' && binding.type.kind === 'quantity'
    ? binding.type.unit
    : unitName;
  const customLabel = !statKey && binding?.kind === 'fact' ? bindingInputs(binding, entity)[0] : undefined;
  return { unitName, statKey, factUnit, customLabel };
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
): string {
  const unitLabel = customLabel ?? buffTargetLabel(unit);
  const isInputPct = unit === 'scalar' || unit === 'energyRecharge';
  let displayPer = per;
  if (per === 1) {
    if (unit === 'hp') displayPer = 1000;
    else if (unit === 'attack' || unit === 'defense') displayPer = 100;
    else if (unit === 'elementalMastery' && Math.abs(rate) < 0.005) displayPer = 100;
    else if (isInputPct) displayPer = 0.01;
  }
  const scaledRate = rate * (displayPer / per);
  const isPct = outputUnit === 'scalar' && !isMultiplier;
  const rateSign = scaledRate >= 0 ? '+' : '-';
  const rateVal = isPct ? fmtNum(Math.abs(scaledRate) * 100, 3) + '%' : fmtNum(Math.abs(scaledRate), 3);
  const thresholdText = threshold && threshold > 0
    ? `超过 ${isInputPct ? fmtNum(threshold * 100) + '%' : fmtNum(threshold)} 的`
    : '';
  const perText = isInputPct
    ? `每 ${fmtNum(displayPer * 100)}% ${thresholdText}${unitLabel}`
    : displayPer === 1
      ? `每点${thresholdText}${unitLabel}`
      : `每 ${fmtNum(displayPer)} 点${thresholdText}${unitLabel}`;
  const capVal = cap !== undefined
    ? (isMultiplier ? '×' + fmtNum(cap) : isPct ? fmtNum(cap * 100, 3) + '%' : fmtNum(cap))
    : undefined;
  return `${perText} ${rateSign}${rateVal}${capVal !== undefined ? `，上限 ${capVal}` : ''}`;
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
        || (
          bound?.kind === 'formula'
          && staticRankSatisfied(bound, entity.calculation.bundle, {
            constellation: build.constellation,
            ascension: build.ascension,
          })
        );
      if (satisfied) cap += inc.amount;
    }
  }
  if (cap === undefined && template.inputUnit === 'count' && template.maxInput !== undefined && template.threshold === 0) {
    cap = template.offset + template.rate * template.maxInput;
  }
  return cap;
}

function describeLinearBonus(
  tpl: Extract<FormulaTemplate, { id: 'linear-bonus' }>,
  binding: FormulaBinding,
  rawTarget: string,
  target: string,
  label: string,
  scope: BuffRecipientScope,
  isMultiplier: boolean,
  build: Build,
  entity: BuffEntity,
  rank: RankReader,
): BuffEffectPart {
  const inputBinding = binding.inputs[tpl.input];
  if (tpl.inputUnit === 'count') {
    let rate = tpl.rate;
    let cap = resolvedLinearCap(tpl, binding.inputs, build, entity);
    if (target === 'target.ordinaryDamageReduction' && rate < 0) {
      label = '敌人受伤害提升';
      rate = -rate;
      if (cap !== undefined) cap = -cap;
    }
    let stepPrefix = '每层';
    if (inputBinding?.kind === 'team-count') {
      const inputLabel = bindingInputs(inputBinding, entity)[0] ?? '';
      stepPrefix = inputLabel.endsWith('种数')
        ? `每种${inputLabel.replace(/种数$/, '')}`
        : `每名${inputLabel.replace(/队员人数/, '队员')}`;
    }
    const pct = tpl.outputUnit === 'scalar' && !isMultiplier;
    const capVal = cap !== undefined
      ? (isMultiplier ? '×' + fmtNum(cap) : pct ? fmtNum(Math.abs(cap) * 100) + '%' : fmtNum(Math.abs(cap)))
      : undefined;
    const capStr = capVal !== undefined ? `（上限 ${capVal}）` : '';
    const rateVal = pct ? `${fmtNum(Math.abs(rate) * 100)}%` : fmtNum(Math.abs(rate));
    return {
      target: rawTarget,
      scope,
      kind: 'linearCount',
      rateValue: rate,
      maxCount: tpl.maxInput,
      capValue: cap,
      text: `${stepPrefix} ${label} ${rate >= 0 ? '+' : '-'}${rateVal}${capStr}`,
    };
  }
  const { statKey, factUnit, customLabel } = resolveBasisMeta(inputBinding, tpl.inputUnit, entity);
  if (inputBinding?.kind === 'talent-parameter' && !statKey && tpl.cap === undefined && tpl.capInput === undefined) {
    const val = magnitude(inputBinding, build, entity, rank);
    if (val) {
      const amountText = formatAmount(target, tpl.offset + tpl.rate * val.value, tpl.outputUnit, isMultiplier);
      return { target: rawTarget, scope, kind: 'other', text: `${label}${amountText}` };
    }
  }
  const summary = formatScaledUnit(factUnit, 1, tpl.rate, tpl.outputUnit, tpl.threshold, tpl.cap, isMultiplier, customLabel);
  if (statKey) {
    const statLabel = buffTargetLabel(statKey);
    const text = isMultiplier && tpl.offset === 1 && tpl.cap !== undefined
      ? `${label} ×1~${fmtNum(tpl.cap)}（按${statLabel}自动计算）`
      : tpl.threshold === 0 && tpl.cap === undefined && !isMultiplier
        ? `${label}${tpl.rate >= 0 ? ' +' : ' -'}${statLabel} × ${fmtNum(Math.abs(tpl.rate) * 100, 4)}%`
        : tpl.cap !== undefined
          ? `${label} 最高 ${formatAmount(target, tpl.cap, tpl.outputUnit, isMultiplier).trim()}（按${statLabel}自动计算）`
          : `${label} 按${statLabel}自动计算`;
    return {
      target: rawTarget,
      scope,
      kind: 'other',
      text,
      autoScale: {
        kind: 'linear',
        statKey,
        statLabel,
        offset: tpl.offset,
        threshold: tpl.threshold,
        per: 1,
        rate: tpl.rate,
        cap: tpl.cap,
        outputUnit: tpl.outputUnit,
        isMultiplier,
        formulaHint: summary,
      },
    };
  }
  const text = isMultiplier && tpl.offset === 1 && tpl.cap !== undefined
    ? `${label} ×1~${fmtNum(tpl.cap)}（${summary}）`
    : `${label} ${summary}`;
  return { target: rawTarget, scope, kind: 'other', text };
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
  const condPct = cond ? fmtNum(cond.threshold * 100) : '';
  const extraPct = hasCond && extraRate ? fmtNum(Math.abs(extraRate.value) * 100, 4) : '';
  const isLowHp = hasCond && cond && condFactKey === 'hpRatio' && cond.relation === 'lt';
  const condSuffix = hasCond && cond
    ? (isLowHp ? `（生命低于 ${condPct}% 额外 +${extraPct}%）` : `（条件额外 +${extraPct}%）`)
    : '';
  const condHint = isLowHp ? `，生命低于 ${condPct}% 时额外提升 ${extraPct}%` : '';
  const ratePct = fmtNum(Math.abs(rate.value) * 100, 4);
  return {
    target: rawTarget,
    scope,
    kind: 'other',
    text: `${label}${rate.value >= 0 ? ' +' : ' -'}${basisLabel} × ${ratePct}%${condSuffix}`,
    ...(statKey
      ? {
        autoScale: {
          kind: 'product',
          statKey,
          statLabel: basisLabel,
          rate: rate.value,
          outputUnit: tpl.target === 'scalar' && !isFlatProductTarget(target) ? 'scalar' : target,
          isMultiplier,
          formulaHint: `按${basisLabel}的 ${ratePct}% 提升${label}${condHint}`,
          ...(hasCond && cond && condFactKey && extraRate
            ? {
              conditionalRate: {
                factKey: condFactKey,
                relation: cond.relation,
                threshold: cond.threshold,
                extraRate: extraRate.value,
              },
            }
            : {}),
        },
      }
      : {}),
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
        rateValue: rate.value,
        text: `${label}${rate.value >= 0 ? ' +' : ' -'}${basisLabel} × ${fmtNum(Math.abs(rate.value) * 100, 4)}%`,
        ...(statKey
          ? {
            autoScale: {
              kind: 'product',
              statKey,
              statLabel: basisLabel,
              rate: rate.value,
              outputUnit: isFlatProductTarget(target) ? target : 'scalar',
              isMultiplier,
            },
          }
          : {}),
      };
    }
    if (rate?.unit === 'scalar' && basis?.kind === 'formula') {
      const innerTpl = formulas.get(definitionKey(basis.formula));
      if (innerTpl?.id === 'linear-bonus' && innerTpl.inputUnit === 'count' && innerTpl.outputUnit === 'scalar') {
        const perStep = rate.value * innerTpl.rate;
        const cap = innerTpl.cap !== undefined
          ? rate.value * innerTpl.cap
          : innerTpl.maxInput !== undefined
            ? rate.value * innerTpl.maxInput * innerTpl.rate
            : undefined;
        const capSuffix = cap !== undefined ? `（上限 ${fmtNum(Math.abs(cap) * 100)}%）` : '';
        return {
          target: rawTarget,
          scope,
          kind: 'linearCount',
          rateValue: perStep,
          capValue: cap,
          text: `每层 ${label} ${perStep >= 0 ? '+' : '-'}${fmtNum(Math.abs(perStep) * 100)}%${capSuffix}`,
        };
      }
    }
    return undefined;
  }
  if (tpl.id === 'count-coefficient') {
    const table = entity.calculation.bundle.tables.find(
      entry => definitionKey(entry.identity) === definitionKey(tpl.table),
    );
    const nums = table?.kind === 'integer'
      ? table.values.flatMap(entry => (entry?.kind === 'quantity' ? [entry.value] : []))
      : [];
    if (!nums.length) return undefined;
    const minVal = Math.min(...nums);
    const maxVal = Math.max(...nums);
    const fmtPct = (v: number, plus: boolean) =>
      v < 0 ? `-${fmtNum(-v * 100)}%` : `${plus && v > 0 ? '+' : ''}${fmtNum(v * 100)}%`;
    const rangeText = (target.endsWith('.coefficient') || isMultiplier)
      ? ` ×${fmtNum(minVal)}～${fmtNum(maxVal)}`
      : minVal < 0 && maxVal <= 0
        ? ` ${fmtPct(minVal, false)}～${fmtPct(maxVal, false)}`
        : ` ${fmtPct(minVal, true)}～${fmtNum(maxVal * 100)}%`;
    const displayLabel = target === 'damageBonus' && effect.appliesTo.elements?.length
      ? `${effect.appliesTo.elements.map(realElementLabel).join('/')}伤`
      : label;
    return { target: rawTarget, scope, kind: 'other', text: `${displayLabel}${rangeText}` };
  }
  if (tpl.id === 'linear-bonus') {
    return describeLinearBonus(tpl, binding, rawTarget, target, label, scope, isMultiplier, build, entity, rank);
  }
  if (tpl.id === 'capped-conversion') {
    const rate = magnitude(binding.inputs.rate, build, entity, rank);
    if (!rate) return undefined;
    const cap = magnitude(binding.inputs.cap, build, entity, rank);
    const { statKey, factUnit, customLabel } = resolveBasisMeta(binding.inputs.basis, tpl.from, entity);
    const summary = formatScaledUnit(
      factUnit,
      tpl.per,
      rate.value,
      tpl.to,
      tpl.threshold,
      cap?.value,
      isMultiplier,
      customLabel,
    );
    if (statKey) {
      const statLabel = buffTargetLabel(statKey);
      const text = cap !== undefined
        ? `${label} 最高 ${formatAmount(target, cap.value, tpl.to, isMultiplier).trim()}（按${statLabel}自动计算）`
        : `${label} 按${statLabel}自动计算`;
      return {
        target: rawTarget,
        scope,
        kind: 'other',
        text,
        autoScale: {
          kind: 'capped',
          statKey,
          statLabel,
          threshold: tpl.threshold,
          per: tpl.per,
          rate: rate.value,
          cap: cap?.value,
          outputUnit: tpl.to,
          isMultiplier,
          formulaHint: summary,
        },
      };
    }
    return { target: rawTarget, scope, kind: 'other', text: `${label} ${summary}` };
  }
  if (tpl.id === 'attribute-conversion') {
    return describeAttributeConversion(
      tpl,
      binding,
      rawTarget,
      target,
      label,
      scope,
      isMultiplier,
      build,
      entity,
      rank,
    );
  }
  if (tpl.id === 'bounded-stat-bonus') {
    const channel = tpl.channels.find(entry => entry.output === binding.output) ?? tpl.channels[0];
    if (!channel) return undefined;
    let cap = channel.cap;
    const inner = binding.inputs[tpl.input];
    if (inner?.kind === 'formula') {
      const innerTpl = formulas.get(definitionKey(inner.formula));
      if (innerTpl?.id === 'linear-bonus' && innerTpl.cap !== undefined) {
        cap = Math.min(cap, innerTpl.cap * channel.rate);
      }
    }
    const inputLabel = bindingInputs(binding.inputs[tpl.input], entity)[0] ?? '点数';
    return {
      target: rawTarget,
      scope,
      kind: 'other',
      text: `每点${inputLabel} ${label} +${fmtNum(channel.rate * 100)}%（上限 ${fmtNum(cap * 100)}%）`,
    };
  }
  if (tpl.id === 'conditional-bonus') {
    if (target === 'target.ordinaryDamageReduction' && tpl.value < 0) {
      return {
        target: rawTarget,
        scope,
        kind: 'constant',
        unit: 'scalar',
        numericValue: -tpl.value,
        text: `敌人受伤害提升 +${fmtNum(-tpl.value * 100)}%`,
      };
    }
    return {
      target: rawTarget,
      scope,
      kind: 'constant',
      unit: 'scalar',
      numericValue: tpl.value,
      text: `${label}${formatAmount(target, tpl.value, 'scalar', isMultiplier)}`,
    };
  }
  return undefined;
}

/** Build a structured, normalized effect summary part for one EffectDefinition. */
export function describeBuffEffectPart(
  effect: EffectDefinition,
  build: Build,
  entity: BuffEntity,
  rank: RankReader,
): BuffEffectPart {
  const scope = resolveBuffRecipientScope(effect, entity.calculation.bundle);
  const rawTarget = effect.target.kind === 'port' ? effect.target.port : effect.target.attribute.id;
  const target = stripAttr(rawTarget);
  const label = buffStatLabel(target);
  const isMultiplier = isMultiplierTarget(target);
  if (effect.value.kind === 'formula') {
    const formulas = new Map(
      entity.calculation.bundle.formulas.map(entry => [definitionKey(entry.identity), entry.template]),
    );
    const tpl = formulas.get(definitionKey(effect.value.formula));
    const described = tpl && describeFormulaTemplate(
      tpl,
      effect.value,
      effect,
      rawTarget,
      target,
      label,
      scope,
      isMultiplier,
      formulas,
      build,
      entity,
      rank,
    );
    if (described) return described;
  }
  const amount = magnitude(effect.value, build, entity, rank);
  if (amount) {
    if (target === 'aimChargeInstant') {
      return { target: rawTarget, scope, kind: 'other', text: '本次免蓄力' };
    }
    if (target === 'confirmedSkillChargesRestored') {
      return { target: rawTarget, scope, kind: 'other', text: `${label} ${fmtNum(amount.value)} 次` };
    }
    if (target === 'aimChargeTimeReductionPerEnergy' || target === 'aimChargeTimeReductionMs') {
      const capSuffix = target === 'aimChargeTimeReductionPerEnergy' ? '（至多计入20点）' : '';
      return { target: rawTarget, scope, kind: 'other', text: `${label} ${fmtNum(amount.value / 1000)} 秒${capSuffix}` };
    }
    if (amount.unit === 'milliseconds' && MS_COOLDOWN_TARGETS.has(target)) {
      return { target: rawTarget, scope, kind: 'other', text: `${label} ${fmtNum(amount.value / 1000)} 秒` };
    }
    if (target === 'target.ordinaryDamageReduction' && amount.value < 0) {
      return {
        target: rawTarget,
        scope,
        kind: 'constant',
        unit: amount.unit,
        numericValue: -amount.value,
        text: `敌人受伤害提升 +${fmtNum(-amount.value * 100)}%`,
      };
    }
    const elementMatch = /^target\.resistance\.([a-z]+)$/.exec(target);
    const bonusMatch = /^(anemo|geo|electro|hydro|pyro|cryo|dendro|physical)Bonus$/.exec(target);
    return {
      target: rawTarget,
      scope,
      kind: elementMatch ? 'resistance' : bonusMatch ? 'elementBonus' : 'constant',
      ...(elementMatch ? { element: elementMatch[1] } : bonusMatch ? { element: bonusMatch[1] } : {}),
      unit: amount.unit,
      numericValue: amount.value,
      text: `${label}${formatAmount(target, amount.value, amount.unit, isMultiplier)}`,
    };
  }
  const inputs = [...new Set(bindingInputs(effect.value, entity))];
  return {
    target: rawTarget,
    scope,
    kind: 'other',
    text: inputs.length ? `${label}（按${inputs.join('、')}计算）` : label,
  };
}

export function formatMergedEffectParts(parts: readonly BuffEffectPart[]): string {
  if (!parts.length) return '';
  const resistanceGroups = new Map<number, string[]>();
  const elementBonusGroups = new Map<number, string[]>();
  const statProducts = new Map<string, { target: string; basisKey: string; rate: number }>();
  const others: string[] = [];
  const pushEl = (map: Map<number, string[]>, val: number, el: string) => {
    const list = map.get(val) ?? [];
    if (!list.includes(el)) list.push(el);
    map.set(val, list);
  };
  for (const part of parts) {
    if (part.kind === 'resistance' && part.element && part.numericValue !== undefined) {
      pushEl(resistanceGroups, part.numericValue, part.element);
    } else if (part.kind === 'elementBonus' && part.element && part.numericValue !== undefined) {
      pushEl(elementBonusGroups, part.numericValue, part.element);
    } else if (part.kind === 'statProduct' && part.basisKey && part.rateValue !== undefined) {
      const key = `${part.target}|${part.basisKey}`;
      const existing = statProducts.get(key);
      if (existing) {
        existing.rate += part.rateValue;
      } else {
        statProducts.set(key, { target: part.target, basisKey: part.basisKey, rate: part.rateValue });
      }
    } else if (!others.includes(part.text)) {
      others.push(part.text);
    }
  }
  const lines: string[] = [];
  for (const { target, basisKey, rate } of statProducts.values()) {
    const sign = rate >= 0 ? ' +' : ' -';
    lines.push(`${buffStatLabel(target)}${sign}${buffTargetLabel(basisKey)} × ${fmtNum(Math.abs(rate) * 100, 4)}%`);
  }
  for (const [val, els] of elementBonusGroups) {
    const sign = val >= 0 ? ' +' : ' -';
    lines.push(`${els.map(realElementLabel).join('、')}元素伤害加成${sign}${fmtNum(Math.abs(val) * 100)}%`);
  }
  for (const [val, els] of resistanceGroups) {
    const sign = val >= 0 ? ' +' : ' -';
    lines.push(`${els.map(realElementLabel).join('、')}抗性${sign}${fmtNum(Math.abs(val) * 100)}%`);
  }
  return [...lines, ...others].join('；');
}

export const describeBuffEffect = (
  effect: EffectDefinition,
  build: Build,
  entity: BuffEntity,
  rank: RankReader,
): string => describeBuffEffectPart(effect, build, entity, rank).text;

function collectPredicateFacts(
  binding: CalculationBinding | undefined,
  entity: BuffEntity,
): { key: string; scope: string }[] {
  if (!binding) return [];
  if (binding.kind === 'fact') return [{ key: binding.key, scope: binding.scope }];
  if (binding.kind === 'formula') {
    const tpl = entity.calculation.bundle.formulas.find(
      entry => definitionKey(entry.identity) === definitionKey(binding.formula),
    )?.template;
    if (tpl?.id === 'condition-group' && tpl.negate) return [];
    return Object.values(binding.inputs).flatMap(input => collectPredicateFacts(input, entity));
  }
  return [];
}

function collectRadianceMode(binding: CalculationBinding | undefined, entity: BuffEntity): string | undefined {
  if (!binding || binding.kind !== 'formula') return undefined;
  const tpl = entity.calculation.bundle.formulas.find(
    entry => definitionKey(entry.identity) === definitionKey(binding.formula),
  )?.template;
  if (tpl?.id === 'enum-condition') {
    const input = binding.inputs[tpl.input];
    if (input?.kind === 'fact' && input.key === 'radiance') return RADIANCE_SHORT_LABELS[tpl.equals];
  }
  if (tpl?.id === 'condition-group' && !tpl.negate) {
    for (const input of Object.values(binding.inputs)) {
      const found = collectRadianceMode(input, entity);
      if (found) return found;
    }
  }
  return undefined;
}

export function describeBuffAutoNote(
  effect: EffectDefinition,
  entity: BuffEntity,
  options: {
    castSkillName?: string;
    castCategories?: string[];
    hp?: { relation: 'gt' | 'gte' | 'lt' | 'lte' | 'eq'; threshold: number };
    resonance?: string;
    gleam?: string;
    scene?: string;
    hasStacks?: boolean;
  } = {},
): string {
  if (options.gleam) {
    const el = entity.kind === 'character-definition' ? entity.identity.element : effect.activation.elements?.[0];
    const prefix = el ? GLEAM_PREFIX_BY_ELEMENT[el] : '';
    const body = '非月兆队友施放<b>战技</b>或<b>元素爆发</b>后触发，按实时面板结算，持续20秒，不可叠加，后触发覆盖前者';
    return prefix ? `${prefix}；${body}` : body;
  }
  const clauses: string[] = [];
  if (effect.trigger.kind === 'event') {
    const primary = buffEventSelectors(effect.trigger.selector)[0];
    let triggerClause: string;
    if (options.castSkillName) {
      triggerClause = `施放<b>${options.castSkillName}</b>后触发`;
    } else if (options.castCategories?.length) {
      triggerClause = `施放<b>${options.castCategories.join('或')}</b>后触发`;
    } else if (primary?.kinds.includes('reaction')) {
      triggerClause = primary.reactionIds?.length
        ? `触发${primary.reactionIds.slice(0, 3).map(damageFamilyLabel).join('、')}等反应后生效`
        : '触发元素反应后生效';
    } else if (primary?.kinds.includes('state-change')) {
      triggerClause = STATE_CHANGE_NOTES[primary.observation?.key ?? ''] ?? '触发特定战斗状态后生效';
    } else if (primary?.kinds.includes('hit')) {
      triggerClause = primary.categories?.length
        ? `${primary.categories.slice(0, 2).map(c => CATEGORY_LABELS[c] ?? c).join('或')}命中后生效`
        : '攻击命中敌人后生效';
    } else if (primary?.kinds.includes('action')) {
      triggerClause = primary.categories?.length
        ? `施放${primary.categories.map(c => CATEGORY_LABELS[c] ?? c).join('或')}后生效`
        : '施放技能后生效';
    } else {
      triggerClause = '满足触发条件后生效';
    }
    if (effect.lifetime.kind === 'interval') {
      const sec = effect.lifetime.durationMs / 1000;
      const secText = Number.isInteger(sec) ? String(sec) : sec.toFixed(1).replace(/\.0$/, '');
      triggerClause += `，持续 ${secText} 秒`;
    }
    clauses.push(triggerClause);
  }
  const { appliesTo: applies } = effect;
  const scopeParts = [
    applies.families?.length && applies.families.length <= 4
      ? applies.families.map(damageFamilyLabel).join('、')
      : '',
    applies.elements?.length && applies.elements.length < 7
      ? applies.elements.map(realElementLabel).join('、') + '元素'
      : '',
    applies.categories?.length && applies.categories.length < 5
      ? applies.categories.map(c => CATEGORY_LABELS[c] ?? c).join('、')
      : '',
  ].filter(Boolean);
  if (scopeParts.length) clauses.push(`仅作用于<b>${scopeParts.join('')}</b>伤害`);
  if (options.hp) {
    const hpPct = Number((options.hp.threshold * 100).toFixed(1).replace(/\.0$/, ''));
    clauses.push(`生命值${RELATION_LABELS[options.hp.relation]} <b>${hpPct}%</b> 时生效`);
  }
  const radiance = collectRadianceMode(effect.predicate, entity);
  if (radiance) clauses.push(`处于<b>辉映${radiance}</b>状态时生效`);
  const facts = collectPredicateFacts(effect.predicate, entity);
  const auras = [...new Set(facts.map(f => AURA_SHORT_LABELS[f.key]).filter(Boolean))];
  if (auras.length) clauses.push(`目标处于<b>${auras.join('或')}</b>状态时生效`);
  if (facts.some(f => f.key === 'shielded')) {
    clauses.push('处于<b>护盾庇护</b>下时生效');
  } else if (facts.some(f => f.key === 'onField')) {
    clauses.push('仅对<b>场上角色</b>生效');
  } else if (effect.recipient.role === 'team') {
    clauses.push(effect.recipient.excludeOwner ? '对<b>队友</b>生效' : '对<b>全队</b>生效');
  }
  if (!clauses.length) {
    const condFact = facts.find(
      f => !['onField', 'hpRatio', 'shielded', 'radiance'].includes(f.key) && !f.key.startsWith('aura.'),
    );
    const rawLabel = condFact ? entity.metadata.facts?.[condFact.key]?.label ?? buffFactNames[condFact.key] : undefined;
    const clean = rawLabel?.replace(/（[^）]*）/g, '').trim();
    if (clean && clean.length <= 24) clauses.push(`${clean}时生效`);
  }
  if (!clauses.length) {
    if (options.scene) clauses.push('当前战斗场景生效效果');
    else if (options.resonance) clauses.push('元素共鸣常驻生效');
    else if (options.gleam) clauses.push('满辉队伍状态激活时生效');
    else if (options.hasStacks) clauses.push('随当前层数提供增益');
    else if (entity.kind === 'weapon-definition') clauses.push('装备武器常驻生效');
    else if (entity.kind === 'artifact-set-definition') clauses.push('装备套装常驻生效');
    else clauses.push('角色常驻生效');
  }
  return clauses.slice(0, 2).join('，');
}

export function buildGrantPresentation(
  grant: ReturnType<typeof grantedBuildEffects>[number] & { build: Build },
  rank: RankReader,
  options: {
    matchedCastSkills?: readonly { name: string }[];
    castCategoryLabels?: readonly string[];
    hp?: CalculatorBuff['controls']['hp'];
    hasStacks?: boolean;
  } = {},
) {
  const { build, entity, effect, passive, constellation, talent, set, resonance, gleam, field, scene } = grant;
  const { character } = build;
  const portrait = character.derivedFrom?.id ?? character.id;
  const isSuperconductField = field && effect.identity.id === 'reaction.superconduct.physical-resistance';
  const source = scene
    ? '场景效果'
    : field
      ? (isSuperconductField ? '超导' : '星超导')
      : resonance
        ? '元素共鸣'
        : character.identity.name;
  const entityFallback = entity.kind === 'character-definition'
    ? source
    : `${entity.name}${set ? ` ${set.pieces}件套` : ''}`;
  const name = scene?.name
    ?? field
    ?? resonance
    ?? gleam
    ?? passive?.name
    ?? constellation?.name
    ?? talent?.name
    ?? entityFallback;
  const category: NonNullable<CalculatorBuff['category']> = scene || field
    ? 'scene'
    : resonance
      ? 'resonance'
      : gleam
        ? 'gleam'
        : entity.kind === 'weapon-definition'
          ? 'weapon'
          : entity.kind === 'artifact-set-definition'
            ? 'artifact'
            : 'character';
  const originTag = scene
    ? '场景'
    : field
      ? (isSuperconductField ? '反应' : '领域')
      : resonance
        ? '共鸣'
        : gleam
          ? '满辉'
          : entity.kind === 'weapon-definition'
            ? '武器'
            : (entity.kind === 'artifact-set-definition' || set)
              ? '圣遗物'
              : constellation
                ? '命座'
                : passive
                  ? '天赋'
                  : talent
                    ? TALENT_ORIGIN_TAGS[talent.category]
                    : undefined;
  const resElement = resonance
    ? /^resonance\.(pyro|hydro|cryo|dendro|geo|anemo|electro)\b/.exec(effect.buff?.id ?? effect.identity.id)?.[1]
    : undefined;
  let icon: CalculatorBuff['icon'];
  if (scene) {
    icon = { kind: 'buffs', id: 'crystal-link-crashdamage' };
  } else if (field) {
    icon = { kind: 'elements', id: 'cryo' };
  } else if (resonance) {
    icon = resElement ? { kind: 'elements', id: resElement } : { kind: 'buffs', id: 'crystal-link-all' };
  } else if (gleam) {
    icon = { kind: 'buffs', id: 'crystal-link-all' };
  } else if (entity.kind === 'weapon-definition') {
    icon = { kind: 'weapons', id: entity.id };
  } else if (entity.kind === 'artifact-set-definition') {
    icon = { kind: 'artifacts', id: entity.id };
  } else if (constellation) {
    icon = { kind: 'constellations', id: `${portrait}-c${constellation.rank}` };
  } else if (passive) {
    icon = { kind: 'skills', id: `${portrait}-passive${character.passives.indexOf(passive) + 1}` };
  } else if (talent) {
    icon = { kind: 'skills', id: `${portrait}-combat${TALENT_COMBAT_INDEX[talent.category]}` };
  } else {
    icon = { kind: 'characters', id: portrait };
  }
  const effectPart = describeBuffEffectPart(effect, build, entity, rank);
  const matchedCastSkills = options.matchedCastSkills ?? [];
  const autoNoteBase = describeBuffAutoNote(effect, entity, {
    castSkillName: matchedCastSkills.length === 1 ? matchedCastSkills[0].name : undefined,
    castCategories: matchedCastSkills.length > 1 ? [...(options.castCategoryLabels ?? [])] : undefined,
    hp: options.hp,
    resonance,
    gleam,
    scene: scene?.name,
    hasStacks: Boolean(options.hasStacks),
  });
  const formulaHint = gleam ? undefined : effectPart.autoScale?.formulaHint;
  const autoNote = formulaHint && !autoNoteBase.includes(formulaHint)
    ? (autoNoteBase ? `${formulaHint}；${autoNoteBase}` : formulaHint)
    : autoNoteBase;
  return {
    source,
    name,
    category,
    originTag,
    recipientScope: resolveBuffRecipientScope(effect, entity.calculation.bundle),
    icon,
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
      : castContext.castCategoryLabels.join('或');
    const suffix = lifetime.kind === 'interval' ? `持续${lifetime.durationMs / 1000}秒` : '生效';
    return `施放${triggerLabel}后${suffix}`;
  }
  if (item.kind === 'triggerable-confirm' && lifetime.kind === 'interval') {
    return `确认命中前已触发，持续${lifetime.durationMs / 1000}秒`;
  }
  if (item.kind === 'active-instance' && item.endMs !== undefined) {
    return `剩余${(item.endMs - timeMs) / 1000}秒`;
  }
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
  for (const evaluated of batch.grants) {
    const { grant, controls, castContext, items } = evaluated;
    if (!items.length) continue;
    const presentation = buildGrantPresentation(grant, batch.rank, {
      matchedCastSkills: castContext.matchedCastSkills,
      castCategoryLabels: castContext.castCategoryLabels,
      hp: controls.hp,
      hasStacks: Boolean(controls.stacks),
    });
    const modifierSpec = {
      id: grant.effect.identity.id,
      target: grant.target,
      requirements: [...controls.requirements],
      part: presentation.effectPart,
    };
    for (const item of items) {
      const note = formatChoiceNote(evaluated, item, batch.timeMs);
      choices.push({
        ...item.entry,
        name: presentation.name,
        alias: grant.card?.alias,
        code: grant.card?.code,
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
  return mergeEvaluationChoices(choices, (previous, choice) => {
    if (choice.modifierSpecs?.length) {
      previous.modifierSpecs = [...(previous.modifierSpecs ?? []), ...choice.modifierSpecs];
    }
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
}
