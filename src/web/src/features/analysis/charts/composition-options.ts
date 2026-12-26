import type { ChartOption } from '../../../components/charts/echarts-engine';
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
} from '../../../components/charts/echarts-theme';
import type { FormulaFormat } from '../../../domain/shared/formula-tree';
import type {
  CompositionSlice,
  HierarchyActorNode,
  SankeyGraphData,
} from './chart-composition';

function formatCompositionValue(value: number, format?: FormulaFormat, compact = false): string {
  if (!Number.isFinite(value)) return '—';
  if (format === 'percent') return `${(value * 100).toFixed(1)}%`;
  if (format === 'multiplier') return `×${value.toFixed(2)}`;
  if (format === 'raw') return value.toFixed(2);
  return compact ? formatCompactDamage(value) : formatExactInteger(value);
}

function formatHierarchyTooltip(raw: unknown, valueLabel: string, valueFormat?: FormulaFormat): string {
  const p = raw as {
    name?: string;
    value?: number;
    data?: { share?: number; actorShare?: number; hitCount?: number; actorName?: string };
  };
  const title = p.data?.actorName
    ? `${escapeTooltipHtml(p.data.actorName)} ${escapeTooltipHtml(p.name ?? '')}`
    : escapeTooltipHtml(p.name ?? '');
  const valText = formatCompositionValue(Number(p.value ?? 0), valueFormat);
  const totalPct = formatSharePct(p.data?.share ?? 0, 1);
  const shareLabel = p.data?.actorName ? `总占比 ${totalPct}` : totalPct;
  const actorLine = p.data?.actorShare != null
    ? `<div>占该角色：${formatSharePct(p.data.actorShare, 1)}</div>`
    : '';
  const hits = p.data?.hitCount != null ? `<div>命中数：${p.data.hitCount} 段</div>` : '';
  return `<div style="font-weight:700;margin-bottom:4px">${title}</div><div>${valueLabel}：<strong>${valText}</strong>（${shareLabel}）</div>${actorLine}${hits}`;
}

export function buildDonutOption(
  slices: readonly CompositionSlice[],
  centerTitle: string,
  centerValue: string,
  centerSub?: string,
  valueFormat?: FormulaFormat,
): ChartOption {
  const data = slices
    .filter(slice => Number.isFinite(slice.value) && slice.value > 0)
    .map(slice => ({
      name: slice.label,
      value: slice.value,
      share: slice.share,
      hitCount: slice.hitCount,
      actorId: slice.actorId,
      itemStyle: {
        color: toneColor(slice.tone),
        borderColor: chartNeutral.surface,
        borderWidth: 2,
        borderRadius: 6,
      },
    }));

  const valueLabel = valueFormat && valueFormat !== 'number' ? '数值' : '期望伤害';

  return {
    tooltip: {
      ...baseTooltipStyle(),
      trigger: 'item',
      formatter(raw: unknown) {
        const p = raw as { name?: string; value?: number; data?: { share?: number; hitCount?: number } };
        const name = escapeTooltipHtml(p.name ?? '');
        const valText = formatCompositionValue(Number(p.value ?? 0), valueFormat);
        const pct = formatSharePct(p.data?.share ?? 0, 1);
        const hits = p.data?.hitCount != null ? `<div>命中数：${p.data.hitCount} 段</div>` : '';
        return `<div style="font-weight:700;margin-bottom:4px">${name}</div><div>${valueLabel}：<strong>${valText}</strong>（${pct}）</div>${hits}`;
      },
    },
    legend: {
      type: 'scroll',
      bottom: 4,
      left: 'center',
      icon: 'roundRect',
      itemWidth: 12,
      itemHeight: 10,
      itemGap: 14,
      textStyle: {
        color: chartNeutral.ink,
        fontSize: 13,
      },
    },
    graphic: [
      {
        type: 'group',
        left: 'center',
        top: '44%',
        bounding: 'raw',
        children: [
          {
            type: 'text',
            top: -22,
            style: {
              text: centerTitle,
              textAlign: 'center',
              fill: chartNeutral.muted,
              fontSize: 13,
              fontWeight: 600,
            },
          },
          {
            type: 'text',
            top: 0,
            style: {
              text: centerValue,
              textAlign: 'center',
              fill: chartNeutral.ink,
              fontSize: 20,
              fontWeight: 700,
            },
          },
          ...(centerSub
            ? [{
                type: 'text',
                top: 26,
                style: {
                  text: centerSub,
                  textAlign: 'center',
                  fill: chartNeutral.muted,
                  fontSize: 12,
                  fontWeight: 600,
                },
              }]
            : []),
        ],
      },
    ],
    series: [
      {
        id: 'composition-main',
        name: centerTitle,
        type: 'pie',
        radius: ['46%', '74%'],
        center: ['50%', '45%'],
        avoidLabelOverlap: true,
        universalTransition: true,
        animationType: 'expansion',
        animationDuration: 760,
        label: {
          show: true,
          color: chartNeutral.ink,
          fontSize: 13,
          fontWeight: 600,
          formatter(raw: unknown) {
            const p = raw as { name?: string; percent?: number };
            if ((p.percent ?? 0) < 4) return '';
            return `${p.name ?? ''} ${(p.percent ?? 0).toFixed(1)}%`;
          },
        },
        labelLine: {
          length: 10,
          length2: 12,
          smooth: 0.25,
          lineStyle: { color: chartNeutral.line },
        },
        emphasis: {
          scale: true,
          scaleSize: 8,
          itemStyle: {
            shadowBlur: 16,
            shadowColor: 'rgba(40, 58, 54, 0.2)',
          },
        },
        data,
      },
    ],
  };
}

