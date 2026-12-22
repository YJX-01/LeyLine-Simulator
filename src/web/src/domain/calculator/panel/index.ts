import { computeBuildStaticBreakdown } from '@leyline/engine';
import type { CalculationTraceNode, PanelStaticBreakdown, StatKey } from '@leyline/schema';
import type { FormulaFormat, FormulaNode } from '../../shared/formula-tree';
import { realStatLabels } from '../../shared/workbench-labels';
import {
  extractEffectFormulaChildrenWithBreakdown,
  type ExtractEffectFormulaChildrenOptions,
} from './effect-children';
import {
  buildArtifactGroupNode,
  collectDirectEffects,
  findChildAttribute,
  resolveEffectMeta,
  traceNumeric,
  type BuildStatBreakdownOptions,
  type EffectNodesToFormulaNodesOptions,
} from './effect-meta';

function buildCompositeStatBreakdown(
  stat: 'hp' | 'attack' | 'defense',
  total: number | null,
  statLabel: string,
  rootTraceId: string | undefined,
  rootNode: CalculationTraceNode | undefined,
  traceById: ReadonlyMap<string, CalculationTraceNode>,
  staticData: PanelStaticBreakdown | undefined,
  visitedStats: ReadonlySet<string>,
  options: BuildStatBreakdownOptions,
): FormulaNode {
  const { panel, build, buffs, buildsByActorId } = options;
  const percentKey = (stat + 'Percent') as StatKey;
  const whiteAttrId = 'attribute.white' + stat[0].toUpperCase() + stat.slice(1);
  const percentAttrId = 'attribute.' + percentKey;
  const flatAttrId = 'attribute.flat' + stat[0].toUpperCase() + stat.slice(1);

  const isWhiteOnlyRoot = rootNode?.nodeId === whiteAttrId;
  const whiteNode = isWhiteOnlyRoot ? rootNode : findChildAttribute(rootTraceId, whiteAttrId, traceById);
  const percentNode = isWhiteOnlyRoot ? undefined : findChildAttribute(rootTraceId, percentAttrId, traceById);
  const flatNode = isWhiteOnlyRoot ? undefined : findChildAttribute(rootTraceId, flatAttrId, traceById);

  const directEffects = isWhiteOnlyRoot ? [] : collectDirectEffects(rootTraceId, traceById, { stopAtAttributes: true });
  const whiteEffects = collectDirectEffects(whiteNode?.id, traceById);
  const percentEffects = collectDirectEffects(percentNode?.id, traceById);
  const flatEffects = collectDirectEffects(flatNode?.id, traceById);

  const whiteChildren: FormulaNode[] = [];
  if (staticData) {
    const whiteData = staticData.white[stat];
    const charBase = whiteData.characterBase ?? 0;
    const charPromo = whiteData.promotion ?? 0;
    const charTotal = charBase + charPromo;
    if (charTotal !== 0) {
      const subs: FormulaNode[] = [];
      if (charBase) {
        subs.push({
          id: `${stat}:white:char-base`,
          label: '角色等级基础',
          kind: 'leaf',
          value: charBase,
          format: 'number',
          operator: '+',
        });
      }
      if (charPromo) {
        subs.push({
          id: `${stat}:white:char-promo`,
          label: '角色突破',
          kind: 'leaf',
          value: charPromo,
          format: 'number',
          operator: '+',
        });
      }
      whiteChildren.push({
        id: `${stat}:white:char`,
        label: '角色基础',
        kind: subs.length > 1 ? 'sum' : 'leaf',
        tone: 'base',
        value: charTotal,
        format: 'number',
        operator: '+',
        ...(subs.length > 1 ? { children: subs } : {}),
      });
    }
    if (stat === 'attack') {
      const atkWhite = whiteData as PanelStaticBreakdown['white']['attack'];
      const weapBase = atkWhite.weaponBase ?? 0;
      const weapPromo = atkWhite.weaponPromotion ?? 0;
      const weapTotal = weapBase + weapPromo;
      if (weapTotal !== 0) {
        const subs: FormulaNode[] = [];
        if (weapBase) {
          subs.push({
            id: `${stat}:white:weapon-base`,
            label: '武器等级基础',
            kind: 'leaf',
            value: weapBase,
            format: 'number',
            operator: '+',
          });
        }
        if (weapPromo) {
          subs.push({
            id: `${stat}:white:weapon-promo`,
            label: '武器突破',
            kind: 'leaf',
            value: weapPromo,
            format: 'number',
            operator: '+',
          });
        }
        whiteChildren.push({
          id: `${stat}:white:weapon`,
          label: '武器基础',
          source: build?.weapon?.name,
          kind: subs.length > 1 ? 'sum' : 'leaf',
          tone: 'authority',
          value: weapTotal,
          format: 'number',
          operator: '+',
          ...(subs.length > 1 ? { children: subs } : {}),
        });
      }
    }
  }
  whiteChildren.push(
    ...effectNodesToFormulaNodes(whiteEffects, traceById, {
      format: 'number',
      panel,
      build,
      buffs,
      buildsByActorId,
      visitedStats,
      idPrefix: `${stat}:white`,
    }),
  );
  const whiteTotal = traceNumeric(whiteNode)
    ?? (whiteChildren.length ? whiteChildren.reduce((s, n) => s + (n.value ?? 0), 0) : null);
  const resolvedWhiteChildren = whiteChildren.length === 1 && whiteChildren[0].children?.length
    ? whiteChildren[0].children
    : whiteChildren;

  const percentChildren: FormulaNode[] = [
    { id: `${stat}:percent:base`, label: '基础', kind: 'leaf', value: 1, format: 'percent', operator: '+' },
  ];
  if (staticData?.specialized?.stat === percentKey && staticData.specialized.value) {
    percentChildren.push({
      id: `${stat}:percent:spec`,
      label: '角色突破',
      kind: 'leaf',
      value: staticData.specialized.value,
      format: 'percent',
      operator: '+',
    });
  }
  if (staticData?.weaponSubstat?.stat === percentKey && staticData.weaponSubstat.value) {
    percentChildren.push({
      id: `${stat}:percent:weapon`,
      label: '武器副属性',
      source: staticData.weaponSubstat.name,
      kind: 'leaf',
      value: staticData.weaponSubstat.value,
      format: 'percent',
      operator: '+',
    });
  }
  if (staticData) {
    const art = buildArtifactGroupNode(staticData.artifacts, percentKey, 'percent', `${stat}:percent`);
    if (art) percentChildren.push(art);
  }
  percentChildren.push(
    ...effectNodesToFormulaNodes(percentEffects, traceById, {
      format: 'percent',
      panel,
      build,
      buffs,
      buildsByActorId,
      visitedStats,
      idPrefix: `${stat}:percent`,
    }),
  );
  const percentFactor = 1 + (
    traceNumeric(percentNode)
    ?? percentChildren.slice(1).reduce((s, n) => s + (n.value ?? 0), 0)
  );

  const flatChildren: FormulaNode[] = [];
  if (staticData) {
    const art = buildArtifactGroupNode(staticData.artifacts, stat, 'number', `${stat}:flat`);
    if (art) flatChildren.push(art);
  }
  flatChildren.push(
    ...effectNodesToFormulaNodes(flatEffects, traceById, {
      format: 'number',
      panel,
      build,
      buffs,
      buildsByActorId,
      visitedStats,
      idPrefix: `${stat}:flat`,
    }),
    ...effectNodesToFormulaNodes(directEffects, traceById, {
      format: 'number',
      panel,
      build,
      buffs,
      buildsByActorId,
      visitedStats,
      idPrefix: `${stat}:direct`,
    }),
  );
  const artifactFlatSum = staticData
    ? staticData.artifacts.filter(p => p.stat === stat).reduce((s, p) => s + p.value, 0)
    : 0;
  const flatTotal = (traceNumeric(flatNode) ?? artifactFlatSum)
    + directEffects.reduce((sum, node) => sum + (traceNumeric(node) ?? 0), 0);
  const scaledValue = whiteTotal != null ? whiteTotal * percentFactor : null;
  const expectedTotal = scaledValue != null ? scaledValue + flatTotal : total;
  if (total != null && expectedTotal != null && Math.abs(total - expectedTotal) > 1e-4) {
    flatChildren.push({
      id: `${stat}:delta`,
      label: '其他加成',
      kind: 'leaf',
      value: total - expectedTotal,
      format: 'number',
      operator: '+',
    });
  }
  const finalFlat = total != null && scaledValue != null ? total - scaledValue : flatTotal;
  const hasFlat = Math.abs(finalFlat) > 1e-6 || flatChildren.length > 0;
  return {
    id: `stat:${stat}`,
    label: statLabel,
    statKey: stat,
    kind: hasFlat ? 'sum' : 'product',
    tone: 'stat',
    value: total,
    format: 'number',
    children: [
      {
        id: `${stat}:white`,
        label: '基础白值',
        kind: 'sum',
        tone: 'white',
        value: whiteTotal,
        format: 'number',
        children: resolvedWhiteChildren,
      },
      {
        id: `${stat}:percent-factor`,
        label: '百分比加成',
        kind: 'sum',
        tone: 'percent',
        value: percentFactor,
        format: 'multiplier',
        operator: '×',
        children: percentChildren,
      },
      ...(hasFlat
        ? [{
          id: `${stat}:flat`,
          label: '固定值加成',
          kind: 'sum' as const,
          tone: 'flat' as const,
          value: finalFlat,
          format: 'number' as const,
          operator: '+' as const,
          children: flatChildren,
        }]
        : []),
    ],
  };
}

