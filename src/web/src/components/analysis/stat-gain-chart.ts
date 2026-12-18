import type { MarginalStatKey, SubstatMarginalResult } from '@leyline/engine';
import { formatExactStatValue } from '../../domain/account/account-presentation';
import { damageNumber } from '../../domain/calculator/factors';

export type StatGainCritMode = 'expected' | 'critical';
export type ElementTone = 'pyro' | 'geo' | 'anemo' | 'hydro' | 'electro' | 'dendro' | 'cryo';

const shortStatLabels: Record<MarginalStatKey, string> = {
  critRate: '暴击率',
  critDamage: '暴击伤害',
  attackPercent: '大攻击',
  hpPercent: '大生命',
  defensePercent: '大防御',
  elementalMastery: '元素精通',
  energyRecharge: '元素充能',
  attack: '小攻击',
  hp: '小生命',
  defense: '小防御',
};

const paletteOrder: readonly ElementTone[] = ['pyro', 'geo', 'anemo', 'hydro', 'electro', 'dendro', 'cryo'];

export const preferredTone: Record<MarginalStatKey, ElementTone> = {
  critRate: 'pyro',
  critDamage: 'geo',
  attackPercent: 'anemo',
  hpPercent: 'hydro',
  defensePercent: 'dendro',
  elementalMastery: 'electro',
  energyRecharge: 'cryo',
  attack: 'dendro',
  hp: 'cryo',
  defense: 'electro',
};

export interface ReadoutPoint {
  rolls: number;
  addedValue: number;
  damage: number;
  cumulativeGain: number;
  marginalGain: number;
}

export function statLabel(stat: MarginalStatKey): string {
  return shortStatLabels[stat] ?? stat;
}

export function buildStatToneMap(
  sortedEntries: readonly SubstatMarginalResult['entries'][number][],
  topEntries: readonly SubstatMarginalResult['entries'][number][],
): Map<MarginalStatKey, ElementTone> {
  const map = new Map<MarginalStatKey, ElementTone>();
  const used = new Set<ElementTone>();
  for (const entry of topEntries) {
    const preferred = preferredTone[entry.stat];
    const chosen = !used.has(preferred)
      ? preferred
      : (paletteOrder.find(tone => !used.has(tone)) ?? preferred);
    used.add(chosen);
    map.set(entry.stat, chosen);
  }
  for (const entry of sortedEntries) {
    if (!map.has(entry.stat)) map.set(entry.stat, preferredTone[entry.stat]);
  }
  return map;
}

export function collectChartSteps(
  entries: readonly SubstatMarginalResult['entries'][number][],
  maxSteps?: number,
): number[] {
  const stepSet = new Set<number>();
  for (const entry of entries) {
    for (const point of entry.curve) {
      if (Number.isFinite(point.rolls)) stepSet.add(point.rolls);
    }
  }
  if (!stepSet.size) {
    const count = Math.max(1, maxSteps ?? 10);
    return Array.from({ length: count }, (_, index) => index + 1);
  }
  return [...stepSet].sort((a, b) => a - b);
}

export function formatSignedPercent(value: number, decimals = 2): string {
  if (!Number.isFinite(value)) return '—';
  const pct = value * 100;
  const threshold = 0.5 * 10 ** -decimals;
  const normalized = Math.abs(pct) < threshold ? 0 : pct;
  const sign = normalized >= 0 ? '+' : '';
  return `${sign}${normalized.toFixed(decimals)}%`;
}

export function formatWeight(value: number): string {
  if (!Number.isFinite(value)) return '—';
  const clamped = Math.max(0, value);
  return clamped.toFixed(2);
}

export function barWidth(ratio: number): string {
  if (!Number.isFinite(ratio) || ratio <= 0) return '0%';
  return `${Math.min(100, ratio * 100)}%`;
}

export function rankRowTooltip(entry: SubstatMarginalResult['entries'][number]): string {
  const stepText = formatExactStatValue(entry.stat, entry.stepValue);
  const deltaSign = entry.singleRollDelta >= 0 ? '+' : '';
  return `${statLabel(entry.stat)} +${stepText}，伤害变化 ${deltaSign}${damageNumber(entry.singleRollDelta)}（收益 ${formatSignedPercent(entry.singleRollGain, 4)}）`;
}

export function readoutTooltip(stat: MarginalStatKey, point: ReadoutPoint): string {
  const addedText = formatExactStatValue(stat, point.addedValue);
  return `${statLabel(stat)} +${addedText}，伤害 ${damageNumber(point.damage)}（累计 ${formatSignedPercent(point.cumulativeGain, 4)}，单条 ${formatSignedPercent(point.marginalGain, 4)}）`;
}
