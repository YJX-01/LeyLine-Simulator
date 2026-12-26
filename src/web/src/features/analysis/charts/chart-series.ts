import type {
  CritBalanceSummary,
  DamageAnalysisActorMarginal,
  EffectAttributionResult,
  MarginalStatKey,
} from '@leyline/engine';
import type { ChartTone } from '../../../shared/charts/echarts-theme';
import { realElementLabel } from '../../../shared/lib/workbench-labels';
import type { TimelineDamageSelectionSummary } from '../../../entities/project/timeline';
import {
  CATEGORY_META,
  STAT_LABELS,
  elementToChartTone,
  formulaToneToChartTone,
  resolveDistinctActorTones,
} from './chart-composition';

interface TimelineBucket {
  index: number;
  startMs: number;
  endMs: number;
  centerSec: number;
  label: string;
  totalDamage: number;
  cumulativeDamage: number;
  windowDps: number;
  hitCount: number;
}

interface TimelineEvolutionSeries {
  key: string;
  name: string;
  tone: ChartTone;
  values: number[];
  cumulative: number[];
  total: number;
}

export interface TimelineEvolutionData {
  bucketMs: number;
  buckets: TimelineBucket[];
  series: TimelineEvolutionSeries[];
}

export type TimelineEvolutionGroupBy = 'actor' | 'element';

function pickBucketWidthMs(durationMs: number): number {
  if (durationMs <= 6000) return 500;
  if (durationMs <= 20000) return 1000;
  if (durationMs <= 45000) return 2000;
  return Math.max(2000, Math.ceil(durationMs / 24 / 1000) * 1000);
}

function formatBucketLabel(startMs: number): string {
  const sec = startMs / 1000;
  return Number.isInteger(sec) ? `${sec}s` : `${sec.toFixed(1)}s`;
}

export function buildTimelineEvolution(
  summary: TimelineDamageSelectionSummary | null | undefined,
  groupBy: TimelineEvolutionGroupBy = 'actor',
): TimelineEvolutionData {
  if (!summary || !summary.hits.length || summary.totalExpectedDamage <= 0) {
    return { bucketMs: 1000, buckets: [], series: [] };
  }

  const startMs = summary.startMs ?? summary.hits[0].timeMs;
  const rawEndMs = summary.endMs ?? summary.hits[summary.hits.length - 1].timeMs;
  const spanMs = Math.max(rawEndMs - startMs, 1000);
  const bucketMs = pickBucketWidthMs(spanMs);
  const bucketCount = Math.max(1, Math.min(48, Math.ceil(spanMs / bucketMs) + (rawEndMs === startMs ? 0 : 1)));

  const buckets: TimelineBucket[] = Array.from({ length: bucketCount }, (_, index) => {
    const bStart = startMs + index * bucketMs;
    const bEnd = bStart + bucketMs;
    return {
      index,
      startMs: bStart,
      endMs: bEnd,
      centerSec: Number(((bStart + bucketMs / 2) / 1000).toFixed(2)),
      label: formatBucketLabel(bStart),
      totalDamage: 0,
      cumulativeDamage: 0,
      windowDps: 0,
      hitCount: 0,
    };
  });

  const actorTones = resolveDistinctActorTones(summary.byActor);
  const seriesMap = new Map<string, TimelineEvolutionSeries>();

  for (const hit of summary.hits) {
    if (hit.expectedDamage == null || hit.expectedDamage <= 0) continue;
    const idx = Math.max(0, Math.min(bucketCount - 1, Math.floor((hit.timeMs - startMs) / bucketMs)));
    buckets[idx].totalDamage += hit.expectedDamage;
    buckets[idx].hitCount += 1;

    const sKey = groupBy === 'actor' ? hit.actorId : (hit.element ?? 'physical');
    const sName = groupBy === 'actor' ? hit.actorName : `${realElementLabel(hit.element ?? 'physical')}伤害`;
    const sTone = groupBy === 'actor'
      ? (actorTones.get(hit.actorId) ?? elementToChartTone(hit.element))
      : (sKey === 'physical' ? 'neutral' : elementToChartTone(hit.element));

    let entry = seriesMap.get(sKey);
    if (!entry) {
      entry = {
        key: sKey,
        name: sName,
        tone: sTone,
        values: new Array<number>(bucketCount).fill(0),
        cumulative: new Array<number>(bucketCount).fill(0),
        total: 0,
      };
      seriesMap.set(sKey, entry);
    }
    entry.values[idx] += hit.expectedDamage;
    entry.total += hit.expectedDamage;
  }

  let runningTotal = 0;
  for (const bucket of buckets) {
    runningTotal += bucket.totalDamage;
    bucket.cumulativeDamage = runningTotal;
    bucket.windowDps = bucket.totalDamage / (bucketMs / 1000);
  }

  const series = [...seriesMap.values()].sort((a, b) => b.total - a.total);
  for (const s of series) {
    let run = 0;
    for (let i = 0; i < bucketCount; i++) {
      run += s.values[i];
      s.cumulative[i] = run;
    }
  }

  return { bucketMs, buckets, series };
}

