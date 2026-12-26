import type { MarginalStatKey, SubstatMarginalResult } from '@leyline/engine';
import type { ChartOption } from '../../../shared/charts/echarts-engine';
import {
  baseTooltipStyle,
  chartNeutral,
  escapeTooltipHtml,
  formatCompactDamage,
  formatExactInteger,
  formatSharePct,
  toneColor,
  toneDeep,
  toneLight,
  verticalGradient,
} from '../../../shared/charts/echarts-theme';
import type { ChartTone } from '../../../shared/lib/workbench-labels';
import type {
  BuffChordGraphData,
  CritHeatmapData,
  TeamStatHeatmapData,
} from './chart-series';
import { statLabel } from './stat-gain-chart';

export function buildStatGainCurveOption(
  entries: readonly SubstatMarginalResult['entries'][number][],
  steps: readonly number[],
  activeRoll: number,
  toneMap: ReadonlyMap<MarginalStatKey, ChartTone>,
): ChartOption {
  const stepLabels = steps.map(step => String(step));
  const activeIdx = Math.max(0, steps.indexOf(activeRoll));

  const series = entries.map(entry => {
    const tone = toneMap.get(entry.stat) ?? 'anemo';
    const color = toneColor(tone);
    const byRoll = new Map(entry.curve.map(point => [point.rolls, point]));
    const data = steps.map(step => {
      const point = byRoll.get(step);
      return {
        value: point ? Number((point.cumulativeGain * 100).toFixed(3)) : null,
        rawPoint: point,
        stat: entry.stat,
      };
    });

    return {
      name: statLabel(entry.stat),
      type: 'line' as const,
      smooth: 0.32,
      symbol: 'circle',
      symbolSize: 6,
      lineStyle: {
        width: 2.2,
        color,
      },
      itemStyle: {
        color,
        borderColor: chartNeutral.raised,
        borderWidth: 1.5,
      },
      areaStyle: {
        color: verticalGradient(color, color, 0.09, 0),
      },
      emphasis: {
        focus: 'series' as const,
        lineStyle: { width: 3.2 },
        itemStyle: { borderWidth: 2 },
      },
      blur: {
        lineStyle: { opacity: 0.22 },
        itemStyle: { opacity: 0.25 },
        areaStyle: { opacity: 0.02 },
      },
      animationDuration: 760,
      data,
    };
  });

  if (series.length > 0 && stepLabels.length > 0) {
    (series[0] as Record<string, unknown>).markLine = {
      silent: true,
      symbol: 'none',
      lineStyle: {
        color: toneColor('hydro'),
        type: 'dashed',
        width: 1.5,
      },
      label: {
        show: true,
        formatter: `+${activeRoll} 条`,
        color: toneDeep('hydro'),
        fontSize: 12,
        fontWeight: 700,
      },
      data: [{ xAxis: activeIdx }],
    };
  }

  return {
    tooltip: {
      ...baseTooltipStyle(),
      trigger: 'axis',
      axisPointer: {
        type: 'line',
        lineStyle: { color: toneColor('hydro'), width: 1.5, type: 'dashed' },
      },
      formatter(raw: unknown) {
        const items = Array.isArray(raw) ? raw : [];
        if (!items.length) return '';
        const rollLabel = escapeTooltipHtml(String((items[0] as { axisValueLabel?: string }).axisValueLabel ?? ''));
        const rows = items
          .map(entry => {
            const item = entry as {
              color?: string;
              seriesName?: string;
              value?: number | null;
              data?: { rawPoint?: { damage?: number; marginalGain?: number } };
            };
            if (item.value == null || !Number.isFinite(Number(item.value))) {
              return { color: item.color ?? '', name: escapeTooltipHtml(item.seriesName ?? ''), val: Number.NEGATIVE_INFINITY, text: '—' };
            }
            const val = Number(item.value);
            const sign = val >= 0 ? '+' : '';
            const dmg = item.data?.rawPoint?.damage != null ? ` (${formatCompactDamage(item.data.rawPoint.damage)})` : '';
            return { color: item.color ?? '', name: escapeTooltipHtml(item.seriesName ?? ''), val, text: `${sign}${val.toFixed(2)}%${dmg}` };
          })
          .sort((a, b) => b.val - a.val);
        const body = rows.map(row => [
          '<div style="display:flex;align-items:center;justify-content:space-between;gap:14px">',
          `<span><i style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${row.color};margin-right:6px"></i>${row.name}</span>`,
          `<strong>${row.text}</strong></div>`,
        ].join('')).join('');
        return `<div style="font-weight:700;margin-bottom:4px">追加 ${rollLabel} 条词条</div>${body}`;
      },
    },
    grid: {
      left: 56,
      right: 18,
      top: 26,
      bottom: 28,
    },
    xAxis: {
      type: 'category',
      boundaryGap: false,
      data: stepLabels,
      axisLine: { lineStyle: { color: chartNeutral.line } },
      axisLabel: { color: chartNeutral.muted, fontSize: 13 },
    },
    yAxis: {
      type: 'value',
      axisLabel: {
        color: chartNeutral.muted,
        fontSize: 12,
        formatter: (v: number) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}%`,
      },
      splitLine: { lineStyle: { color: chartNeutral.line, type: 'dashed' } },
    },
    series,
  };
}

export function buildTeamStatHeatmapOption(matrix: TeamStatHeatmapData): ChartOption {
  return {
    tooltip: {
      ...baseTooltipStyle(),
      trigger: 'item',
      formatter(raw: unknown) {
        const p = raw as { data?: { actorName?: string; statLabel?: string; value?: [number, number, number]; delta?: number } };
        const gain = p.data?.value?.[2] ?? 0;
        const delta = p.data?.delta ?? 0;
        const title = `${escapeTooltipHtml(p.data?.actorName ?? '')} ${escapeTooltipHtml(p.data?.statLabel ?? '')}`;
        return [
          `<div style="font-weight:700;margin-bottom:4px">${title}</div>`,
          `<div>+1 词条提升：<strong>${gain >= 0 ? '+' : ''}${gain.toFixed(2)}%</strong></div>`,
          `<div>绝对增量：${delta >= 0 ? '+' : ''}${formatExactInteger(delta)}</div>`,
        ].join('');
      },
    },
    grid: {
      left: 84,
      right: 18,
      top: 16,
      bottom: 62,
    },
    xAxis: {
      type: 'category',
      data: matrix.stats.map(s => s.label),
      splitArea: { show: true, areaStyle: { color: [chartNeutral.surface, chartNeutral.canvas] } },
      axisLine: { lineStyle: { color: chartNeutral.line } },
      axisLabel: {
        color: chartNeutral.ink,
        fontSize: 12,
        interval: 0,
        rotate: matrix.stats.length > 6 ? 22 : 0,
      },
    },
    yAxis: {
      type: 'category',
      data: matrix.actors.map(a => a.actorName),
      inverse: true,
      axisLine: { lineStyle: { color: chartNeutral.line } },
      axisLabel: { color: chartNeutral.ink, fontSize: 13, fontWeight: 600 },
    },
    visualMap: {
      min: Math.min(0, matrix.min),
      max: matrix.max,
      orient: 'horizontal',
      left: 'center',
      bottom: 4,
      itemWidth: 12,
      itemHeight: 130,
      text: ['高收益', '低收益'],
      textStyle: { color: chartNeutral.muted, fontSize: 12 },
      inRange: {
        color: [chartNeutral.canvas, toneLight('anemo'), toneColor('anemo'), toneDeep('anemo')],
      },
    },
    series: [
      {
        id: 'team-stat-heatmap',
        type: 'heatmap',
        animationDuration: 720,
        label: {
          show: true,
          fontSize: 12,
          fontWeight: 700,
          formatter(raw: unknown) {
            const p = raw as { value?: [number, number, number] };
            const val = p.value?.[2] ?? 0;
            if (Math.abs(val) < 0.005) return '0%';
            return `${val > 0 ? '+' : ''}${val.toFixed(1)}%`;
          },
        },
        itemStyle: {
          borderColor: chartNeutral.surface,
          borderWidth: 2,
          borderRadius: 4,
        },
        emphasis: {
          itemStyle: {
            borderColor: chartNeutral.ink,
            borderWidth: 2,
          },
        },
        data: matrix.cells.map(cell => ({
          value: [cell.x, cell.y, cell.value],
          actorName: cell.actorName,
          statLabel: cell.statLabel,
          delta: cell.delta,
          label: {
            color: cell.value > matrix.max * 0.55 ? chartNeutral.raised : chartNeutral.ink,
          },
        })),
      },
    ],
  };
}

export function buildCritHeatmapOption(data: CritHeatmapData): ChartOption {
  const sameCell = Boolean(
    data.currentCoord
    && data.optimalCoord
    && data.currentCoord[0] === data.optimalCoord[0]
    && data.currentCoord[1] === data.optimalCoord[1],
  );
  const markers: { name: string; value: [number, number]; color: string; border: string; labelPosition?: 'top' | 'bottom' }[] = [];
  if (data.currentCoord) {
    markers.push({
      name: data.currentLabel,
      value: data.currentCoord,
      color: toneColor('pyro'),
      border: chartNeutral.raised,
      labelPosition: 'top',
    });
  }
  if (data.optimalCoord) {
    markers.push({
      name: data.optimalLabel,
      value: data.optimalCoord,
      color: toneDeep('geo'),
      border: chartNeutral.raised,
      labelPosition: sameCell ? 'bottom' : 'top',
    });
  }

  return {
    tooltip: {
      ...baseTooltipStyle(),
      trigger: 'item',
      formatter(raw: unknown) {
        const p = raw as {
          seriesType?: string;
          name?: string;
          data?: { critRate?: number; critDamage?: number; value?: [number, number, number] };
        };
        if (p.seriesType === 'scatter') {
          return `<div style="font-weight:700">${escapeTooltipHtml(p.name ?? '')}</div>`;
        }
        const cr = (p.data?.critRate ?? 0) * 100;
        const cd = (p.data?.critDamage ?? 0) * 100;
        const mult = p.data?.value?.[2] ?? 1;
        return `<div style="font-weight:700;margin-bottom:4px">暴击率 ${cr.toFixed(0)}% / 暴伤 ${cd.toFixed(0)}%</div><div>期望暴击倍率：<strong>×${mult.toFixed(3)}</strong></div>`;
      },
    },
    grid: {
      left: 56,
      right: 18,
      top: 18,
      bottom: 58,
    },
    xAxis: {
      type: 'category',
      name: '暴击率',
      nameLocation: 'middle',
      nameGap: 26,
      nameTextStyle: { color: chartNeutral.muted, fontSize: 12 },
      data: data.xLabels,
      axisLine: { lineStyle: { color: chartNeutral.line } },
      axisLabel: { color: chartNeutral.ink, fontSize: 12 },
    },
    yAxis: {
      type: 'category',
      name: '暴伤',
      nameTextStyle: { color: chartNeutral.muted, fontSize: 12 },
      data: data.yLabels,
      axisLine: { lineStyle: { color: chartNeutral.line } },
      axisLabel: { color: chartNeutral.ink, fontSize: 12 },
    },
    visualMap: {
      min: data.min,
      max: data.max,
      orient: 'horizontal',
      left: 'center',
      bottom: 2,
      itemWidth: 10,
      itemHeight: 120,
      text: ['高倍率', '低倍率'],
      textStyle: { color: chartNeutral.muted, fontSize: 12 },
      inRange: {
        color: [toneLight('hydro'), toneLight('anemo'), toneColor('anemo'), toneColor('geo'), toneColor('pyro')],
      },
    },
    series: [
      {
        id: 'crit-heatmap',
        type: 'heatmap',
        animationDuration: 720,
        itemStyle: {
          borderColor: chartNeutral.surface,
          borderWidth: 2,
          borderRadius: 4,
        },
        label: {
          show: true,
          fontSize: 11,
          fontWeight: 600,
          formatter(raw: unknown) {
            const p = raw as { value?: [number, number, number] };
            return `×${(p.value?.[2] ?? 1).toFixed(2)}`;
          },
        },
        data: data.cells.map(cell => ({
          value: [cell.x, cell.y, cell.multiplier],
          critRate: cell.critRate,
          critDamage: cell.critDamage,
          label: {
            color: cell.multiplier > (data.min + data.max) * 0.58 ? chartNeutral.raised : chartNeutral.ink,
          },
        })),
      },
      {
        name: '参考点',
        type: 'scatter',
        symbolSize: 14,
        z: 10,
        label: {
          show: true,
          position: 'top',
          distance: 6,
          backgroundColor: 'rgba(255, 254, 248, 0.92)',
          borderColor: chartNeutral.line,
          borderWidth: 1,
          borderRadius: 4,
          padding: [2, 6],
          color: chartNeutral.ink,
          fontSize: 12,
          fontWeight: 700,
          formatter: '{b}',
        },
        data: markers.map(m => ({
          name: m.name,
          value: m.value,
          label: m.labelPosition ? { position: m.labelPosition } : undefined,
          itemStyle: {
            color: m.color,
            borderColor: m.border,
            borderWidth: 2,
            shadowBlur: 8,
            shadowColor: 'rgba(40, 58, 54, 0.25)',
          },
        })),
      },
    ],
  };
}

/** Native ECharts 6 Chord Chart illustrating how buffs and sources amplify output roles. */
export function buildBuffChordOption(graph: BuffChordGraphData): ChartOption {
  const linkByPair = new Map(graph.links.map(link => [`${link.source}=>${link.target}`, link]));

  return {
    tooltip: {
      ...baseTooltipStyle(),
      trigger: 'item',
      formatter(raw: unknown) {
        const p = raw as {
          dataType?: 'node' | 'edge';
          name?: string;
          value?: number;
          data?: { source?: string; target?: string; value?: number; buffLabels?: string[] };
        };
        if (p.dataType === 'edge' && p.data) {
          const src = escapeTooltipHtml(p.data.source ?? '');
          const dst = escapeTooltipHtml(p.data.target ?? '');
          const val = Number(p.data.value ?? p.value ?? 0);
          const pct = graph.totalFlow > 0 ? formatSharePct(val / graph.totalFlow, 1) : '—';
          const info = linkByPair.get(`${p.data.source ?? ''}=>${p.data.target ?? ''}`);
          const labels = info?.buffLabels ?? p.data.buffLabels ?? [];
          const suffix = labels.length > 5 ? ` 等 ${labels.length} 项` : '';
          const buffsLine = labels.length
            ? `<div style="margin-top:4px;color:${chartNeutral.muted}">生效增益：${escapeTooltipHtml(labels.slice(0, 5).join('、'))}${suffix}</div>`
            : '';
          return `<div style="font-weight:700;margin-bottom:4px">${src} → ${dst}</div><div>增益贡献：<strong>+${formatExactInteger(val)}</strong>（占总贡献 ${pct}）</div>${buffsLine}`;
        }
        const name = escapeTooltipHtml(p.name ?? '');
        const related = graph.links.filter(link => link.source === p.name || link.target === p.name);
        const outSum = related.filter(l => l.source === p.name).reduce((s, l) => s + l.value, 0);
        const inSum = related.filter(l => l.target === p.name).reduce((s, l) => s + l.value, 0);
        const lines: string[] = [`<div style="font-weight:700;margin-bottom:4px">${name}</div>`];
        if (outSum > 0) lines.push(`<div>提供增益贡献：<strong>+${formatExactInteger(outSum)}</strong></div>`);
        if (inSum > 0) lines.push(`<div>获得增益贡献：<strong>+${formatExactInteger(inSum)}</strong></div>`);
        return lines.join('');
      },
    },
    legend: {
      type: 'scroll',
      bottom: 4,
      left: 'center',
      icon: 'roundRect',
      itemWidth: 12,
      itemHeight: 10,
      textStyle: { color: chartNeutral.ink, fontSize: 13 },
    },
    series: [
      {
        id: 'buff-chord',
        type: 'chord',
        clockwise: true,
        startAngle: 90,
        padAngle: 3,
        minAngle: 8,
        center: ['50%', '46%'],
        radius: ['56%', '64%'],
        animationDuration: 860,
        label: {
          show: true,
          position: 'outside',
          color: chartNeutral.ink,
          fontSize: 13,
          fontWeight: 600,
        },
        lineStyle: {
          color: 'gradient',
          opacity: 0.48,
        },
        emphasis: {
          focus: 'adjacency',
          lineStyle: {
            opacity: 0.88,
          },
        },
        blur: {
          lineStyle: {
            opacity: 0.1,
          },
        },
        data: graph.nodes.map(node => ({
          name: node.name,
          itemStyle: {
            color: toneColor(node.tone),
            borderColor: chartNeutral.surface,
            borderWidth: 1.5,
            borderRadius: 4,
          },
        })),
        links: graph.links
          .filter(link => Number.isFinite(link.value) && link.value > 0)
          .map(link => ({
            source: link.source,
            target: link.target,
            value: link.value,
            buffLabels: link.buffLabels,
          })),
      },
    ],
  };
}
