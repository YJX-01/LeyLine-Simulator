import { describe, expect, it } from 'vitest';
import type { CritBalanceSummary, EffectAttributionResult } from '@leyline/engine';
import {
  buildSingleHitSankey,
  buildSingleHitZoneSlices,
  buildTimelineCompositionSlices,
  buildTimelineHierarchy,
  buildTimelineSankey,
} from '../../../../src/web/src/domain/analysis/chart-composition';
import {
  buildBuffChordGraph,
  buildCritBalanceHeatmap,
  buildTeamStatHeatmap,
  buildTimelineEvolution,
} from '../../../../src/web/src/domain/analysis/chart-series';
import {
  defaultAnalysisPanelOrder,
  moveAnalysisPanel,
  normalizeAnalysisPanelOrder,
  reorderAnalysisPanel,
} from '../../../../src/web/src/domain/analysis/panel-order';
import type { FormulaNode } from '../../../../src/web/src/domain/shared/formula-tree';
import type { TimelineDamageSelectionSummary } from '../../../../src/web/src/domain/timeline';

const sampleSummary: TimelineDamageSelectionSummary = {
  recordIds: ['h1', 'h2', 'h3', 'h4'],
  hitCount: 4,
  knownCount: 4,
  totalExpectedDamage: 100_000,
  startMs: 0,
  endMs: 4000,
  durationMs: 4000,
  dps: 25_000,
  byActor: [
    { actorId: 'a1', actorName: '胡桃', element: 'pyro', hitCount: 2, knownCount: 2, expectedDamage: 65_000, share: 0.65 },
    { actorId: 'a2', actorName: '行秋', element: 'hydro', hitCount: 2, knownCount: 2, expectedDamage: 35_000, share: 0.35 },
  ],
  bySkill: [
    { key: 'a1|charged', actorId: 'a1', actorName: '胡桃', element: 'pyro', label: '重击', hitCount: 1, knownCount: 1, expectedDamage: 45_000, share: 0.45 },
    { key: 'a1|burst', actorId: 'a1', actorName: '胡桃', element: 'pyro', label: '安神秘法', hitCount: 1, knownCount: 1, expectedDamage: 20_000, share: 0.2 },
    { key: 'a2|burst', actorId: 'a2', actorName: '行秋', element: 'hydro', label: '裁雨留虹', hitCount: 2, knownCount: 2, expectedDamage: 35_000, share: 0.35 },
  ],
  byElement: [
    { key: 'pyro', label: '火伤害', element: 'pyro', hitCount: 2, knownCount: 2, expectedDamage: 65_000, share: 0.65 },
    { key: 'hydro', label: '水伤害', element: 'hydro', hitCount: 2, knownCount: 2, expectedDamage: 35_000, share: 0.35 },
  ],
  byReaction: [
    { key: 'vaporize', label: '蒸发', element: 'pyro', hitCount: 2, knownCount: 2, expectedDamage: 65_000, share: 0.65 },
    { key: 'direct', label: '直伤', element: 'hydro', hitCount: 2, knownCount: 2, expectedDamage: 35_000, share: 0.35 },
  ],
  hits: [
    { recordId: 'h1', timeMs: 500, actorId: 'a2', actorName: '行秋', skillKey: 'a2|burst', skillLabel: '裁雨留虹', element: 'hydro', reactionKey: 'direct', reactionLabel: '直伤', label: '剑雨', expectedDamage: 15_000, evaluatedCritMode: 'expected', share: 0.15 },
    { recordId: 'h2', timeMs: 1200, actorId: 'a1', actorName: '胡桃', skillKey: 'a1|charged', skillLabel: '重击', element: 'pyro', reactionKey: 'vaporize', reactionLabel: '蒸发', label: '重击', expectedDamage: 45_000, evaluatedCritMode: 'expected', share: 0.45 },
    { recordId: 'h3', timeMs: 2600, actorId: 'a2', actorName: '行秋', skillKey: 'a2|burst', skillLabel: '裁雨留虹', element: 'hydro', reactionKey: 'direct', reactionLabel: '直伤', label: '剑雨', expectedDamage: 20_000, evaluatedCritMode: 'expected', share: 0.2 },
    { recordId: 'h4', timeMs: 3800, actorId: 'a1', actorName: '胡桃', skillKey: 'a1|burst', skillLabel: '安神秘法', element: 'pyro', reactionKey: 'vaporize', reactionLabel: '蒸发', label: '安神秘法', expectedDamage: 20_000, evaluatedCritMode: 'expected', share: 0.2 },
  ],
};