export interface TeamStatHeatmapData {
  actors: { actorId: string; actorName: string }[];
  stats: { key: MarginalStatKey; label: string }[];
  cells: {
    x: number;
    y: number;
    value: number;
    delta: number;
    actorName: string;
    statLabel: string;
  }[];
  min: number;
  max: number;
}

export function buildTeamStatHeatmap(
  actorBreakdowns: readonly DamageAnalysisActorMarginal[] | null | undefined,
): TeamStatHeatmapData {
  if (!actorBreakdowns?.length) {
    return { actors: [], stats: [], cells: [], min: 0, max: 0 };
  }

  const statMax = new Map<MarginalStatKey, number>();
  for (const actor of actorBreakdowns) {
    for (const entry of actor.marginal.entries) {
      if (!Number.isFinite(entry.singleRollGain)) continue;
      const prev = statMax.get(entry.stat) ?? Number.NEGATIVE_INFINITY;
      if (entry.singleRollGain > prev) statMax.set(entry.stat, entry.singleRollGain);
    }
  }

  const stats = [...statMax.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([key]) => ({ key, label: STAT_LABELS[key] ?? key }));

  const actors = actorBreakdowns.map(item => ({ actorId: item.actorId, actorName: item.actorName }));
  const cells: TeamStatHeatmapData['cells'] = [];
  let min = 0;
  let max = 0;

  actorBreakdowns.forEach((actor, y) => {
    const entryMap = new Map(actor.marginal.entries.map(entry => [entry.stat, entry]));
    stats.forEach((stat, x) => {
      const entry = entryMap.get(stat.key);
      const rawGain = entry && Number.isFinite(entry.singleRollGain) ? entry.singleRollGain : 0;
      const gainPct = Number((rawGain * 100).toFixed(2));
      const delta = entry && Number.isFinite(entry.singleRollDelta) ? entry.singleRollDelta : 0;
      if (gainPct < min) min = gainPct;
      if (gainPct > max) max = gainPct;
      cells.push({
        x,
        y,
        value: gainPct,
        delta,
        actorName: actor.actorName,
        statLabel: stat.label,
      });
    });
  });

  return { actors, stats, cells, min, max: Math.max(max, 0.1) };
}

export interface CritHeatmapData {
  xLabels: string[];
  yLabels: string[];
  cells: {
    x: number;
    y: number;
    critRate: number;
    critDamage: number;
    multiplier: number;
  }[];
  currentCoord: [number, number] | null;
  optimalCoord: [number, number] | null;
  currentLabel: string;
  optimalLabel: string;
  min: number;
  max: number;
}

