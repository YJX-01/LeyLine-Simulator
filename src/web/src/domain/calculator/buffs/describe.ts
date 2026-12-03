import { createTalentRankReader, definitionKey, talentParameterAt, type Build, type CalculationBinding, type EffectDefinition } from '@leyline/schema';
import { staticRankSatisfied } from '../conditions';
import { realElementLabel } from '../../shared/workbench-labels';
import { resolveBuffRecipientScope } from './controls';
import { buffFactNames, buffStatLabel, buffTargetLabel } from './labels';
import type { BuffAutoScale, BuffEntity, BuffEffectPart } from './types';

const panelAutoScaleKeys = new Set<BuffAutoScale['statKey']>([
  'attack',
  'whiteAttack',
  'hp',
  'whiteHp',
  'defense',
  'whiteDefense',
  'elementalMastery',
  'energyRecharge',
]);

const flatProductTargets = new Set([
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

function panelStatKey(raw: string): BuffAutoScale['statKey'] | undefined {
  const clean = raw.replace(/^attribute\./, '');
  return panelAutoScaleKeys.has(clean as BuffAutoScale['statKey']) ? (clean as BuffAutoScale['statKey']) : undefined;
}

function isFlatProductTarget(target: string): boolean {
  const clean = target.replace(/^attribute\./, '');
  return flatProductTargets.has(clean) || clean.endsWith('.baseDamageBonus') || clean.endsWith('.flatBaseBonus');
}

function magnitude(
  binding: CalculationBinding | undefined,
  build: Build,
  entity: BuffEntity,
  rank: ReturnType<typeof createTalentRankReader>,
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

function cleanFactLabel(raw: string): string {
  return raw.replace(/（[^）]*）/g, '').trim();
}

function bindingInputs(binding: CalculationBinding, entity: BuffEntity): string[] {
  if (binding.kind === 'attribute' || binding.kind === 'team-attribute') return [buffTargetLabel(binding.key.id)];
  if (binding.kind === 'fact') {
    const raw = entity.metadata.facts?.[binding.key]?.label ?? buffFactNames[binding.key] ?? binding.key;
    return [cleanFactLabel(raw)];
  }
  if (binding.kind === 'team-count') {
    if (binding.elements === 'owner') return [(binding.match === 'include' ? '同元素' : '异元素') + '队员人数' + (binding.excludeOwner ? '（除装备者外）' : '')];
    return [(binding.match === 'exclude' ? '非' : '') + binding.elements.map(realElementLabel).join('、') + (binding.distinctElements ? '元素种数' : '元素队员人数')];
  }
  if (binding.kind === 'team-region') return [(binding.match === 'exclude' ? '非' : '') + binding.region + '队员人数'];
  return binding.kind === 'formula' ? Object.values(binding.inputs).flatMap(input => bindingInputs(input, entity)) : [];
}

/** Collect source-event attribute keys captured when an effect triggers. */
export function sourceAttributes(binding: CalculationBinding): string[] {
  if (binding.kind === 'attribute' && binding.at.kind === 'source-event') return [binding.key.id];
  return binding.kind === 'formula' ? Object.values(binding.inputs).flatMap(sourceAttributes) : [];
}

const fmtNum = (value: number, maximumFractionDigits = 3) =>
  value.toLocaleString('zh-CN', { useGrouping: false, maximumFractionDigits });

const isScalarPercent = (target: string, unit: string) =>
  unit === 'scalar' && !['actorEndureDelta', 'lohenWillLimit'].includes(target);

const isMultiplierTarget = (target: string) =>
  target.endsWith('baseMultiplier') || target.endsWith('elevationFactor')
  || target === 'lohenWillGainMultiplier' || target === 'incomingPoiseDamageMultiplier';

function formatAmount(target: string, amount: number, unit: string, isMultiplier: boolean): string {
  if (isMultiplier) return ' ×' + fmtNum(amount);
  const sign = amount >= 0 ? ' +' : ' -';
  const abs = Math.abs(amount);
  return sign + (isScalarPercent(target, unit) ? fmtNum(abs * 100) + '%' : fmtNum(abs));
}

/** Format a single stat/attribute modifier amount using the same rules as buff descriptions. */
export function formatBuffTargetAmount(rawTarget: string, amount: number, unit: string): string {
  const target = rawTarget.replace(/^attribute\./, '');
  return `${buffStatLabel(target)}${formatAmount(target, amount, unit, isMultiplierTarget(target))}`;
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
  const rateText = (scaledRate >= 0 ? '+' : '-') + (isPct ? fmtNum(Math.abs(scaledRate) * 100, 3) + '%' : fmtNum(Math.abs(scaledRate), 3));
  const thresholdText = threshold && threshold > 0
    ? `超过 ${isInputPct ? fmtNum(threshold * 100) + '%' : fmtNum(threshold)} 的`
    : '';
  const perText = isInputPct
    ? `每 ${fmtNum(displayPer * 100)}% ${thresholdText}${unitLabel}`
    : displayPer === 1
      ? `每点${thresholdText}${unitLabel}`
      : `每 ${fmtNum(displayPer)} 点${thresholdText}${unitLabel}`;
  const capText = cap !== undefined
    ? `，上限 ${isMultiplier ? '×' + fmtNum(cap) : isPct ? fmtNum(cap * 100, 3) + '%' : fmtNum(cap)}`
    : '';
  return `${perText} ${rateText}${capText}`;
}

function resolvedLinearCap(
  template: Extract<BuffEntity['calculation']['bundle']['formulas'][number]['template'], { id: 'linear-bonus' }>,
  inputs: Record<string, CalculationBinding>,
  build: Build,
  entity: BuffEntity,
): number | undefined {
  let cap = template.cap;
  if (cap !== undefined && template.capIncreases) {
    for (const increase of template.capIncreases) {
      const bound = inputs[increase.input];
      if (bound?.kind === 'actor-state' && bound.property === 'constellation' && build.constellation >= 1) {
        cap += increase.amount;
      } else if (bound?.kind === 'constant' && bound.value.kind === 'boolean' && bound.value.value) {
        cap += increase.amount;
      } else if (bound?.kind === 'formula' && staticRankSatisfied(bound, entity.calculation.bundle, {
        constellation: build.constellation,
        ascension: build.ascension,
      })) {
        cap += increase.amount;
      }
    }
  }
  if (cap === undefined && template.inputUnit === 'count' && template.maxInput !== undefined && template.threshold === 0) {
    cap = template.offset + template.rate * template.maxInput;
  }
  return cap;
}

/** Build a structured, normalized effect summary part for one EffectDefinition. */
export function describeBuffEffectPart(
  effect: EffectDefinition,
  build: Build,
  entity: BuffEntity,
  rank: ReturnType<typeof createTalentRankReader>,
): BuffEffectPart {
  const scope = resolveBuffRecipientScope(effect, entity.calculation.bundle);
  const rawTarget = effect.target.kind === 'port' ? effect.target.port : effect.target.attribute.id;
  const target = rawTarget.replace(/^attribute\./, '');
  let label = buffStatLabel(target);
  const binding = effect.value;
  const formulas = new Map(entity.calculation.bundle.formulas.map(entry => [definitionKey(entry.identity), entry.template]));
  const isMultiplier = isMultiplierTarget(target);

  const elementMatch = /^target\.resistance\.([a-z]+)$/.exec(target);
  const bonusElementMatch = /^(anemo|geo|electro|hydro|pyro|cryo|dendro|physical)Bonus$/.exec(target);

  if (binding.kind === 'formula') {
    const tpl = formulas.get(definitionKey(binding.formula));
    if (tpl?.id === 'stat-product') {
      const rate = magnitude(binding.inputs.rate, build, entity, rank);
      const basis = binding.inputs.basis;
      if (rate?.unit === 'scalar' && (basis?.kind === 'attribute' || basis?.kind === 'fact')) {
        const basisKey = basis.kind === 'attribute' ? basis.key.id.replace(/^attribute\./, '') : basis.key;
        const basisLabel = bindingInputs(basis, entity)[0];
        const sign = rate.value >= 0 ? ' +' : ' -';
        const statKey = panelStatKey(basisKey);
        return {
          target: rawTarget,
          scope,
          kind: 'statProduct',
          basisKey,
          rateValue: rate.value,
          text: `${label}${sign}${basisLabel} × ${fmtNum(Math.abs(rate.value) * 100, 4)}%`,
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
          const cap = innerTpl.cap !== undefined ? rate.value * innerTpl.cap : innerTpl.maxInput !== undefined ? rate.value * innerTpl.maxInput * innerTpl.rate : undefined;
          const sign = perStep >= 0 ? '+' : '-';
          const capText = cap !== undefined ? `（上限 ${fmtNum(Math.abs(cap) * 100)}%）` : '';
          return {
            target: rawTarget,
            scope,
            kind: 'linearCount',
            rateValue: perStep,
            capValue: cap,
            text: `每层 ${label} ${sign}${fmtNum(Math.abs(perStep) * 100)}%${capText}`,
          };
        }
      }
    }

    if (tpl?.id === 'linear-bonus') {
      if (tpl.inputUnit === 'count') {
        let rate = tpl.rate;
        let cap = resolvedLinearCap(tpl, binding.inputs, build, entity);
        if (target === 'target.ordinaryDamageReduction' && rate < 0) {
          label = '敌人受伤害提升';
          rate = -rate;
          if (cap !== undefined) cap = -cap;
        }
        const inputBinding = binding.inputs[tpl.input];
        let stepPrefix = '每层';
        if (inputBinding?.kind === 'team-count') {
          const inputLabel = bindingInputs(inputBinding, entity)[0] ?? '';
          stepPrefix = inputLabel.endsWith('种数')
            ? `每种${inputLabel.replace(/种数$/, '')}`
            : `每名${inputLabel.replace(/队员人数/, '队员')}`;
        }
        const pct = tpl.outputUnit === 'scalar' && !isMultiplier;
        const sign = rate >= 0 ? '+' : '-';
        const rateStr = pct ? `${fmtNum(Math.abs(rate) * 100)}%` : fmtNum(Math.abs(rate));
        const capStr = cap !== undefined
          ? `（上限 ${isMultiplier ? '×' + fmtNum(cap) : pct ? fmtNum(Math.abs(cap) * 100) + '%' : fmtNum(Math.abs(cap))}）`
          : '';
        return {
          target: rawTarget,
          scope,
          kind: 'linearCount',
          rateValue: rate,
          maxCount: tpl.maxInput,
          capValue: cap,
          text: `${stepPrefix} ${label} ${sign}${rateStr}${capStr}`,
        };
      }
      const inputBinding = binding.inputs[tpl.input];
      const unitName = inputBinding?.kind === 'attribute'
        ? inputBinding.key.id.replace(/^attribute\./, '')
        : inputBinding?.kind === 'fact'
          ? inputBinding.key
          : tpl.inputUnit;
      const statKey = panelStatKey(unitName);
      if (inputBinding?.kind === 'talent-parameter' && !statKey && tpl.cap === undefined && tpl.capInput === undefined) {
        const val = magnitude(inputBinding, build, entity, rank);
        if (val) {
          return {
            target: rawTarget,
            scope,
            kind: 'other',
            text: `${label}${formatAmount(target, tpl.offset + tpl.rate * val.value, tpl.outputUnit, isMultiplier)}`,
          };
        }
      }
      const factUnit = !statKey && inputBinding?.kind === 'fact' && inputBinding.type.kind === 'quantity' ? inputBinding.type.unit : unitName;
      const customLabel = !statKey && inputBinding?.kind === 'fact' ? bindingInputs(inputBinding, entity)[0] : undefined;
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
      if (isMultiplier && tpl.offset === 1 && tpl.cap !== undefined) {
        return {
          target: rawTarget,
          scope,
          kind: 'other',
          text: `${label} ×1~${fmtNum(tpl.cap)}（${summary}）`,
        };
      }
      return {
        target: rawTarget,
        scope,
        kind: 'other',
        text: `${label} ${summary}`,
      };
    }

    if (tpl?.id === 'capped-conversion') {
      const rate = magnitude(binding.inputs.rate, build, entity, rank);
      const cap = magnitude(binding.inputs.cap, build, entity, rank);
      const basis = binding.inputs.basis;
      const unitName = basis?.kind === 'attribute'
        ? basis.key.id.replace(/^attribute\./, '')
        : basis?.kind === 'fact'
          ? basis.key
          : tpl.from;
      if (rate) {
        const statKey = panelStatKey(unitName);
        const factUnit = !statKey && basis?.kind === 'fact' && basis.type.kind === 'quantity' ? basis.type.unit : unitName;
        const customLabel = !statKey && basis?.kind === 'fact' ? bindingInputs(basis, entity)[0] : undefined;
        const summary = formatScaledUnit(factUnit, tpl.per, rate.value, tpl.to, tpl.threshold, cap?.value, isMultiplier, customLabel);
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
        return {
          target: rawTarget,
          scope,
          kind: 'other',
          text: `${label} ${summary}`,
        };
      }
    }

    if (tpl?.id === 'attribute-conversion') {
      const rate = magnitude(binding.inputs[tpl.rate], build, entity, rank);
      const basis = binding.inputs[tpl.attribute];
      const basisKey = basis?.kind === 'attribute'
        ? basis.key.id.replace(/^attribute\./, '')
        : basis?.kind === 'fact'
          ? basis.key
          : tpl.stat;
      const basisLabel = basis ? bindingInputs(basis, entity)[0] : buffTargetLabel(tpl.stat);
      if (rate && (rate.unit === 'scalar' || rate.unit === tpl.target)) {
        const sign = rate.value >= 0 ? ' +' : ' -';
        const statKey = panelStatKey(basisKey);
        const cond = tpl.conditionalRate;
        const condInput = cond ? binding.inputs[cond.input] : undefined;
        const extraRate = cond ? magnitude(binding.inputs[cond.rate], build, entity, rank) : undefined;
        const hasCond = Boolean(
          cond && extraRate && (extraRate.unit === 'scalar' || extraRate.unit === tpl.target),
        );
        const condFactKey = condInput?.kind === 'fact' ? condInput.key : undefined;
        const condPct = cond ? fmtNum(cond.threshold * 100) : '';
        const condSuffix = hasCond && cond
          ? condFactKey === 'hpRatio' && cond.relation === 'lt'
            ? `（生命低于 ${condPct}% 额外 +${fmtNum(Math.abs(extraRate!.value) * 100, 4)}%）`
            : `（条件额外 +${fmtNum(Math.abs(extraRate!.value) * 100, 4)}%）`
          : '';
        const baseHint = `按${basisLabel}的 ${fmtNum(Math.abs(rate.value) * 100, 4)}% 提升${label}`;
        const condHint = hasCond && cond && condFactKey === 'hpRatio' && cond.relation === 'lt'
          ? `，生命低于 ${condPct}% 时额外提升 ${fmtNum(Math.abs(extraRate!.value) * 100, 4)}%`
          : '';
        return {
          target: rawTarget,
          scope,
          kind: 'other',
          text: `${label}${sign}${basisLabel} × ${fmtNum(Math.abs(rate.value) * 100, 4)}%${condSuffix}`,
          ...(statKey
            ? {
                autoScale: {
                  kind: 'product',
                  statKey,
                  statLabel: basisLabel,
                  rate: rate.value,
                  outputUnit: tpl.target === 'scalar' && !isFlatProductTarget(target) ? 'scalar' : target,
                  isMultiplier,
                  formulaHint: `${baseHint}${condHint}`,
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
    }

    if (tpl?.id === 'bounded-stat-bonus') {
      const outputId = binding.kind === 'formula' ? binding.output : '';
      const channel = tpl.channels.find(entry => entry.output === outputId) ?? tpl.channels[0];
      if (channel) {
        let cap = channel.cap;
        const inner = binding.inputs[tpl.input];
        if (inner?.kind === 'formula') {
          const innerTpl = formulas.get(definitionKey(inner.formula));
          if (innerTpl?.id === 'linear-bonus' && innerTpl.cap !== undefined) {
            cap = Math.min(cap, innerTpl.cap * channel.rate);
          }
        }
        const rawInput = bindingInputs(binding.inputs[tpl.input], entity)[0] ?? '点数';
        return {
          target: rawTarget,
          scope,
          kind: 'other',
          text: `每点${rawInput} ${label} +${fmtNum(channel.rate * 100)}%（上限 ${fmtNum(cap * 100)}%）`,
        };
      }
    }

    if (tpl?.id === 'conditional-bonus') {
      const val = tpl.value;
      if (target === 'target.ordinaryDamageReduction' && val < 0) {
        label = '敌人受伤害提升';
        return { target: rawTarget, scope, kind: 'constant', unit: 'scalar', numericValue: -val, text: `${label} +${fmtNum(-val * 100)}%` };
      }
      return {
        target: rawTarget,
        scope,
        kind: 'constant',
        unit: 'scalar',
        numericValue: val,
        text: `${label}${formatAmount(target, val, 'scalar', isMultiplier)}`,
      };
    }
  }

  const amount = magnitude(binding, build, entity, rank);
  if (amount && target === 'aimChargeInstant') return { target: rawTarget, scope, kind: 'other', text: '本次免蓄力' };
  if (amount && target === 'confirmedSkillChargesRestored') return { target: rawTarget, scope, kind: 'other', text: `${label} ${fmtNum(amount.value)} 次` };
  if (amount && (target === 'aimChargeTimeReductionPerEnergy' || target === 'aimChargeTimeReductionMs')) {
    return {
      target: rawTarget,
      scope,
      kind: 'other',
      text: `${label} ${fmtNum(amount.value / 1000)} 秒${target === 'aimChargeTimeReductionPerEnergy' ? '（至多计入20点）' : ''}`,
    };
  }
  if (amount?.unit === 'milliseconds' && ['elementalSkillCooldownReductionMs', 'elementalBurstCooldownReductionMs',
    'currentCastSkillCooldownReductionMs', 'northernSpearArrayBaseCooldownOverrideMs', 'passionOverloadCooldownAfterPassivesMs'].includes(target)) {
    return { target: rawTarget, scope, kind: 'other', text: `${label} ${fmtNum(amount.value / 1000)} 秒` };
  }

  if (amount) {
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
    const text = `${label}${formatAmount(target, amount.value, amount.unit, isMultiplier)}`;
    return {
      target: rawTarget,
      scope,
      kind: elementMatch ? 'resistance' : bonusElementMatch ? 'elementBonus' : 'constant',
      ...(elementMatch ? { element: elementMatch[1] } : bonusElementMatch ? { element: bonusElementMatch[1] } : {}),
      unit: amount.unit,
      numericValue: amount.value,
      text,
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

/** Merge multiple EffectParts from the same buff card (e.g., same-value resistances or additive stat products). */
export function formatMergedEffectParts(parts: readonly BuffEffectPart[]): string {
  if (!parts.length) return '';
  const resistanceGroups = new Map<number, { elements: string[] }>();
  const elementBonusGroups = new Map<number, { elements: string[] }>();
  const statProducts = new Map<string, { target: string; basisKey: string; rate: number }>();
  const others: string[] = [];

  for (const part of parts) {
    if (part.kind === 'resistance' && part.element && part.numericValue !== undefined) {
      const group = resistanceGroups.get(part.numericValue) ?? { elements: [] };
      if (!group.elements.includes(part.element)) group.elements.push(part.element);
      resistanceGroups.set(part.numericValue, group);
      continue;
    }
    if (part.kind === 'elementBonus' && part.element && part.numericValue !== undefined) {
      const group = elementBonusGroups.get(part.numericValue) ?? { elements: [] };
      if (!group.elements.includes(part.element)) group.elements.push(part.element);
      elementBonusGroups.set(part.numericValue, group);
      continue;
    }
    if (part.kind === 'statProduct' && part.basisKey && part.rateValue !== undefined) {
      const key = `${part.target}|${part.basisKey}`;
      const existing = statProducts.get(key);
      if (existing) existing.rate += part.rateValue;
      else statProducts.set(key, { target: part.target, basisKey: part.basisKey, rate: part.rateValue });
      continue;
    }
    if (!others.includes(part.text)) others.push(part.text);
  }

  const lines: string[] = [];
  for (const { target, basisKey, rate } of statProducts.values()) {
    const label = buffStatLabel(target);
    const basisLabel = buffTargetLabel(basisKey);
    const sign = rate >= 0 ? ' +' : ' -';
    lines.push(`${label}${sign}${basisLabel} × ${fmtNum(Math.abs(rate) * 100, 4)}%`);
  }
  for (const [value, { elements }] of elementBonusGroups) {
    const sign = value >= 0 ? ' +' : ' -';
    lines.push(`${elements.map(realElementLabel).join('、')}元素伤害加成${sign}${fmtNum(Math.abs(value) * 100)}%`);
  }
  for (const [value, { elements }] of resistanceGroups) {
    const sign = value >= 0 ? ' +' : ' -';
    lines.push(`${elements.map(realElementLabel).join('、')}抗性${sign}${fmtNum(Math.abs(value) * 100)}%`);
  }
  lines.push(...others);
  return lines.join('；');
}

/** Format a human-readable Chinese effect summary for a calculator buff card. */
export function describeBuffEffect(
  effect: EffectDefinition,
  build: Build,
  entity: BuffEntity,
  rank: ReturnType<typeof createTalentRankReader>,
): string {
  return describeBuffEffectPart(effect, build, entity, rank).text;
}
