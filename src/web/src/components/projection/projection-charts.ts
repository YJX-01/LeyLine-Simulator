import type {
  ArtifactSlot,
  DistributionBin,
  FarmingCheckpointPoint,
  FarmingRoiCompareEntry,
  SlotWeaknessDiagnosis,
} from '@leyline/engine';
import type { StatKey } from '@leyline/schema';
import type { ChartOption } from '../charts/echarts-engine';
import {
  baseTooltipStyle,
  chartNeutral,
  escapeTooltipHtml,
  formatCompactDamage,
  formatExactInteger,
  formatSharePct,
  hexWithAlpha,
  toneColor,
  toneDeep,
  verticalGradient,
} from '../charts/echarts-theme';

export const PROJECTION_SLOT_ORDER: readonly ArtifactSlot[] = ['flower', 'plume', 'sands', 'goblet', 'circlet'];

export const PROJECTION_SLOT_LABELS: Readonly<Record<ArtifactSlot, string>> = {
  flower: '生之花',
  plume: '死之羽',
  sands: '时之沙',
  goblet: '空之杯',
  circlet: '理之冠',
};

export const PROJECTION_STAT_LABELS: Readonly<Record<StatKey, string>> = {
  hp: '生命值',
  hpPercent: '生命值%',
  attack: '攻击力',
  attackPercent: '攻击力%',
  defense: '防御力',
  defensePercent: '防御力%',
  critRate: '暴击率',
  critDamage: '暴击伤害',
  energyRecharge: '元素充能效率',
  elementalMastery: '元素精通',
  physicalBonus: '物理伤害加成',
  anemoBonus: '风元素伤害加成',
  geoBonus: '岩元素伤害加成',
  electroBonus: '雷元素伤害加成',
  hydroBonus: '水元素伤害加成',
  pyroBonus: '火元素伤害加成',
  cryoBonus: '冰元素伤害加成',
  dendroBonus: '草元素伤害加成',
  healingBonus: '治疗加成',
};

export type EvolutionXAxisMode = 'runs' | 'days' | 'resin';

export function formatProjectionStat(stat: StatKey): string {
  return PROJECTION_STAT_LABELS[stat] ?? stat;
}

export function formatProjectionSlot(slot: ArtifactSlot): string {
  return PROJECTION_SLOT_LABELS[slot] ?? slot;
}

export function formatSignedGainPct(ratio: number, digits = 2): string {
  if (!Number.isFinite(ratio)) return '—';
  const pct = ratio * 100;
  const sign = pct > 0 ? '+' : '';
  return `${sign}${pct.toFixed(digits)}%`;
}

export function formatSignedDamage(delta: number): string {
  if (!Number.isFinite(delta)) return '—';
  const sign = delta > 0 ? '+' : '';
  return `${sign}${formatCompactDamage(delta)}`;
}

function formatSignedExactDamage(delta: number): string {
  if (!Number.isFinite(delta)) return '—';
  const sign = delta > 0 ? '+' : '';
  return `${sign}${formatExactInteger(delta)}`;
}