export function buildSunburstOption(hierarchy: readonly HierarchyActorNode[]): ChartOption {
  const data = hierarchy.map(actor => ({
    name: actor.name,
    value: actor.value,
    share: actor.share,
    hitCount: actor.hitCount,
    actorId: actor.actorId,
    itemStyle: {
      color: toneColor(actor.tone),
      borderColor: chartNeutral.surface,
      borderWidth: 2,
      borderRadius: 4,
    },
    children: actor.children.map((skill, idx) => ({
      name: skill.name,
      value: skill.value,
      share: skill.share,
      actorShare: skill.actorShare,
      hitCount: skill.hitCount,
      actorId: skill.actorId,
      actorName: skill.actorName,
      itemStyle: {
        color: idx % 2 === 0 ? hexWithAlpha(toneColor(actor.tone), 0.78) : hexWithAlpha(toneDeep(actor.tone), 0.72),
        borderColor: chartNeutral.surface,
        borderWidth: 1.5,
        borderRadius: 4,
      },
    })),
  }));

  return {
    tooltip: {
      ...baseTooltipStyle(),
      trigger: 'item',
      formatter(raw: unknown) {
        return formatHierarchyTooltip(raw, '期望伤害');
      },
    },
    series: [
      {
        id: 'composition-main',
        type: 'sunburst',
        radius: ['20%', '90%'],
        center: ['50%', '50%'],
        sort: 'desc',
        universalTransition: true,
        animationDuration: 820,
        emphasis: {
          focus: 'ancestor',
        },
        levels: [
          {},
          {
            r0: '20%',
            r: '52%',
            label: {
              rotate: 'tangential',
              color: chartNeutral.raised,
              fontSize: 13,
              fontWeight: 700,
              minAngle: 16,
            },
          },
          {
            r0: '54%',
            r: '90%',
            label: {
              align: 'right',
              color: chartNeutral.ink,
              fontSize: 12,
              fontWeight: 600,
              minAngle: 12,
              overflow: 'truncate',
              width: 82,
            },
          },
        ],
        data,
      },
    ],
  };
}

export function buildTreemapOption(
  hierarchy: readonly HierarchyActorNode[],
  flatSlices?: readonly CompositionSlice[],
  valueFormat?: FormulaFormat,
): ChartOption {
  const data = hierarchy.length > 0
    ? hierarchy.map(actor => ({
        name: actor.name,
        value: actor.value,
        share: actor.share,
        hitCount: actor.hitCount,
        actorId: actor.actorId,
        itemStyle: {
          color: toneDeep(actor.tone),
          borderColor: chartNeutral.surface,
          borderWidth: 2,
          gapWidth: 2,
          borderRadius: 2,
        },
        children: actor.children.map((skill, idx) => ({
          name: skill.name,
          value: skill.value,
          share: skill.share,
          actorShare: skill.actorShare,
          hitCount: skill.hitCount,
          actorId: skill.actorId,
          actorName: skill.actorName,
          itemStyle: {
            color: idx === 0
              ? toneColor(actor.tone)
              : idx % 2 === 1
                ? hexWithAlpha(toneColor(actor.tone), 0.85)
                : hexWithAlpha(toneDeep(actor.tone), 0.82),
            borderColor: chartNeutral.surface,
            borderWidth: 1.5,
            borderRadius: 2,
          },
        })),
      }))
    : (flatSlices ?? [])
        .filter(slice => Number.isFinite(slice.value) && slice.value > 0)
        .map(slice => ({
          name: slice.label,
          value: slice.value,
          share: slice.share,
          hitCount: slice.hitCount,
          itemStyle: {
            color: toneColor(slice.tone),
            borderColor: chartNeutral.surface,
            borderWidth: 2,
            borderRadius: 2,
          },
        }));

  const valueLabel = valueFormat && valueFormat !== 'number' ? '数值' : '期望伤害';

  return {
    tooltip: {
      ...baseTooltipStyle(),
      trigger: 'item',
      formatter(raw: unknown) {
        return formatHierarchyTooltip(raw, valueLabel, valueFormat);
      },
    },
    series: [
      {
        id: 'composition-main',
        name: '矩形树图',
        type: 'treemap',
        left: 8,
        right: 8,
        top: 8,
        bottom: 34,
        roam: false,
        squareRatio: 0.5 * (1 + Math.sqrt(5)),
        visibleMin: 200,
        universalTransition: true,
        animationDuration: 760,
        breadcrumb: {
          show: true,
          bottom: 4,
          height: 24,
          itemStyle: {
            color: chartNeutral.canvas,
            borderColor: chartNeutral.line,
            borderWidth: 1,
            borderRadius: 4,
            textStyle: {
              color: chartNeutral.ink,
              fontSize: 13,
              fontWeight: 600,
            },
          },
        },
        upperLabel: {
          show: hierarchy.length > 0,
          height: 24,
          color: chartNeutral.raised,
          fontSize: 13,
          fontWeight: 700,
          padding: [0, 6],
        },
        label: {
          show: true,
          position: 'insideTopLeft',
          distance: 6,
          color: chartNeutral.raised,
          fontSize: 13,
          fontWeight: 600,
          lineHeight: 18,
          formatter(raw: unknown) {
            const p = raw as { name?: string; value?: number; data?: { share?: number } };
            const pct = p.data?.share != null ? formatSharePct(p.data.share, 1) : '';
            const valText = p.value != null ? formatCompositionValue(Number(p.value), valueFormat, true) : '';
            return [p.name ?? '', pct ? `${valText} (${pct})` : valText].filter(Boolean).join('\n');
          },
        },
        itemStyle: {
          borderColor: chartNeutral.surface,
        },
        levels: [
          {
            itemStyle: {
              borderColor: chartNeutral.surface,
              borderWidth: 3,
              gapWidth: 3,
            },
          },
          {
            itemStyle: {
              borderColor: chartNeutral.surface,
              borderWidth: 2,
              gapWidth: 2,
            },
            upperLabel: {
              show: true,
            },
          },
          {
            itemStyle: {
              borderColor: chartNeutral.surface,
              borderWidth: 1.5,
              gapWidth: 1,
            },
          },
        ],
        data,
      },
    ],
  };
}

