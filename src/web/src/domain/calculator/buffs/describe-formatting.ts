import { createTalentRankReader, definitionKey, talentParameterAt, type Build, type CalculationBinding } from '@leyline/schema';
import { staticRankSatisfied } from '../hits';
import { realElementLabel } from '../../shared/workbench-labels';
import { buffFactNames, buffStatLabel, buffTargetLabel } from './labels';
import type { BuffAutoScale, BuffEntity } from './types';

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

export function panelStatKey(raw: string): BuffAutoScale['statKey'] | undefined {
  const clean = raw.replace(/^attribute\./, '');
  return panelAutoScaleKeys.has(clean as BuffAutoScale['statKey']) ? (clean as BuffAutoScale['statKey']) : undefined;
}

export function isFlatProductTarget(target: string): boolean {
  const clean = target.replace(/^attribute\./, '');
  return flatProductTargets.has(clean) || clean.endsWith('.baseDamageBonus') || clean.endsWith('.flatBaseBonus');
}

export function magnitude(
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

export function bindingInputs(binding: CalculationBinding, entity: BuffEntity): string[] {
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

export const fmtNum = (value: number, maximumFractionDigits = 3) =>
  value.toLocaleString('zh-CN', { useGrouping: false, maximumFractionDigits });

const isScalarPercent = (target: string, unit: string) =>
  unit === 'scalar' && !['actorEndureDelta', 'lohenWillLimit'].includes(target);

export const isMultiplierTarget = (target: string) =>
  target.endsWith('baseMultiplier') || target.endsWith('elevationFactor')
  || target === 'lohenWillGainMultiplier' || target === 'incomingPoiseDamageMultiplier';

export function formatAmount(target: string, amount: number, unit: string, isMultiplier: boolean): string {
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

export function formatScaledUnit(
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

export function resolvedLinearCap(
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