export function buildCritBalanceHeatmap(critBalance: CritBalanceSummary | null | undefined): CritHeatmapData | null {
  if (!critBalance || !critBalance.crittable) return null;

  const crSteps = [0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0];
  const rawCr = critBalance.effectiveCritRate ?? critBalance.critRate;
  const rawCd = critBalance.critDamage;
  const curCr = rawCr != null && Number.isFinite(rawCr) ? rawCr : 0.5;
  const curCd = rawCd != null && Number.isFinite(rawCd) ? Math.max(0, rawCd) : 1.0;
  const optCr = critBalance.optimalCritRate != null && Number.isFinite(critBalance.optimalCritRate)
    ? critBalance.optimalCritRate
    : null;
  const optCd = critBalance.optimalCritDamage != null && Number.isFinite(critBalance.optimalCritDamage)
    ? Math.max(0, critBalance.optimalCritDamage)
    : null;
  const maxCdAxis = Math.max(2.6, Math.ceil((Math.max(curCd, optCd ?? 1.5) + 0.3) * 5) / 5);
  const cdMin = 0.6;
  const cdCount = 8;
  const cdStep = (maxCdAxis - cdMin) / (cdCount - 1);
  const cdSteps = Array.from({ length: cdCount }, (_, i) => Number((cdMin + i * cdStep).toFixed(2)));

  const xLabels = crSteps.map(v => `${Math.round(v * 100)}%`);
  const yLabels = cdSteps.map(v => `${Math.round(v * 100)}%`);

  const cells: CritHeatmapData['cells'] = [];
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;

  cdSteps.forEach((cd, y) => {
    crSteps.forEach((cr, x) => {
      const mult = Number((1 + Math.min(1, Math.max(0, cr)) * Math.max(0, cd)).toFixed(3));
      if (mult < min) min = mult;
      if (mult > max) max = mult;
      cells.push({ x, y, critRate: cr, critDamage: cd, multiplier: mult });
    });
  });

  const nearestIdx = (arr: number[], target: number) => {
    let best = 0;
    let bestDist = Number.POSITIVE_INFINITY;
    arr.forEach((val, idx) => {
      const dist = Math.abs(val - target);
      if (dist < bestDist) {
        bestDist = dist;
        best = idx;
      }
    });
    return best;
  };

  const currentCoord: [number, number] = [
    nearestIdx(crSteps, curCr),
    nearestIdx(cdSteps, curCd),
  ];
  const optimalCoord: [number, number] | null = optCr != null && optCd != null
    ? [nearestIdx(crSteps, optCr), nearestIdx(cdSteps, optCd)]
    : null;

  return {
    xLabels,
    yLabels,
    cells,
    currentCoord,
    optimalCoord,
    currentLabel: `当前 ${(curCr * 100).toFixed(1)}% / ${(curCd * 100).toFixed(1)}%`,
    optimalLabel: optCr != null && optCd != null
      ? `参考 ${(optCr * 100).toFixed(1)}% / ${(optCd * 100).toFixed(1)}%`
      : '',
    min,
    max,
  };
}

export type BuffChordMode = 'source' | 'buff';

interface BuffChordNode {
  name: string;
  tone: ChartTone;
  role: 'provider' | 'recipient' | 'both';
}

interface BuffChordLink {
  source: string;
  target: string;
  value: number;
  buffCount: number;
  buffLabels: string[];
}

export interface BuffChordGraphData {
  nodes: BuffChordNode[];
  links: BuffChordLink[];
  totalFlow: number;
}

/**
 * Build a Chord diagram graph showing how buffs/sources amplify output actors or the active hit.
 * - Timeline multi-hit: connects buff provider (or individual buff) -> amplified output actor using exact counterfactual `recordDeltas`.
 * - Single-hit: connects buff provider (or individual buff) -> target actor (or category -> target) using `damageDelta`.
 */
