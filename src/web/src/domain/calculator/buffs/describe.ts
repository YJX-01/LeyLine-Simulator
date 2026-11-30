import { createTalentRankReader, definitionKey, talentParameterAt, type Build, type CalculationBinding, type EffectDefinition } from '@leyline/schema';
import { realElementLabel } from '../../shared/workbench-labels';
import { buffFactNames, buffTargetLabel } from './labels';
import type { BuffEntity } from './types';

function magnitude(binding: CalculationBinding, build: Build, entity: BuffEntity, rank: ReturnType<typeof createTalentRankReader>) {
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
  }
}

function bindingInputs(binding: CalculationBinding, entity: BuffEntity): string[] {
  if (binding.kind === 'attribute') return [buffTargetLabel(binding.key.id)];
  if (binding.kind === 'fact') return [entity.metadata.facts?.[binding.key]?.label ?? buffFactNames[binding.key] ?? binding.key];
  if (binding.kind === 'team-count') {
    if (binding.elements === 'owner') return [(binding.match === 'include' ? '同元素' : '异元素') + '队员人数' + (binding.excludeOwner ? '（除装备者外）' : '（含装备者）')];
    return [(binding.match === 'exclude' ? '非' : '') + binding.elements.map(realElementLabel).join('、') + (binding.distinctElements ? '的元素种数' : '元素队员人数')];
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

/** Format a human-readable Chinese effect summary for a calculator buff card. */
export function describeBuffEffect(
  effect: EffectDefinition,
  build: Build,
  entity: BuffEntity,
  rank: ReturnType<typeof createTalentRankReader>,
): string {
  const target = effect.target.kind === 'port' ? effect.target.port : effect.target.attribute.id.replace(/^attribute\./, '');
  const label = buffTargetLabel(target);
  const binding = effect.value;
  const amount = magnitude(binding, build, entity, rank);
  if (binding.kind === 'formula' && binding.inputs.basis && binding.inputs.rate
    && entity.calculation.bundle.formulas.find(f => definitionKey(f.identity) === definitionKey(binding.formula))?.template.id === 'stat-product') {
    const rate = magnitude(binding.inputs.rate, build, entity, rank);
    const basis = binding.inputs.basis;
    if (rate?.unit === 'scalar' && (basis.kind === 'attribute' || basis.kind === 'fact')) {
      return (effect.recipient.role === 'team' ? '队伍' : '') + label + ' +' + bindingInputs(basis, entity)[0]
        + ' × ' + fmtNum(rate.value * 100, 4) + '%';
    }
  }
  if (amount && target === 'aimChargeInstant') return '本次免蓄力';
  if (amount && target === 'confirmedSkillChargesRestored') return label + ' ' + fmtNum(amount.value) + ' 次';
  if (amount && (target === 'aimChargeTimeReductionPerEnergy' || target === 'aimChargeTimeReductionMs')) {
    return label + ' ' + fmtNum(amount.value / 1000) + ' 秒'
      + (target === 'aimChargeTimeReductionPerEnergy' ? '（最多计入20点，蓄力时间最低0.3秒）' : '');
  }
  if (amount?.unit === 'milliseconds' && ['elementalSkillCooldownReductionMs', 'elementalBurstCooldownReductionMs',
    'currentCastSkillCooldownReductionMs', 'northernSpearArrayBaseCooldownOverrideMs', 'passionOverloadCooldownAfterPassivesMs'].includes(target)) {
    return label + ' ' + fmtNum(amount.value / 1000) + ' 秒';
  }
  const value = amount ? (target.endsWith('baseMultiplier') || target.endsWith('elevationFactor') || target === 'lohenWillGainMultiplier' || target === 'incomingPoiseDamageMultiplier' ? ' ×' + fmtNum(amount.value) :
    ' +' + (amount.unit === 'scalar' && !['actorEndureDelta', 'lohenWillLimit'].includes(target)
      ? fmtNum(amount.value * 100) + '%' : fmtNum(amount.value))) : '';
  const inputs = value ? [] : [...new Set(bindingInputs(effect.value, entity))];
  return (effect.recipient.role === 'team' ? '队伍' : '') + label + value
    + (inputs.length ? '，按' + inputs.join('、') + '计算' : '');
}