function buildAdditiveStatBreakdown(
  stat: StatKey,
  total: number | null,
  statLabel: string,
  rootTraceId: string | undefined,
  traceById: ReadonlyMap<string, CalculationTraceNode>,
  staticData: PanelStaticBreakdown | undefined,
  visitedStats: ReadonlySet<string>,
  options: BuildStatBreakdownOptions,
): FormulaNode {
  const { panel, build, buffs, buildsByActorId } = options;
  const format: FormulaFormat = stat === 'elementalMastery' ? 'number' : 'percent';
  const children: FormulaNode[] = [];
  if (staticData) {
    const baseVal = stat === 'critRate'
      ? staticData.characterBase.critRate
      : stat === 'critDamage'
        ? staticData.characterBase.critDamage
        : stat === 'energyRecharge'
          ? staticData.characterBase.energyRecharge
          : stat === 'elementalMastery'
            ? staticData.characterBase.elementalMastery
            : 0;
    if (baseVal) {
      children.push({
        id: `${stat}:base`,
        label: '角色基础',
        kind: 'leaf',
        value: baseVal,
        format,
        operator: '+',
      });
    }
    if (staticData.specialized?.stat === stat && staticData.specialized.value) {
      children.push({
        id: `${stat}:spec`,
        label: '角色突破',
        kind: 'leaf',
        value: staticData.specialized.value,
        format,
        operator: '+',
      });
    }
    if (staticData.weaponSubstat?.stat === stat && staticData.weaponSubstat.value) {
      children.push({
        id: `${stat}:weapon`,
        label: '武器副属性',
        source: staticData.weaponSubstat.name,
        kind: 'leaf',
        value: staticData.weaponSubstat.value,
        format,
        operator: '+',
      });
    }
    const artifactGroup = buildArtifactGroupNode(staticData.artifacts, stat, format, stat);
    if (artifactGroup) children.push(artifactGroup);
  }
  children.push(
    ...effectNodesToFormulaNodes(collectDirectEffects(rootTraceId, traceById), traceById, {
      format,
      panel,
      build,
      buffs,
      buildsByActorId,
      visitedStats,
      idPrefix: stat,
    }),
  );
  const sum = children.reduce((acc, child) => acc + (child.value ?? 0), 0);
  if (total != null && Math.abs(total - sum) > 1e-6) {
    children.push({
      id: `${stat}:other`,
      label: children.length ? '其他加成' : '面板值',
      kind: 'leaf',
      value: total - sum,
      format,
      operator: '+',
    });
  }
  return {
    id: `stat:${stat}`,
    label: statLabel,
    statKey: stat,
    kind: 'sum',
    tone: 'stat',
    value: total,
    format,
    children,
  };
}

