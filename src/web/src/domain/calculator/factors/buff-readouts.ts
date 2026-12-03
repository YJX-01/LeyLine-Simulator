import type { DamageResult } from '@leyline/schema';
import { buffShortName, buffTargetLabel } from '../buffs/labels';
import { nullSourceInstanceId } from '../buffs/controls';
import type { CalculatorBuff } from '../buffs/types';
import { damageNumber, formatPercent } from '../../shared/formula-tree';
import type { Row } from './types';

function buffRow(source: CalculatorBuff | undefined, modifierId: string, value: number | null, unit?: string): Row | undefined {
  const modifier = source?.modifiers.find(entry => entry.id === modifierId);
  if (!source || !modifier) return;
  const label = buffShortName(source);
  const name = (source.source === label ? label : source.source + ' / ' + label) + ' ' + buffTargetLabel(modifier.target);
  const target = modifier.target.replace(/^attribute\./, '');
  const isMultiplier = target.endsWith('baseMultiplier') || target.endsWith('elevationFactor')
    || target === 'lohenWillGainMultiplier' || target === 'incomingPoiseDamageMultiplier';
  if (target === 'aimChargeInstant' && value === 1) return [name, '本次免蓄力'];
  if (target === 'aimChargeTimeReductionPerEnergy' && value != null) return [name, damageNumber(value / 1000) + ' 秒/点'];
  if (target === 'confirmedSkillCooldownResetMs' && value != null) return [name, damageNumber(value / 1000) + ' 秒（重置后 0 秒）'];
  if (target === 'confirmedSkillChargesRestored' && value != null) return [name, damageNumber(value) + ' 次'];
  if (unit === 'milliseconds' && value != null) return [name, damageNumber(value / 1000) + ' 秒'];
  const formatted = isMultiplier && value != null ? '× ' + damageNumber(value)
    : unit === 'scalar' && !['actorEndureDelta', 'lohenWillLimit'].includes(target) ? formatPercent(value) : damageNumber(value);
  return [name, formatted];
}

export function calculatorBuffReadouts(real: DamageResult | undefined, buffs: readonly CalculatorBuff[]) {
  const sources = new Map(buffs.map(buff => [buff.id, buff]));
  const bySource = new Map<string, Row[]>();
  for (const entry of real?.panel.effectValues ?? []) {
    const exact = sources.get(entry.instanceId);
    const fallbackKey = exact ? undefined : nullSourceInstanceId(entry.instanceId);
    const candidate = fallbackKey ? sources.get(fallbackKey) : undefined;
    const source = exact ?? (candidate?.checked ? candidate : undefined);
    const row = buffRow(source, entry.modifierId, entry.value, entry.unit);
    if (!source || !row) continue;
    const rows = bySource.get(source.id);
    if (rows) rows.push(row);
    else bySource.set(source.id, [row]);
  }
  return bySource;
}

export function calculatorBuffValues(real: DamageResult, buffs: readonly CalculatorBuff[]): Row[] {
  return [...calculatorBuffReadouts(real, buffs).values()].flat();
}