export function buildSankeyOption(graph: SankeyGraphData): ChartOption {
  const displayById = new Map(graph.nodes.map(node => [node.name, node.displayName]));

  return {
    tooltip: {
      ...baseTooltipStyle(),
      trigger: 'item',
      formatter(raw: unknown) {
        const p = raw as {
          dataType?: 'node' | 'edge';
          name?: string;
          value?: number;
          data?: { displayName?: string; sourceLabel?: string; targetLabel?: string; value?: number };
        };
        if (p.dataType === 'edge') {
          const src = escapeTooltipHtml(p.data?.sourceLabel ?? '');
          const dst = escapeTooltipHtml(p.data?.targetLabel ?? '');
          const val = Number(p.data?.value ?? p.value ?? 0);
          const pct = graph.totalValue > 0 ? formatSharePct(val / graph.totalValue, 1) : '—';
          return `<div style="font-weight:700;margin-bottom:4px">${src} → ${dst}</div><div>流量：<strong>${formatExactInteger(val)}</strong>（${pct}）</div>`;
        }
        const label = escapeTooltipHtml(p.data?.displayName ?? displayById.get(p.name ?? '') ?? p.name ?? '');
        const val = Number(p.value ?? 0);
        const pct = graph.totalValue > 0 ? formatSharePct(val / graph.totalValue, 1) : '—';
        return `<div style="font-weight:700;margin-bottom:4px">${label}</div><div>汇总：<strong>${formatExactInteger(val)}</strong>（${pct}）</div>`;
      },
    },
    series: [
      {
        id: 'composition-sankey',
        type: 'sankey',
        left: 14,
        right: 96,
        top: 16,
        bottom: 16,
        nodeWidth: 16,
        nodeGap: 12,
        draggable: false,
        layoutIterations: 32,
        animationDuration: 850,
        emphasis: {
          focus: 'adjacency',
          lineStyle: {
            opacity: 0.8,
          },
        },
        label: {
          color: chartNeutral.ink,
          fontSize: 13,
          fontWeight: 600,
          formatter(raw: unknown) {
            const p = raw as { name?: string; data?: { displayName?: string } };
            return p.data?.displayName ?? displayById.get(p.name ?? '') ?? p.name ?? '';
          },
        },
        lineStyle: {
          color: 'gradient',
          curveness: 0.48,
          opacity: 0.42,
        },
        data: graph.nodes.map(node => ({
          name: node.name,
          displayName: node.displayName,
          depth: node.depth,
          actorId: node.actorId,
          itemStyle: {
            color: toneColor(node.tone),
            borderColor: toneDeep(node.tone),
            borderWidth: 1,
            borderRadius: 3,
          },
          label: {
            position: 'right',
          },
        })),
        links: graph.links
          .filter(link => Number.isFinite(link.value) && link.value > 0)
          .map(link => ({
            source: link.source,
            target: link.target,
            value: link.value,
            sourceLabel: link.sourceLabel,
            targetLabel: link.targetLabel,
          })),
      },
    ],
  };
}

export function formatZoneCenterValue(total: number, format: FormulaFormat): string {
  return formatCompositionValue(total, format, true);
}