describe('analysis chart data builders', () => {
  it('builds timeline composition slices and treemap/sunburst hierarchy', () => {
    const actorSlices = buildTimelineCompositionSlices(sampleSummary, 'actor');
    expect(actorSlices).toHaveLength(2);
    expect(actorSlices[0].tone).toBe('pyro');
    expect(actorSlices[1].tone).toBe('hydro');

    const elementSlices = buildTimelineCompositionSlices(sampleSummary, 'element');
    expect(elementSlices.map(s => s.label)).toEqual(['火伤害', '水伤害']);

    const reactionSlices = buildTimelineCompositionSlices(sampleSummary, 'reaction');
    expect(reactionSlices.map(s => s.label)).toEqual(['蒸发', '直伤']);

    const hierarchy = buildTimelineHierarchy(sampleSummary);
    expect(hierarchy).toHaveLength(2);
    expect(hierarchy[0].children).toHaveLength(2);
    expect(hierarchy[0].children[0].actorShare).toBeCloseTo(45_000 / 65_000, 5);
  });

  it('builds acyclic timeline Sankey graph conserving total expected damage', () => {
    const sankey = buildTimelineSankey(sampleSummary);
    expect(sankey.totalValue).toBe(100_000);
    const totalInbound = sankey.links
      .filter(link => link.target === 'total:all')
      .reduce((sum, link) => sum + link.value, 0);
    expect(totalInbound).toBeCloseTo(100_000, 3);
    const nodeDepth = new Map(sankey.nodes.map(node => [node.name, node.depth]));
    for (const link of sankey.links) {
      expect(nodeDepth.get(link.source)!).toBeLessThan(nodeDepth.get(link.target)!);
    }
  });

  it('builds timeline evolution gradient stacked area, cumulative area, and contiguous stacked bar data', () => {
    const evolution = buildTimelineEvolution(sampleSummary, 'actor');
    expect(evolution.buckets.length).toBeGreaterThan(1);
    expect(evolution.buckets[evolution.buckets.length - 1].cumulativeDamage).toBeCloseTo(100_000, 3);
    const totalFromBuckets = evolution.buckets.reduce((sum, b) => sum + b.totalDamage, 0);
    expect(totalFromBuckets).toBeCloseTo(100_000, 3);
  });

  it('builds single-hit formula zones, Sankey, and crit heatmap', () => {
    const tree: FormulaNode = {
      id: 'root',
      label: '期望伤害',
      kind: 'product',
      value: 18_000,
      format: 'number',
      children: [
        {
          id: 'base',
          label: '基础伤害',
          kind: 'sum',
          tone: 'base',
          value: 10_000,
          format: 'number',
          children: [
            { id: 'skill', label: '技能倍率', kind: 'leaf', tone: 'base', source: '角色', value: 8000, format: 'number' },
            { id: 'flat', label: '附加伤害', kind: 'leaf', tone: 'flat', source: '队友', value: 2000, format: 'number' },
          ],
        },
        {
          id: 'bonus',
          label: '增伤区',
          kind: 'sum',
          tone: 'bonus',
          value: 2.0,
          format: 'multiplier',
          children: [
            { id: 'b1', label: '基础', kind: 'leaf', tone: 'white', value: 1.0, format: 'multiplier' },
            { id: 'b2', label: '元素杯', kind: 'leaf', tone: 'artifact', source: '圣遗物', value: 0.466, format: 'percent' },
            { id: 'b3', label: '增伤增益', kind: 'leaf', tone: 'buff', source: '万叶', value: 0.534, format: 'percent' },
          ],
        },
        { id: 'crit', label: '暴击区', kind: 'leaf', tone: 'crit', value: 1.8, format: 'multiplier' },
        { id: 'def', label: '防御区', kind: 'leaf', tone: 'defense', value: 0.5, format: 'multiplier' },
      ],
    };

    const zones = buildSingleHitZoneSlices(tree);
    expect(zones.length).toBe(2);
    expect(zones[0].slices.reduce((sum, s) => sum + s.share, 0)).toBeCloseTo(1, 5);

    const sankey = buildSingleHitSankey(tree);
    expect(sankey.links.length).toBeGreaterThan(0);

    const crit: CritBalanceSummary = {
      crittable: true,
      guaranteedCrit: false,
      critRate: 0.72,
      effectiveCritRate: 0.72,
      critDamage: 1.65,
      nonCritDamage: 10_000,
      expectedDamage: 21_880,
      critDamageValue: 26_500,
      critValueScore: 3.09,
      optimalCritRate: 0.7725,
      optimalCritDamage: 1.545,
      efficiency: 0.997,
    };
    const heatmap = buildCritBalanceHeatmap(crit);
    expect(heatmap).not.toBeNull();
    expect(heatmap!.cells.length).toBe(9 * 8);
    expect(heatmap!.currentCoord).not.toBeNull();
    expect(heatmap!.optimalCoord).not.toBeNull();
  });

  it('builds buff chord graph (by source and by buff) and team stat heatmap', () => {
    const attributions: EffectAttributionResult = {
      baseDamage: 100_000,
      recordCount: 4,
      entries: [
        {
          id: 'e1',
          label: '美妙旅程',
          source: '班尼特',
          category: 'character',
          tone: 'pyro',
          withoutDamage: 85_000,
          damageDelta: 15_000,
          gainRatio: 0.176,
          shareRatio: 0.15,
          affectedRecordCount: 2,
          totalRecordCount: 4,
          affectedRecordIds: ['h2', 'h4'],
          recordDeltas: { h2: 10_000, h4: 5_000 },
        },
        {
          id: 'e2',
          label: '风套减抗',
          source: '万叶',
          category: 'artifact',
          tone: 'anemo',
          withoutDamage: 88_000,
          damageDelta: 12_000,
          gainRatio: 0.136,
          shareRatio: 0.12,
          affectedRecordCount: 2,
          totalRecordCount: 4,
          affectedRecordIds: ['h1', 'h2'],
          recordDeltas: { h1: 4_000, h2: 8_000 },
        },
      ],
    };

    const bySource = buildBuffChordGraph(attributions, sampleSummary, { mode: 'source' });
    expect(bySource.totalFlow).toBe(27_000);
    expect(bySource.links).toHaveLength(3);
    expect(bySource.links[0]).toMatchObject({ source: '班尼特', target: '胡桃', value: 15_000 });
    expect(bySource.links.find(l => l.source === '万叶' && l.target === '行秋')?.value).toBe(4_000);

    const byBuff = buildBuffChordGraph(attributions, sampleSummary, { mode: 'buff' });
    expect(byBuff.totalFlow).toBe(27_000);
    expect(byBuff.nodes.some(n => n.name === '美妙旅程')).toBe(true);

    const singleChord = buildBuffChordGraph(attributions, null, { mode: 'buff', fallbackRecipientName: '琴' });
    expect(singleChord.totalFlow).toBe(27_000);
    expect(singleChord.links.every(l => l.target === '琴')).toBe(true);

    const selfBuffAttributions: EffectAttributionResult = {
      baseDamage: 100_000,
      recordCount: 2,
      entries: [
        {
          id: 's1',
          label: '增伤',
          source: '胡桃',
          category: 'character',
          tone: 'pyro',
          withoutDamage: 80_000,
          damageDelta: 20_000,
          gainRatio: 0.25,
          shareRatio: 0.2,
          affectedRecordCount: 1,
          totalRecordCount: 2,
          affectedRecordIds: ['h2'],
          recordDeltas: { h2: 20_000 },
        },
        {
          id: 's2',
          label: '增伤',
          source: '行秋',
          category: 'weapon',
          tone: 'hydro',
          withoutDamage: 90_000,
          damageDelta: 10_000,
          gainRatio: 0.11,
          shareRatio: 0.1,
          affectedRecordCount: 1,
          totalRecordCount: 2,
          affectedRecordIds: ['h2'],
          recordDeltas: { h2: 10_000 },
        },
      ],
    };
    const selfSourceChord = buildBuffChordGraph(selfBuffAttributions, sampleSummary, { mode: 'source' });
    expect(selfSourceChord.links.every(l => l.source !== l.target)).toBe(true);
    expect(selfSourceChord.links.some(l => l.source === '胡桃' && l.target === '胡桃 输出')).toBe(true);

    const dupBuffChord = buildBuffChordGraph(selfBuffAttributions, sampleSummary, { mode: 'buff' });
    expect(dupBuffChord.links).toHaveLength(2);
    expect(new Set(dupBuffChord.links.map(l => l.source)).size).toBe(2);

    const teamHeatmap = buildTeamStatHeatmap([
      {
        actorId: 'a1',
        actorName: '胡桃',
        marginal: {
          baseDamage: 100_000,
          tier: 'average',
          maxSteps: 10,
          entries: [
            { stat: 'critRate', stepValue: 0.033, singleRollDamage: 102_500, singleRollDelta: 2500, singleRollGain: 0.025, equivalentRatio: 1, curve: [] },
            { stat: 'elementalMastery', stepValue: 19.8, singleRollDamage: 102_100, singleRollDelta: 2100, singleRollGain: 0.021, equivalentRatio: 0.84, curve: [] },
          ],
        },
      },
    ]);
    expect(teamHeatmap.actors).toHaveLength(1);
    expect(teamHeatmap.stats).toHaveLength(2);
    expect(teamHeatmap.cells).toHaveLength(2);
  });

  it('normalizes, moves, and reorders analysis panels safely including buff-chord', () => {
    const defaults = defaultAnalysisPanelOrder();
    expect(defaults).toEqual([
      'composition',
      'evolution',
      'stat-gain',
      'buff-chord',
      'buff-contribution',
      'multiplier-diff',
    ]);

    expect(normalizeAnalysisPanelOrder(['stat-gain', 'unknown', 'stat-gain'])).toEqual([
      'stat-gain',
      'composition',
      'evolution',
      'buff-chord',
      'buff-contribution',
      'multiplier-diff',
    ]);

    const moved = moveAnalysisPanel(defaults, 'buff-chord', -1);
    expect(moved[2]).toBe('buff-chord');

    const reordered = reorderAnalysisPanel(defaults, 5, 0);
    expect(reordered[0]).toBe('multiplier-diff');
  });
});