export function buildBuffChordGraph(
  attributions: EffectAttributionResult | null | undefined,
  summary: TimelineDamageSelectionSummary | null | undefined,
  options?: {
    mode?: BuffChordMode;
    fallbackRecipientName?: string;
    maxBuffNodes?: number;
  },
): BuffChordGraphData {
  if (!attributions?.entries.length) {
    return { nodes: [], links: [], totalFlow: 0 };
  }

  const mode: BuffChordMode = options?.mode ?? 'source';
  const maxBuffNodes = options?.maxBuffNodes ?? 12;
  const positiveEntries = attributions.entries
    .filter(entry => Number.isFinite(entry.damageDelta) && entry.damageDelta > 0)
    .sort((a, b) => b.damageDelta - a.damageDelta);

  if (!positiveEntries.length) {
    return { nodes: [], links: [], totalFlow: 0 };
  }

  const actorTones = summary?.byActor.length
    ? resolveDistinctActorTones(summary.byActor)
    : new Map<string, ChartTone>();
  const actorNameById = new Map<string, string>();
  const actorIdByName = new Map<string, string>();
  for (const row of summary?.byActor ?? []) {
    actorNameById.set(row.actorId, row.actorName);
    actorIdByName.set(row.actorName, row.actorId);
  }
  const hitOwnerByRecord = new Map<string, { actorId: string; actorName: string }>();
  for (const hit of summary?.hits ?? []) {
    hitOwnerByRecord.set(hit.recordId, { actorId: hit.actorId, actorName: hit.actorName });
  }

  const fallbackRecipient = options?.fallbackRecipientName?.trim()
    || summary?.byActor[0]?.actorName
    || '当前命中';

  const nodeMap = new Map<string, BuffChordNode>();
  const linkMap = new Map<string, { source: string; target: string; value: number; labels: Set<string> }>();

  const registerNode = (name: string, tone: ChartTone, role: 'provider' | 'recipient') => {
    const existing = nodeMap.get(name);
    if (!existing) {
      nodeMap.set(name, { name, tone, role });
      return;
    }
    if (existing.role !== role) {
      existing.role = 'both';
    }
  };

  const addFlow = (source: string, target: string, value: number, buffLabel: string) => {
    if (!Number.isFinite(value) || value <= 0) return;
    const key = `${source}=>${target}`;
    const existing = linkMap.get(key);
    if (existing) {
      existing.value += value;
      existing.labels.add(buffLabel);
    } else {
      linkMap.set(key, { source, target, value, labels: new Set([buffLabel]) });
    }
  };

  const selectedEntries = mode === 'buff' ? positiveEntries.slice(0, maxBuffNodes) : positiveEntries;

  // Detect duplicate buff labels in 'buff' mode so distinct sources don't silently merge into one node.
  const buffLabelCounts = new Map<string, number>();
  if (mode === 'buff') {
    for (const entry of selectedEntries) {
      buffLabelCounts.set(entry.label, (buffLabelCounts.get(entry.label) ?? 0) + 1);
    }
  }

  /** Avoid ECharts 6 ChordChart self-loops (`source === target`) which distort arc angles. */
  const resolveRecipientName = (rawTarget: string, sourceName: string): string =>
    rawTarget === sourceName ? `${rawTarget} 输出` : rawTarget;

  selectedEntries.forEach((entry, idx) => {
    const catMeta = CATEGORY_META[entry.category ?? 'character'] ?? { label: '其他增益', tone: 'neutral' as ChartTone };
    const sourceRaw = entry.source?.trim() || catMeta.label;
    const providerActorId = actorIdByName.get(sourceRaw);
    const providerTone = providerActorId
      ? (actorTones.get(providerActorId) ?? formulaToneToChartTone(entry.tone ?? catMeta.tone, idx))
      : formulaToneToChartTone(entry.tone ?? catMeta.tone, idx);

    let sourceNodeName = sourceRaw;
    if (mode === 'buff') {
      const hasDup = (buffLabelCounts.get(entry.label) ?? 0) > 1;
      const baseLabel = hasDup && sourceRaw && sourceRaw !== entry.label
        ? `${entry.label} (${sourceRaw})`
        : entry.label;
      sourceNodeName = actorIdByName.has(baseLabel) ? `${baseLabel} 增益` : baseLabel;
    }

    registerNode(sourceNodeName, providerTone, 'provider');

    const recordDeltas = entry.recordDeltas;
    const deltaKeys = recordDeltas ? Object.keys(recordDeltas) : [];

    if (deltaKeys.length > 0 && hitOwnerByRecord.size > 0) {
      const perActor = new Map<string, { actorName: string; tone: ChartTone; delta: number }>();
      for (const recId of deltaKeys) {
        const d = recordDeltas![recId];
        if (!Number.isFinite(d) || d <= 0) continue;
        const owner = hitOwnerByRecord.get(recId);
        if (!owner) continue;
        const tone = actorTones.get(owner.actorId) ?? elementToChartTone(undefined, idx);
        const prev = perActor.get(owner.actorId);
        if (prev) prev.delta += d;
        else perActor.set(owner.actorId, { actorName: owner.actorName, tone, delta: d });
      }

      if (perActor.size > 0) {
        for (const item of perActor.values()) {
          const targetName = resolveRecipientName(item.actorName, sourceNodeName);
          registerNode(targetName, item.tone, 'recipient');
          addFlow(sourceNodeName, targetName, item.delta, entry.label);
        }
        return;
      }
    }

    const targetName = resolveRecipientName(fallbackRecipient, sourceNodeName);
    const targetActorId = actorIdByName.get(fallbackRecipient);
    const targetTone = targetActorId ? (actorTones.get(targetActorId) ?? 'anemo') : 'anemo';
    registerNode(targetName, targetTone, 'recipient');
    addFlow(sourceNodeName, targetName, entry.damageDelta, entry.label);
  });

  const links: BuffChordLink[] = [...linkMap.values()]
    .map(item => ({
      source: item.source,
      target: item.target,
      value: item.value,
      buffCount: item.labels.size,
      buffLabels: [...item.labels],
    }))
    .sort((a, b) => b.value - a.value);

  const totalFlow = links.reduce((sum, link) => sum + link.value, 0);

  return {
    nodes: [...nodeMap.values()],
    links,
    totalFlow,
  };
}