export function extractEffectFormulaChildren(
  effectNode: CalculationTraceNode,
  traceById: ReadonlyMap<string, CalculationTraceNode>,
  options: Omit<ExtractEffectFormulaChildrenOptions, 'resolveStatBreakdown'> = {},
): { children: FormulaNode[]; badge?: string } {
  return extractEffectFormulaChildrenWithBreakdown(effectNode, traceById, {
    ...options,
    resolveStatBreakdown: buildStatBreakdown,
  });
}

export function effectNodesToFormulaNodes(
  effects: readonly CalculationTraceNode[],
  traceById: ReadonlyMap<string, CalculationTraceNode>,
  options: Omit<EffectNodesToFormulaNodesOptions, 'resolveStatBreakdown'>,
): FormulaNode[] {
  const operator = options.operator ?? '+';
  const rows: FormulaNode[] = [];
  for (const node of effects) {
    const val = traceNumeric(node);
    if (val === 0 || (operator === '×' && val === 1)) continue;
    const meta = resolveEffectMeta(node, options.buffs, options.build, options.buildsByActorId);
    const sub = extractEffectFormulaChildrenWithBreakdown(node, traceById, {
      format: options.format,
      panel: options.panel,
      build: options.build,
      buffs: options.buffs,
      buildsByActorId: options.buildsByActorId,
      visitedStats: options.visitedStats,
      resolveStatBreakdown: buildStatBreakdown,
    });
    rows.push({
      id: `${options.idPrefix}:${node.id}`,
      label: meta.name,
      source: meta.source && meta.source !== meta.name ? meta.source : undefined,
      kind: sub.children.length ? 'product' : 'leaf',
      tone: 'buff',
      value: val,
      format: options.format,
      operator,
      ...(sub.badge ? { badge: sub.badge } : {}),
      ...(sub.children.length ? { children: sub.children } : {}),
    });
  }
  return rows;
}