export function formatCompactExp(exp: number): string {
  if (!Number.isFinite(exp)) return '—';
  const sign = exp < 0 ? '-' : '';
  const abs = Math.abs(exp);
  if (abs >= 1_000_000) return `${sign}${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 10_000) return `${sign}${(abs / 10_000).toFixed(1)}万`;
  return `${sign}${Math.round(abs)}`;
}

/** Build ECharts fan chart option for farming damage evolution (P10-P90, P25-P75, P50, mean, baseline). */
export function buildEvolutionFanChartOption(
  points: readonly FarmingCheckpointPoint[],
  baseDamage: number,
  axisMode: EvolutionXAxisMode,
): ChartOption | null {
  if (!points.length) return null;

  const labels = points.map(p => {
    if (axisMode === 'days') return `${Math.round(p.days)}天`;
    if (axisMode === 'resin') return `${Math.round(p.resin)}体力`;
    return `${p.runs}次`;
  });

  const p10 = points.map(p => p.damage.p10);
  const band90 = points.map(p => Math.max(0, p.damage.p90 - p.damage.p10));
  const p25 = points.map(p => p.damage.p25);
  const band75 = points.map(p => Math.max(0, p.damage.p75 - p.damage.p25));
  const p50 = points.map(p => p.damage.p50);
  const mean = points.map(p => p.damage.mean);
  const baseline = points.map(() => baseDamage);

  const hydro = toneColor('hydro');
  const anemo = toneDeep('anemo');
  const geo = toneDeep('geo');

  return {
    tooltip: {
      trigger: 'axis',
      ...baseTooltipStyle(),
      formatter: (params: unknown) => {
        const list = Array.isArray(params) ? params as { dataIndex?: number }[] : [];
        const idx = list[0]?.dataIndex ?? 0;
        const pt = points[idx];
        if (!pt) return '';
        const gainPct = formatSignedGainPct(pt.expectedGainRatio);
        return [
          `<strong>${escapeTooltipHtml(labels[idx])}</strong>（${pt.runs} 次，${Math.round(pt.resin)} 体力，约 ${pt.days.toFixed(1)} 天）`,
          `期望伤害：<strong>${formatExactInteger(pt.damage.mean)}</strong>（${gainPct}）`,
          `P50 中位：${formatExactInteger(pt.damage.p50)}`,
          `P25 ～ P75：${formatExactInteger(pt.damage.p25)} ～ ${formatExactInteger(pt.damage.p75)}`,
          `P10 ～ P90：${formatExactInteger(pt.damage.p10)} ～ ${formatExactInteger(pt.damage.p90)}`,
          `零提升概率：${formatSharePct(pt.zeroGainProbability)}`,
        ].join('<br>');
      },
    },
    legend: {
      top: 4,
      right: 12,
      textStyle: { color: chartNeutral.muted, fontSize: 13 },
      data: ['期望伤害', 'P50 中位', '当前基准'],
    },
    grid: { left: 68, right: 20, top: 40, bottom: 34 },
    xAxis: {
      type: 'category',
      boundaryGap: false,
      data: labels,
      axisLine: { lineStyle: { color: chartNeutral.line } },
      axisLabel: { color: chartNeutral.muted, fontSize: 12 },
    },
    yAxis: {
      type: 'value',
      scale: true,
      splitLine: { lineStyle: { color: hexWithAlpha(chartNeutral.line, 0.7), type: 'dashed' } },
      axisLabel: {
        color: chartNeutral.muted,
        fontSize: 12,
        formatter: (value: number) => formatCompactDamage(value),
      },
    },
    series: [
      {
        name: 'P10基底',
        type: 'line',
        stack: 'band90',
        symbol: 'none',
        lineStyle: { opacity: 0 },
        areaStyle: { opacity: 0 },
        tooltip: { show: false },
        silent: true,
        data: p10,
      },
      {
        name: 'P10～P90区间',
        type: 'line',
        stack: 'band90',
        symbol: 'none',
        lineStyle: { opacity: 0 },
        areaStyle: { color: hexWithAlpha(hydro, 0.14) },
        tooltip: { show: false },
        silent: true,
        data: band90,
      },
      {
        name: 'P25基底',
        type: 'line',
        stack: 'band75',
        symbol: 'none',
        lineStyle: { opacity: 0 },
        areaStyle: { opacity: 0 },
        tooltip: { show: false },
        silent: true,
        data: p25,
      },
      {
        name: 'P25～P75区间',
        type: 'line',
        stack: 'band75',
        symbol: 'none',
        lineStyle: { opacity: 0 },
        areaStyle: { color: hexWithAlpha(hydro, 0.24) },
        tooltip: { show: false },
        silent: true,
        data: band75,
      },
      {
        name: '期望伤害',
        type: 'line',
        smooth: 0.25,
        symbol: 'circle',
        symbolSize: 6,
        itemStyle: { color: anemo },
        lineStyle: { color: anemo, width: 2.6 },
        data: mean,
      },
      {
        name: 'P50 中位',
        type: 'line',
        smooth: 0.25,
        symbol: 'none',
        itemStyle: { color: hydro },
        lineStyle: { color: hydro, width: 2, type: 'solid' },
        data: p50,
      },
      {
        name: '当前基准',
        type: 'line',
        symbol: 'none',
        itemStyle: { color: geo },
        lineStyle: { color: geo, width: 1.5, type: 'dashed' },
        data: baseline,
      },
    ],
  };
}

/** Build ECharts histogram option for damage gain distribution (expressed as % of baseline when baseDamage > 0). */
export function buildGainHistogramOption(
  bins: readonly DistributionBin[],
  baseDamage: number,
  tone: 'anemo' | 'hydro' | 'geo' | 'electro' | 'pyro' = 'hydro',
): ChartOption | null {
  if (!bins.length) return null;
  const asPct = baseDamage > 0;
  const labels = bins.map(bin => {
    const mid = (bin.from + bin.to) / 2;
    return asPct ? formatSignedGainPct(mid / baseDamage, 1) : formatSignedDamage(mid);
  });
  const values = bins.map(bin => Number((bin.probability * 100).toFixed(2)));
  const primary = toneColor(tone);
  const deep = toneDeep(tone);

  return {
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      ...baseTooltipStyle(),
      formatter: (params: unknown) => {
        const list = Array.isArray(params) ? params as { dataIndex?: number }[] : [];
        const idx = list[0]?.dataIndex ?? 0;
        const bin = bins[idx];
        if (!bin) return '';
        const rangeText = asPct
          ? `${formatSignedGainPct(bin.from / baseDamage, 2)} ～ ${formatSignedGainPct(bin.to / baseDamage, 2)}`
          : `${formatSignedExactDamage(bin.from)} ～ ${formatSignedExactDamage(bin.to)}`;
        return [
          `<strong>伤害提升区间</strong>`,
          `${escapeTooltipHtml(rangeText)}`,
          `概率占比：<strong>${formatSharePct(bin.probability, 2)}</strong>`,
        ].join('<br>');
      },
    },
    grid: { left: 52, right: 16, top: 20, bottom: 34 },
    xAxis: {
      type: 'category',
      data: labels,
      axisLine: { lineStyle: { color: chartNeutral.line } },
      axisLabel: { color: chartNeutral.muted, fontSize: 12, interval: 'auto' },
    },
    yAxis: {
      type: 'value',
      splitLine: { lineStyle: { color: hexWithAlpha(chartNeutral.line, 0.7), type: 'dashed' } },
      axisLabel: {
        color: chartNeutral.muted,
        fontSize: 12,
        formatter: (value: number) => `${value}%`,
      },
    },
    series: [
      {
        name: '概率占比',
        type: 'bar',
        barMaxWidth: 28,
        itemStyle: {
          color: verticalGradient(deep, primary, 0.9, 0.45),
          borderRadius: [4, 4, 0, 0],
        },
        data: values,
      },
    ],
  };
}

/** Build horizontal bar chart comparing 5-slot weakness share and replacement probability. */
export function buildSlotWeaknessChartOption(
  diagnosis: readonly SlotWeaknessDiagnosis[],
): ChartOption | null {
  if (!diagnosis.length) return null;
  const ordered = [...diagnosis].sort(
    (a, b) => PROJECTION_SLOT_ORDER.indexOf(a.slot) - PROJECTION_SLOT_ORDER.indexOf(b.slot),
  );
  const labels = ordered.map(item => formatProjectionSlot(item.slot));
  const shares = ordered.map(item => Number((item.weaknessShare * 100).toFixed(1)));
  const replaceRates = ordered.map(item => Number((item.replaceProbabilityAtEnd * 100).toFixed(1)));

  return {
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      ...baseTooltipStyle(),
      formatter: (params: unknown) => {
        const list = Array.isArray(params) ? params as { dataIndex?: number }[] : [];
        const idx = list[0]?.dataIndex ?? 0;
        const item = ordered[idx];
        if (!item) return '';
        return [
          `<strong>${escapeTooltipHtml(formatProjectionSlot(item.slot))}</strong>`,
          `短板提升贡献占比：<strong>${formatSharePct(item.weaknessShare)}</strong>`,
          `期末替换概率：${formatSharePct(item.replaceProbabilityAtEnd)}`,
          `单部位边际期望提升：+${formatExactInteger(item.marginalSlotGain)}`,
          `当前件等价分位：${formatSharePct(item.currentPercentile)}`,
        ].join('<br>');
      },
    },
    legend: {
      top: 2,
      right: 10,
      textStyle: { color: chartNeutral.muted, fontSize: 12 },
      data: ['短板贡献占比', '期末替换概率'],
    },
    grid: { left: 64, right: 20, top: 34, bottom: 26 },
    xAxis: {
      type: 'value',
      max: 100,
      splitLine: { lineStyle: { color: hexWithAlpha(chartNeutral.line, 0.7), type: 'dashed' } },
      axisLabel: { color: chartNeutral.muted, fontSize: 12, formatter: (v: number) => `${v}%` },
    },
    yAxis: {
      type: 'category',
      inverse: true,
      data: labels,
      axisLine: { lineStyle: { color: chartNeutral.line } },
      axisLabel: { color: chartNeutral.ink, fontSize: 13 },
    },
    series: [
      {
        name: '短板贡献占比',
        type: 'bar',
        barMaxWidth: 14,
        itemStyle: { color: toneDeep('pyro'), borderRadius: [0, 4, 4, 0] },
        data: shares,
      },
      {
        name: '期末替换概率',
        type: 'bar',
        barMaxWidth: 14,
        itemStyle: { color: toneColor('hydro'), borderRadius: [0, 4, 4, 0] },
        data: replaceRates,
      },
    ],
  };
}

/** Build bar chart comparing ROI (expected gain % per 1000 resin) across multiple farming channels. */
export function buildRoiCompareChartOption(
  entries: readonly FarmingRoiCompareEntry[],
): ChartOption | null {
  if (!entries.length) return null;
  const labels = entries.map(e => e.label);
  const per1k = entries.map(e => Number((e.gainRatioPer1000Resin * 100).toFixed(2)));
  const totalGain = entries.map(e => Number((e.expectedGainRatio * 100).toFixed(2)));

  return {
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      ...baseTooltipStyle(),
      formatter: (params: unknown) => {
        const list = Array.isArray(params) ? params as { dataIndex?: number }[] : [];
        const idx = list[0]?.dataIndex ?? 0;
        const entry = entries[idx];
        if (!entry) return '';
        return [
          `<strong>${escapeTooltipHtml(entry.label)}</strong>`,
          `每 1000 体力期望提升：<strong>${formatSignedGainPct(entry.gainRatioPer1000Resin)}</strong>`,
          `累计期望提升：${formatSignedGainPct(entry.expectedGainRatio)}（${formatSignedExactDamage(entry.expectedGain)}）`,
          `零提升概率：${formatSharePct(entry.zeroGainProbability)}`,
          `提升 ≥2% / ≥5%：${formatSharePct(entry.probGainAtLeast2Pct)} / ${formatSharePct(entry.probGainAtLeast5Pct)}`,
        ].join('<br>');
      },
    },
    legend: {
      top: 4,
      right: 12,
      textStyle: { color: chartNeutral.muted, fontSize: 13 },
      data: ['每千体力提升%', '总期望提升%'],
    },
    grid: { left: 56, right: 20, top: 38, bottom: 34 },
    xAxis: {
      type: 'category',
      data: labels,
      axisLine: { lineStyle: { color: chartNeutral.line } },
      axisLabel: { color: chartNeutral.ink, fontSize: 13 },
    },
    yAxis: {
      type: 'value',
      splitLine: { lineStyle: { color: hexWithAlpha(chartNeutral.line, 0.7), type: 'dashed' } },
      axisLabel: { color: chartNeutral.muted, fontSize: 12, formatter: (v: number) => `${v}%` },
    },
    series: [
      {
        name: '每千体力提升%',
        type: 'bar',
        barMaxWidth: 32,
        itemStyle: { color: toneDeep('anemo'), borderRadius: [4, 4, 0, 0] },
        data: per1k,
      },
      {
        name: '总期望提升%',
        type: 'bar',
        barMaxWidth: 32,
        itemStyle: { color: toneColor('hydro'), borderRadius: [4, 4, 0, 0] },
        data: totalGain,
      },
    ],
  };
}
