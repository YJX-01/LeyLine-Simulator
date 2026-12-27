import { computeBuildStaticBreakdown } from '@leyline/engine';
import { definitionKey, type CalculationTraceNode, type PanelStaticBreakdown, type StatKey } from '@leyline/schema';
import type { FormulaFormat, FormulaNode, FormulaTone } from '../../../shared/lib/formula-tree';
import { accountStatLabels, realStatLabels } from '../../../shared/lib/workbench-labels';
import {
  buildAttributeConversionChildren,
  buildCappedConversionChildren,
  buildLinearOrBoundedChildren,
  unwrapAttributeNode,
} from './effect-children';
import {
  buildArtifactGroupNode,
  collectDirectEffects,
  findChildAttribute,
  resolveEffectMeta,
  traceNodeStatLabel,
  traceNumeric,
  type BuildStatBreakdownOptions,
  type PanelBreakdownContext,
} from './effect-meta';

const WHITE_STAT_MAP: Record<string, 'hp' | 'attack' | 'defense'> = {
  whiteHp: 'hp',
  whiteAttack: 'attack',
  whiteDefense: 'defense',
};

const isScalar = (node?: CalculationTraceNode) =>
  node?.value?.kind === 'quantity' && node.value.unit === 'scalar';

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

function resolveEffectFormulaChildren(
  effectNode: CalculationTraceNode,
  traceById: ReadonlyMap<string, CalculationTraceNode>,
  context?: PanelBreakdownContext,
  format?: FormulaFormat,
  visitedStats: ReadonlySet<string> = new Set(),
  visitedDefinitions: ReadonlySet<string> = new Set(),
): { children: FormulaNode[]; badge?: string } {
  const rootDep = effectNode.dependencies[0] ? traceById.get(effectNode.dependencies[0]) : undefined;
  if (!rootDep) return { children: [] };
  const targetDefKey = definitionKey(rootDep.definition);
  if (targetDefKey === definitionKey(effectNode.definition)) return { children: [] };

  const subgraph: CalculationTraceNode[] = [];
  const seen = new Set<string>();
  const stack = [rootDep.id];
  while (stack.length) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const current = traceById.get(id);
    if (!current || definitionKey(current.definition) !== targetDefKey) continue;
    subgraph.push(current);
    stack.push(...current.dependencies);
  }
  const byNodeId = new Map<string, CalculationTraceNode>();
  for (const item of subgraph) {
    if (!byNodeId.has(item.nodeId)) byNodeId.set(item.nodeId, item);
  }

  const outputFormat = format ?? (isScalar(rootDep) ? 'percent' : 'number');
  const hasStaticSource = Boolean(context?.build || context?.panel?.staticBreakdown);

  const makeBasis = (readNode: CalculationTraceNode | undefined, idSuffix: string): FormulaNode | undefined => {
    if (!readNode) return undefined;
    const val = traceNumeric(readNode);
    const depAttr = unwrapAttributeNode(readNode, traceById);
    const label = traceNodeStatLabel(depAttr ?? readNode, traceById, context, effectNode);
    const rawKey = depAttr?.nodeId.replace(/^attribute\./, '');
    const whiteStat = rawKey ? WHITE_STAT_MAP[rawKey] : undefined;
    const statKey = rawKey && Object.hasOwn(accountStatLabels, rawKey) ? (rawKey as StatKey) : undefined;
    if (depAttr && hasStaticSource && (whiteStat || statKey)) {
      const targetKey = whiteStat ? rawKey! : statKey!;
      if (!visitedStats.has(targetKey)) {
        const nextVisited = new Set(visitedStats);
        nextVisited.add(targetKey);
        const tree = buildStatBreakdown(
          { stat: whiteStat ?? statKey!, ...context, totalOverride: val },
          [...traceById.values()],
          depAttr.id,
          nextVisited,
        );
        if (whiteStat) {
          const whiteNode = tree.children?.find(c => c.id.endsWith(':white'))
            ?? tree.children?.[0]?.children?.find(c => c.id.endsWith(':white'));
          if (whiteNode) return { ...whiteNode, id: `${effectNode.id}:${idSuffix}`, label };
        } else {
          return { ...tree, id: `${effectNode.id}:${idSuffix}`, label };
        }
      }
    }
    const readFormat: FormulaFormat = isScalar(readNode) ? 'percent' : 'number';
    const directDep = readNode.dependencies.length === 1 ? traceById.get(readNode.dependencies[0]) : undefined;
    const depDefKey = directDep ? definitionKey(directDep.definition) : undefined;
    const canRecurse = !depAttr
      && directDep
      && depDefKey
      && depDefKey !== targetDefKey
      && directDep.kind === 'node'
      && directDep.dependencies.length > 0
      && !visitedDefinitions.has(depDefKey);
    if (canRecurse) {
      const nextVisitedDefs = new Set(visitedDefinitions);
      nextVisitedDefs.add(targetDefKey);
      nextVisitedDefs.add(depDefKey);
      const sub = resolveEffectFormulaChildren(
        readNode,
        traceById,
        context,
        readFormat,
        visitedStats,
        nextVisitedDefs,
      );
      const isIdentityClamp = sub.children.length === 2
        && sub.children[1].id.endsWith(':rate')
        && sub.children[1].value === 1;
      const badge = sub.badge ? { badge: sub.badge } : {};
      return sub.children.length > 0 && !isIdentityClamp
        ? {
          id: `${effectNode.id}:${idSuffix}`,
          label,
          kind: 'product',
          value: val,
          format: readFormat,
          ...badge,
          children: sub.children,
        }
        : { id: `${effectNode.id}:${idSuffix}`, label, kind: 'leaf', value: val, format: readFormat, ...badge };
    }
    return { id: `${effectNode.id}:${idSuffix}`, label, kind: 'leaf', value: val, format: readFormat };
  };

  if (byNodeId.has('basis') && byNodeId.has('rate') && byNodeId.has('$product')) {
    const basisNode = makeBasis(byNodeId.get('basis'), 'basis');
    const rateNode = byNodeId.get('rate');
    const rateVal = traceNumeric(rateNode);
    if (basisNode && rateVal != null) {
      return {
        children: [
          basisNode,
          {
            id: `${effectNode.id}:rate`,
            label: '转化倍率',
            kind: 'leaf',
            value: rateVal,
            format: isScalar(rateNode) ? 'percent' : 'number',
            operator: '×',
          },
        ],
      };
    }
  }
  if (byNodeId.has('$rate') || byNodeId.has('$rate0')) {
    const res = buildLinearOrBoundedChildren(effectNode, byNodeId, subgraph, traceById, outputFormat, makeBasis);
    if (res.children.length) return res;
  }
  if (byNodeId.has('$units') && byNodeId.has('$divisor')) {
    return buildCappedConversionChildren(effectNode, byNodeId, outputFormat, makeBasis);
  }
  const attrConv = buildAttributeConversionChildren(effectNode, byNodeId, traceById, outputFormat, makeBasis);
  if (attrConv) return attrConv;
  if (byNodeId.has('$coefficient') && byNodeId.has('count')) {
    const countNode = byNodeId.get('count')!;
    return {
      children: [
        {
          id: `${effectNode.id}:count`,
          label: traceNodeStatLabel(countNode, traceById, context, effectNode),
          kind: 'leaf',
          value: traceNumeric(countNode),
          format: 'integer',
        },
      ],
    };
  }
  return { children: [] };
}

/** Decompose common buff formula templates into inspectable child expression nodes and cap badges. */
export function extractEffectFormulaChildren(
  effectNode: CalculationTraceNode,
  traceById: ReadonlyMap<string, CalculationTraceNode>,
  context?: PanelBreakdownContext,
  format?: FormulaFormat,
  visitedStats?: ReadonlySet<string>,
): { children: FormulaNode[]; badge?: string } {
  return resolveEffectFormulaChildren(
    effectNode,
    traceById,
    context,
    format,
    visitedStats,
    new Set(),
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
    const sub = extractEffectFormulaChildren(
      node,
      traceById,
      context,
      format,
      visitedStats,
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
