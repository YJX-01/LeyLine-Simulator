import type { ChartOption } from '../../../components/charts/echarts-engine';
import {
  baseTooltipStyle,
  chartNeutral,
  escapeTooltipHtml,
  formatCompactDamage,
  formatExactInteger,
  hexWithAlpha,
  toneColor,
  toneDeep,
  verticalGradient,
} from '../../../components/charts/echarts-theme';
import type { TimelineEvolutionData } from './chart-series';

function formatWindowTooltip(
  raw: unknown,
  buckets: TimelineEvolutionData['buckets'],
  subtotalLabel: string,
  markerRadius: string,
): string {
  const items = Array.isArray(raw) ? raw : [];
  if (!items.length) return '';
  const idx = Number((items[0] as { dataIndex?: number }).dataIndex ?? 0);
  const bucket = buckets[idx];
  const header = bucket
    ? `${(bucket.startMs / 1000).toFixed(1)}s - ${(bucket.endMs / 1000).toFixed(1)}s`
    : '';
  let total = 0;
  const rows = items
    .map(entry => {
      const item = entry as { color?: string; seriesName?: string; value?: number };
      const val = Number(item.value ?? 0);
      total += val;
      return { color: item.color ?? '', name: escapeTooltipHtml(item.seriesName ?? ''), val };
    })
    .filter(row => row.val > 0)
    .sort((a, b) => b.val - a.val);
  const body = rows.length
    ? rows.map(row => [
      '<div style="display:flex;align-items:center;justify-content:space-between;gap:14px">',
      `<span><i style="display:inline-block;width:8px;height:8px;border-radius:${markerRadius};background:${row.color};margin-right:6px"></i>${row.name}</span>`,
      `<strong>${formatExactInteger(row.val)}</strong></div>`,
    ].join('')).join('')
    : `<div style="color:${chartNeutral.muted}">该时段无伤害</div>`;
  return `<div style="font-weight:700;margin-bottom:4px">${header}（${subtotalLabel} ${formatExactInteger(total)}）</div>${body}`;
}

/** Signature ECharts Gradient Stacked Area Chart visualizing per-window output waves along the timeline. */
export function buildGradientStackedAreaOption(data: TimelineEvolutionData): ChartOption {
  const xLabels = data.buckets.map(b => b.label);

  const series = data.series.map((s, idx) => {
    const primary = toneColor(s.tone);
    const deep = toneDeep(s.tone);
    return {
      name: s.name,
      type: 'line' as const,
      stack: 'gradient-flow',
      smooth: true,
      lineStyle: {
        width: 0,
      },
      showSymbol: false,
      symbolSize: 6,
      itemStyle: {
        color: primary,
      },
      areaStyle: {
        opacity: 0.88,
        color: {
          type: 'linear' as const,
          x: 0,
          y: 0,
          x2: 0,
          y2: 1,
          colorStops: [
            { offset: 0, color: hexWithAlpha(primary, 0.92) },
            { offset: 0.65, color: hexWithAlpha(primary, 0.48) },
            { offset: 1, color: hexWithAlpha(deep, 0.14) },
          ],
        },
      },
      emphasis: {
        focus: 'series' as const,
      },
      animationDuration: 860,
      animationDelay: idx * 60,
      data: s.values.map(v => Number(v.toFixed(1))),
    };
  });

  return {
    color: data.series.map(s => toneColor(s.tone)),
    tooltip: {
      ...baseTooltipStyle(),
      trigger: 'axis',
      axisPointer: {
        type: 'cross',
        lineStyle: { color: chartNeutral.muted, type: 'dashed' },
        label: {
          backgroundColor: chartNeutral.ink,
          color: chartNeutral.raised,
          fontSize: 12,
        },
      },
      formatter(raw: unknown) {
        return formatWindowTooltip(raw, data.buckets, '时段小计', '50%');
      },
    },
    legend: {
      type: 'scroll',
      top: 4,
      left: 'center',
      icon: 'roundRect',
      itemWidth: 12,
      itemHeight: 10,
      textStyle: { color: chartNeutral.ink, fontSize: 13 },
    },
    grid: {
      left: 60,
      right: 20,
      top: 44,
      bottom: 30,
    },
    xAxis: {
      type: 'category',
      boundaryGap: false,
      data: xLabels,
      axisLine: { lineStyle: { color: chartNeutral.line } },
      axisLabel: { color: chartNeutral.muted, fontSize: 13 },
    },
    yAxis: {
      type: 'value',
      name: '时段伤害',
      nameTextStyle: { color: chartNeutral.muted, fontSize: 12 },
      axisLabel: { color: chartNeutral.muted, fontSize: 12, formatter: (v: number) => formatCompactDamage(v) },
      splitLine: { lineStyle: { color: chartNeutral.line, type: 'dashed' } },
    },
    series,
  };
}

