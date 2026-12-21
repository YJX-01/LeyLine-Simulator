import { createTalentRankReader, definitionKey, type Build, type EffectDefinition } from '@leyline/schema';
import { realElementLabel } from '../../shared/workbench-labels';
import { resolveBuffRecipientScope } from './controls';
import {
  bindingInputs,
  fmtNum,
  formatAmount,
  formatBuffTargetAmount,
  formatScaledUnit,
  isFlatProductTarget,
  isMultiplierTarget,
  magnitude,
  panelStatKey,
  resolvedLinearCap,
  sourceAttributes,
} from './describe-formatting';
import { buffStatLabel, buffTargetLabel } from './labels';
import type { BuffEntity, BuffEffectPart } from './types';

export { formatBuffTargetAmount, sourceAttributes };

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

    if (tpl?.id === 'count-coefficient') {
      const table = entity.calculation.bundle.tables.find(entry => definitionKey(entry.identity) === definitionKey(tpl.table));
      const nums: number[] = table?.kind === 'integer'
        ? table.values.flatMap(entry => entry?.kind === 'quantity' ? [entry.value] : [])
        : [];
      if (nums.length) {
        const minVal = Math.min(...nums);
        const maxVal = Math.max(...nums);
        const coeffTarget = target.endsWith('.coefficient') || isMultiplier;
        const formatBoundPct = (v: number, includePlus: boolean) =>
          v < 0 ? `-${fmtNum(-v * 100)}%` : `${includePlus && v > 0 ? '+' : ''}${fmtNum(v * 100)}%`;
        const rangeText = coeffTarget
          ? ` ×${fmtNum(minVal)}～${fmtNum(maxVal)}`
          : minVal < 0 && maxVal <= 0
            ? ` ${formatBoundPct(minVal, false)}～${formatBoundPct(maxVal, false)}`
            : ` ${formatBoundPct(minVal, true)}～${fmtNum(maxVal * 100)}%`;
        const displayLabel = target === 'damageBonus' && effect.appliesTo.elements?.length
          ? `${effect.appliesTo.elements.map(realElementLabel).join('/')}伤`
          : label;
        return {
          target: rawTarget,
          scope,
          kind: 'other',
          text: `${displayLabel}${rangeText}`,
        };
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