export function buildStatBreakdown(options: BuildStatBreakdownOptions): FormulaNode {
  const { stat, panel, build, hitTrace, hitTraceId, totalOverride } = options;
  const staticData = panel?.staticBreakdown ?? (build ? computeBuildStaticBreakdown(build) : undefined);
  const activeTrace = hitTraceId ? (hitTrace ?? panel?.panelTrace?.trace ?? []) : (panel?.panelTrace?.trace ?? []);
  const traceById = new Map(activeTrace.map(node => [node.id, node]));
  const rootTraceId = hitTraceId ?? panel?.panelTrace?.outputs[stat];
  const rootNode = rootTraceId ? traceById.get(rootTraceId) : undefined;
  const total = totalOverride ?? traceNumeric(rootNode) ?? panel?.stats[stat] ?? null;
  const visitedStats = options.visitedStats ?? new Set<string>([stat]);
  const statLabel = realStatLabels[stat] ?? stat;
  if (stat === 'hp' || stat === 'attack' || stat === 'defense') {
    return buildCompositeStatBreakdown(
      stat,
      total,
      statLabel,
      rootTraceId,
      rootNode,
      traceById,
      staticData,
      visitedStats,
      options,
    );
  }
  return buildAdditiveStatBreakdown(stat, total, statLabel, rootTraceId, traceById, staticData, visitedStats, options);
}

export {
  artifactSlotLabels,
  buildArtifactGroupNode,
  collectDirectEffects,
  findChildAttribute,
  resolveEffectMeta,
  slotOrder,
  traceNodeStatLabel,
  traceNumeric,
  type BuildStatBreakdownOptions,
  type EffectMeta,
  type EffectNodesToFormulaNodesOptions,
  type StatBreakdownResolver,
  type TraceLabelContext,
} from './effect-meta';
