import { computeBuildStaticBreakdown } from '@leyline/engine';
import type { CalculationTraceNode, PanelStaticBreakdown, StatKey } from '@leyline/schema';
import type { FormulaFormat, FormulaNode, FormulaTone } from '../../../shared/lib/formula-tree';
import { realStatLabels } from '../../../shared/lib/workbench-labels';
import { extractEffectFormulaChildrenWithBreakdown } from './effect-children';
import {
  buildArtifactGroupNode,
  collectDirectEffects,
  findChildAttribute,
  resolveEffectMeta,
  traceNumeric,
  type BuildStatBreakdownOptions,
  type PanelBreakdownContext,
} from './effect-meta';

function buildWhiteGroup(
  id: string,
  label: string,
  base: number,
  promo: number,
  baseLabel: string,
  promoLabel: string,
  tone: FormulaTone,
  source?: string,
): FormulaNode | undefined {
  const total = base + promo;
  if (total === 0) return undefined;
  const subs: FormulaNode[] = [];
  if (base) {
    subs.push({ id: `${id}-base`, label: baseLabel, kind: 'leaf', value: base, format: 'number', operator: '+' });
  }
  if (promo) {
    subs.push({ id: `${id}-promo`, label: promoLabel, kind: 'leaf', value: promo, format: 'number', operator: '+' });
  }
  return {
    id,
    label,
    ...(source ? { source } : {}),
    kind: subs.length > 1 ? 'sum' : 'leaf',
    tone,
    value: total,
    format: 'number',
    operator: '+',
    ...(subs.length > 1 ? { children: subs } : {}),
  };
}

function appendStaticSubSources(
  children: FormulaNode[],
  staticData: PanelStaticBreakdown | undefined,
  stat: StatKey,
  format: FormulaFormat,
  idPrefix: string,
): void {
  if (!staticData) return;
  if (staticData.specialized?.stat === stat && staticData.specialized.value) {
    children.push({
      id: `${idPrefix}:spec`,
      label: '角色突破',
      kind: 'leaf',
      value: staticData.specialized.value,
      format,
      operator: '+',
    });
  }
  if (staticData.weaponSubstat?.stat === stat && staticData.weaponSubstat.value) {
    children.push({
      id: `${idPrefix}:weapon`,
      label: '武器副属性',
      source: staticData.weaponSubstat.name,
      kind: 'leaf',
      value: staticData.weaponSubstat.value,
      format,
      operator: '+',
    });
  }
  const artifactGroup = buildArtifactGroupNode(staticData.artifacts, stat, format, idPrefix);
  if (artifactGroup) children.push(artifactGroup);
}