/** Cumulative stacked area chart with overlaid window DPS trend line. */
export function buildStackedAreaOption(data: TimelineEvolutionData): ChartOption {
  const xLabels = data.buckets.map(b => b.label);

  const areaSeries = data.series.map(s => {
    const color = toneColor(s.tone);
    return {
      name: s.name,
      type: 'line' as const,
      stack: 'cumulative',
      smooth: 0.28,
      showSymbol: false,
      symbolSize: 6,
      lineStyle: {
        width: 2,
        color,
      },
      itemStyle: { color },
      areaStyle: {
        color: verticalGradient(color, color, 0.56, 0.12),
      },
      emphasis: {
        focus: 'series' as const,
      },
      animationDuration: 820,
      data: s.cumulative.map(v => Number(v.toFixed(1))),
    };
  });

  const dpsLine = {
    name: '窗口 DPS',
    type: 'line' as const,
    yAxisIndex: 1,
    smooth: 0.35,
    showSymbol: false,
    lineStyle: {
      width: 2,
      type: 'dashed' as const,
      color: chartNeutral.ink,
    },
    itemStyle: { color: chartNeutral.ink },
    data: data.buckets.map(b => Number(b.windowDps.toFixed(1))),
  };

  return {
    tooltip: {
      ...baseTooltipStyle(),
      trigger: 'axis',
      axisPointer: {
        type: 'cross',
        lineStyle: { color: chartNeutral.muted, type: 'dashed' },
        label: {
          backgroundColor: chartNeutral.ink,
          color: chartNeutral.raised,
          fontSize: 12,
        },
      },
      formatter(raw: unknown) {
        const items = Array.isArray(raw) ? raw : [];
        if (!items.length) return '';
        const head = escapeTooltipHtml(String((items[0] as { axisValueLabel?: string }).axisValueLabel ?? ''));
        const rows = items.map(entry => {
          const item = entry as { color?: string; seriesName?: string; value?: number };
          const isDps = item.seriesName === '窗口 DPS';
          const suffix = isDps ? '/s' : '';
          return [
            '<div style="display:flex;align-items:center;justify-content:space-between;gap:14px">',
            `<span><i style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${item.color ?? ''};margin-right:6px"></i>${escapeTooltipHtml(item.seriesName ?? '')}</span>`,
            `<strong>${formatExactInteger(Number(item.value ?? 0))}${suffix}</strong></div>`,
          ].join('');
        }).join('');
        return `<div style="font-weight:700;margin-bottom:4px">${head} 累计伤害</div>${rows}`;
      },
    },
    legend: {
      type: 'scroll',
      top: 4,
      left: 'center',
      icon: 'roundRect',
      itemWidth: 12,
      itemHeight: 10,
      textStyle: { color: chartNeutral.ink, fontSize: 13 },
    },
    grid: {
      left: 62,
      right: 64,
      top: 44,
      bottom: 30,
    },
    xAxis: {
      type: 'category',
      boundaryGap: false,
      data: xLabels,
      axisLine: { lineStyle: { color: chartNeutral.line } },
      axisLabel: { color: chartNeutral.muted, fontSize: 13 },
    },
    yAxis: [
      {
        type: 'value',
        name: '累计伤害',
        nameTextStyle: { color: chartNeutral.muted, fontSize: 12 },
        axisLabel: { color: chartNeutral.muted, fontSize: 12, formatter: (v: number) => formatCompactDamage(v) },
        splitLine: { lineStyle: { color: chartNeutral.line, type: 'dashed' } },
      },
      {
        type: 'value',
        name: '窗口 DPS',
        nameTextStyle: { color: chartNeutral.muted, fontSize: 12 },
        axisLabel: { color: chartNeutral.muted, fontSize: 12, formatter: (v: number) => formatCompactDamage(v) },
        splitLine: { show: false },
      },
    ],
    series: [...areaSeries, dpsLine],
  };
}

/** Contiguous edge-to-edge stacked bar histogram visualizing each adjacent time slice's damage composition. */
export function buildStackedBarOption(data: TimelineEvolutionData): ChartOption {
  const xLabels = data.buckets.map(b => b.label);

  const barSeries = data.series.map((s, sIdx) => {
    const color = toneColor(s.tone);
    return {
      name: s.name,
      type: 'bar' as const,
      stack: 'window-dmg',
      barCategoryGap: '0%',
      barGap: '0%',
      itemStyle: {
        color,
        borderColor: hexWithAlpha(chartNeutral.surface, 0.55),
        borderWidth: 0.5,
      },
      emphasis: {
        focus: 'series' as const,
      },
      animationDuration: 680,
      animationDelay(idx: number) {
        return idx * 20 + sIdx * 35;
      },
      data: s.values.map(v => Number(v.toFixed(1))),
    };
  });

  return {
    tooltip: {
      ...baseTooltipStyle(),
      trigger: 'axis',
      axisPointer: {
        type: 'shadow',
        shadowStyle: { color: hexWithAlpha(chartNeutral.ink, 0.06) },
      },
      formatter(raw: unknown) {
        return formatWindowTooltip(raw, data.buckets, '小计', '2px');
      },
    },
    legend: {
      type: 'scroll',
      top: 4,
      left: 'center',
      icon: 'roundRect',
      itemWidth: 12,
      itemHeight: 10,
      textStyle: { color: chartNeutral.ink, fontSize: 13 },
    },
    grid: {
      left: 60,
      right: 18,
      top: 44,
      bottom: 30,
    },
    xAxis: {
      type: 'category',
      boundaryGap: true,
      data: xLabels,
      axisLine: { lineStyle: { color: chartNeutral.line } },
      axisTick: { alignWithLabel: true },
      axisLabel: { color: chartNeutral.muted, fontSize: 13 },
    },
    yAxis: {
      type: 'value',
      name: '时段伤害',
      nameTextStyle: { color: chartNeutral.muted, fontSize: 12 },
      axisLabel: { color: chartNeutral.muted, fontSize: 12, formatter: (v: number) => formatCompactDamage(v) },
      splitLine: { lineStyle: { color: chartNeutral.line, type: 'dashed' } },
    },
    series: barSeries,
  };
}
