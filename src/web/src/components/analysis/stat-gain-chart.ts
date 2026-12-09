import type { MarginalStatKey, SubstatMarginalResult } from '@leyline/engine';
import { formatExactStatValue } from '../../domain/account/account-presentation';
import { damageNumber } from '../../domain/calculator/factors';

export type StatGainCritMode = 'expected' | 'critical';
export type ElementTone = 'pyro' | 'geo' | 'anemo' | 'hydro' | 'electro' | 'dendro' | 'cryo';

export const SVG_WIDTH = 480;
export const SVG_HEIGHT = 220;
export const PAD_LEFT = 62;
export const PAD_RIGHT = 18;
export const PAD_TOP = 16;
export const PAD_BOTTOM = 30;
export const PLOT_WIDTH = SVG_WIDTH - PAD_LEFT - PAD_RIGHT;
export const PLOT_HEIGHT = SVG_HEIGHT - PAD_TOP - PAD_BOTTOM;
export const PLOT_BOTTOM = PAD_TOP + PLOT_HEIGHT;

export const shortStatLabels: Record<MarginalStatKey, string> = {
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

export const paletteOrder: readonly ElementTone[] = ['pyro', 'geo', 'anemo', 'hydro', 'electro', 'dendro', 'cryo'];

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

export interface ChartPoint {
  rolls: number;
  x: number;
  y: number;
  addedValue: number;
  damage: number;
  cumulativeGain: number;
  marginalGain: number;
}

export interface ChartYAxisTick {
  value: number;
  label: string;
  y: number;
}

export interface ChartYAxis {
  low: number;
  high: number;
  ticks: ChartYAxisTick[];
}

export interface ChartHitColumn {
  step: number;
  x: number;
  width: number;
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

export function computeStepX(steps: readonly number[], roll: number): number {
  if (steps.length <= 1) return PAD_LEFT + PLOT_WIDTH / 2;
  const index = steps.indexOf(roll);
  const clampedIndex = index >= 0 ? index : 0;
  return PAD_LEFT + (clampedIndex / (steps.length - 1)) * PLOT_WIDTH;
}

export function computeHitColumns(steps: readonly number[]): ChartHitColumn[] {
  return steps.map((step, index) => {
    const cx = computeStepX(steps, step);
    const start = index === 0 ? PAD_LEFT : (computeStepX(steps, steps[index - 1]) + cx) / 2;
    const end = index === steps.length - 1 ? SVG_WIDTH - PAD_RIGHT : (cx + computeStepX(steps, steps[index + 1])) / 2;
    return {
      step,
      x: start,
      width: Math.max(1, end - start),
    };
  });
}

export function computeYAxis(entries: readonly SubstatMarginalResult['entries'][number][]): ChartYAxis {
  const gains: number[] = [0];
  for (const entry of entries) {
    for (const point of entry.curve) {
      if (Number.isFinite(point.cumulativeGain)) gains.push(point.cumulativeGain);
    }
  }
  const minPct = Math.min(...gains) * 100;
  const maxPct = Math.max(...gains) * 100;
  const span = Math.max(1, maxPct - minPct);
  const niceSteps = [0.25, 0.5, 1, 2, 2.5, 5, 10, 15, 20, 25, 50, 100];
  const targetStep = span / 4;
  const stepPct = niceSteps.find(step => step >= targetStep) ?? Math.ceil(targetStep / 50) * 50;
  const lowPct = Math.floor(minPct / stepPct) * stepPct;
  const highPct = Math.max(lowPct + stepPct, Math.ceil(maxPct / stepPct) * stepPct);
  const ticks: ChartYAxisTick[] = [];
  for (let pct = lowPct; pct <= highPct + stepPct * 0.001; pct += stepPct) {
    const cleanPct = Number(pct.toFixed(4));
    const ratio = (cleanPct - lowPct) / (highPct - lowPct);
    const y = PLOT_BOTTOM - ratio * PLOT_HEIGHT;
    const prefix = cleanPct > 0 ? '+' : '';
    ticks.push({
      value: cleanPct / 100,
      label: `${prefix}${cleanPct}%`,
      y,
    });
  }
  return {
    low: lowPct / 100,
    high: highPct / 100,
    ticks,
  };
}

export function computeGainY(axis: ChartYAxis, gain: number): number {
  if (!Number.isFinite(gain) || axis.high <= axis.low) return PLOT_BOTTOM;
  const ratio = (gain - axis.low) / (axis.high - axis.low);
  return PLOT_BOTTOM - ratio * PLOT_HEIGHT;
}

export function buildSmoothPath(points: readonly ChartPoint[]): string {
  if (!points.length) return '';
  if (points.length === 1) return `M ${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)}`;
  if (points.length === 2) {
    return `M ${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)} L ${points[1].x.toFixed(2)} ${points[1].y.toFixed(2)}`;
  }
  const n = points.length;
  const dx: number[] = [];
  const slopes: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    const deltaX = points[i + 1].x - points[i].x;
    const deltaY = points[i + 1].y - points[i].y;
    dx.push(deltaX);
    slopes.push(deltaX !== 0 ? deltaY / deltaX : 0);
  }
  const tangents: number[] = [slopes[0]];
  for (let i = 1; i < n - 1; i++) {
    const s0 = slopes[i - 1];
    const s1 = slopes[i];
    if (s0 * s1 <= 0) {
      tangents.push(0);
    } else {
      const w1 = 2 * dx[i] + dx[i - 1];
      const w2 = dx[i] + 2 * dx[i - 1];
      tangents.push((w1 + w2) / (w1 / s0 + w2 / s1));
    }
  }
  tangents.push(slopes[n - 2]);

  let d = `M ${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)}`;
  for (let i = 0; i < n - 1; i++) {
    const seg = dx[i] / 3;
    const cp1x = points[i].x + seg;
    const cp1y = points[i].y + tangents[i] * seg;
    const cp2x = points[i + 1].x - seg;
    const cp2y = points[i + 1].y - tangents[i + 1] * seg;
    d += ` C ${cp1x.toFixed(2)} ${cp1y.toFixed(2)}, ${cp2x.toFixed(2)} ${cp2y.toFixed(2)}, ${points[i + 1].x.toFixed(2)} ${points[i + 1].y.toFixed(2)}`;
  }
  return d;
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

export function readoutTooltip(stat: MarginalStatKey, point: ChartPoint): string {
  const addedText = formatExactStatValue(stat, point.addedValue);
  return `${statLabel(stat)} +${addedText}，伤害 ${damageNumber(point.damage)}（累计 ${formatSignedPercent(point.cumulativeGain, 4)}，单条 ${formatSignedPercent(point.marginalGain, 4)}）`;
}