function buildCompositeStatBreakdown(
  stat: 'hp' | 'attack' | 'defense',
  total: number | null,
  statLabel: string,
  rootTraceId: string | undefined,
  rootNode: CalculationTraceNode | undefined,
  traceById: ReadonlyMap<string, CalculationTraceNode>,
  staticData: PanelStaticBreakdown | undefined,
  visitedStats: ReadonlySet<string>,
  context: PanelBreakdownContext,
): FormulaNode {
  const cap = stat[0].toUpperCase() + stat.slice(1);
  const percentKey = `${stat}Percent` as StatKey;
  const whiteAttrId = `attribute.white${cap}`;
  const isWhiteOnlyRoot = rootNode?.nodeId === whiteAttrId;
  const whiteNode = isWhiteOnlyRoot ? rootNode : findChildAttribute(rootTraceId, whiteAttrId, traceById);
  const percentNode = isWhiteOnlyRoot
    ? undefined
    : findChildAttribute(rootTraceId, `attribute.${percentKey}`, traceById);
  const flatNode = isWhiteOnlyRoot ? undefined : findChildAttribute(rootTraceId, `attribute.flat${cap}`, traceById);

  const directEffects = isWhiteOnlyRoot
    ? []
    : collectDirectEffects(rootTraceId, traceById, { stopAtAttributes: true });
  const whiteEffects = collectDirectEffects(whiteNode?.id, traceById);
  const percentEffects = collectDirectEffects(percentNode?.id, traceById);
  const flatEffects = collectDirectEffects(flatNode?.id, traceById);

  const whiteChildren: FormulaNode[] = [];
  if (staticData) {
    const whiteData = staticData.white[stat];
    const charNode = buildWhiteGroup(
      `${stat}:white:char`,
      '角色基础',
      whiteData.characterBase ?? 0,
      whiteData.promotion ?? 0,
      '角色等级基础',
      '角色突破',
      'base',
    );
    if (charNode) whiteChildren.push(charNode);
    if (stat === 'attack') {
      const atk = whiteData as PanelStaticBreakdown['white']['attack'];
      const weapNode = buildWhiteGroup(
        `${stat}:white:weapon`,
        '武器基础',
        atk.weaponBase ?? 0,
        atk.weaponPromotion ?? 0,
        '武器等级基础',
        '武器突破',
        'authority',
        context.build?.weapon?.name,
      );
      if (weapNode) whiteChildren.push(weapNode);
    }
  }
  whiteChildren.push(
    ...effectNodesToFormulaNodes(whiteEffects, traceById, `${stat}:white`, 'number', context, '+', visitedStats),
  );
  const whiteTotal = traceNumeric(whiteNode)
    ?? (whiteChildren.length ? whiteChildren.reduce((s, n) => s + (n.value ?? 0), 0) : null);
  const resolvedWhiteChildren = whiteChildren.length === 1 && whiteChildren[0].children?.length
    ? whiteChildren[0].children
    : whiteChildren;

  const percentChildren: FormulaNode[] = [
    { id: `${stat}:percent:base`, label: '基础', kind: 'leaf', value: 1, format: 'percent', operator: '+' },
  ];
  appendStaticSubSources(percentChildren, staticData, percentKey, 'percent', `${stat}:percent`);
  percentChildren.push(
    ...effectNodesToFormulaNodes(percentEffects, traceById, `${stat}:percent`, 'percent', context, '+', visitedStats),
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
    ...effectNodesToFormulaNodes(flatEffects, traceById, `${stat}:flat`, 'number', context, '+', visitedStats),
    ...effectNodesToFormulaNodes(directEffects, traceById, `${stat}:direct`, 'number', context, '+', visitedStats),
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
        ? [
          {
            id: `${stat}:flat`,
            label: '固定值加成',
            kind: 'sum' as const,
            tone: 'flat' as const,
            value: finalFlat,
            format: 'number' as const,
            operator: '+' as const,
            children: flatChildren,
          },
        ]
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
  context: PanelBreakdownContext,
): FormulaNode {
  const format: FormulaFormat = stat === 'elementalMastery' ? 'number' : 'percent';
  const children: FormulaNode[] = [];
  if (staticData) {
    const baseVal = stat === 'critRate'
      || stat === 'critDamage'
      || stat === 'energyRecharge'
      || stat === 'elementalMastery'
      ? staticData.characterBase[stat]
      : 0;
    if (baseVal) {
      children.push({ id: `${stat}:base`, label: '角色基础', kind: 'leaf', value: baseVal, format, operator: '+' });
    }
    appendStaticSubSources(children, staticData, stat, format, stat);
  }
  children.push(
    ...effectNodesToFormulaNodes(
      collectDirectEffects(rootTraceId, traceById),
      traceById,
      stat,
      format,
      context,
      '+',
      visitedStats,
    ),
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
  context?: PanelBreakdownContext,
  format?: FormulaFormat,
  visitedStats?: ReadonlySet<string>,
): { children: FormulaNode[]; badge?: string } {
  return extractEffectFormulaChildrenWithBreakdown(
    effectNode,
    traceById,
    context,
    format,
    visitedStats,
    undefined,
    buildStatBreakdown,
  );
}

export function effectNodesToFormulaNodes(
  effects: readonly CalculationTraceNode[],
  traceById: ReadonlyMap<string, CalculationTraceNode>,
  idPrefix: string,
  format: FormulaFormat,
  context?: PanelBreakdownContext,
  operator: '×' | '+' = '+',
  visitedStats?: ReadonlySet<string>,
): FormulaNode[] {
  const rows: FormulaNode[] = [];
  for (const node of effects) {
    const val = traceNumeric(node);
    if (val === 0 || (operator === '×' && val === 1)) continue;
    const meta = resolveEffectMeta(node, context);
    const sub = extractEffectFormulaChildrenWithBreakdown(
      node,
      traceById,
      context,
      format,
      visitedStats,
      undefined,
      buildStatBreakdown,
    );
    rows.push({
      id: `${idPrefix}:${node.id}`,
      label: meta.name,
      source: meta.source && meta.source !== meta.name ? meta.source : undefined,
      kind: sub.children.length ? 'product' : 'leaf',
      tone: 'buff',
      value: val,
      format,
      operator,
      ...(sub.badge ? { badge: sub.badge } : {}),
      ...(sub.children.length ? { children: sub.children } : {}),
    });
  }
  return rows;
}

export function buildStatBreakdown(
  options: BuildStatBreakdownOptions,
  hitTrace?: readonly CalculationTraceNode[],
  hitTraceId?: string,
  visitedStats?: ReadonlySet<string>,
): FormulaNode {
  const { stat, panel, build, buffs, buildsByActorId, totalOverride } = options;
  const context: PanelBreakdownContext = { panel, build, buffs, buildsByActorId };
  const staticData = panel?.staticBreakdown ?? (build ? computeBuildStaticBreakdown(build) : undefined);
  const activeTrace = hitTraceId ? (hitTrace ?? panel?.panelTrace?.trace ?? []) : (panel?.panelTrace?.trace ?? []);
  const traceById = new Map(activeTrace.map(node => [node.id, node]));
  const rootTraceId = hitTraceId ?? panel?.panelTrace?.outputs[stat];
  const rootNode = rootTraceId ? traceById.get(rootTraceId) : undefined;
  const total = totalOverride ?? traceNumeric(rootNode) ?? panel?.stats[stat] ?? null;
  const visited = visitedStats ?? new Set<string>([stat]);
  const statLabel = realStatLabels[stat] ?? stat;
  return stat === 'hp' || stat === 'attack' || stat === 'defense'
    ? buildCompositeStatBreakdown(stat, total, statLabel, rootTraceId, rootNode, traceById, staticData, visited, context)
    : buildAdditiveStatBreakdown(stat, total, statLabel, rootTraceId, traceById, staticData, visited, context);
}

export {
  buildArtifactGroupNode,
  collectDirectEffects,
  findChildAttribute,
  resolveBuiltinEffectMeta,
  resolveEffectMeta,
  slotOrder,
  traceNodeStatLabel,
  traceNumeric,
  type BuildStatBreakdownOptions,
  type PanelBreakdownContext,
} from './effect-meta';
