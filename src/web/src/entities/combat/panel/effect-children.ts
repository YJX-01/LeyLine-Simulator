import { definitionKey, type CalculationTraceNode, type StatKey } from '@leyline/schema';
import { accountStatLabels } from '../../../shared/lib/workbench-labels';
import { formatFormulaValue, type FormulaFormat, type FormulaNode } from '../../../shared/lib/formula-tree';
import {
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

function unwrapAttributeNode(
  node: CalculationTraceNode | undefined,
  traceById: ReadonlyMap<string, CalculationTraceNode>,
): CalculationTraceNode | undefined {
  const seen = new Set<string>();
  let current = node;
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    if (current.kind === 'attribute') return current;
    if (current.kind === 'read' || current.kind === 'capture' || current.nodeId === '$normalized') {
      const next = current.dependencies.length === 1 ? traceById.get(current.dependencies[0]) : undefined;
      if (next) {
        current = next;
        continue;
      }
    }
    break;
  }
  return undefined;
}

function appendBasisAndThreshold(
  children: FormulaNode[],
  effectId: string,
  basisNode: FormulaNode | undefined,
  thresholdVal: number | null,
  needsParens: boolean,
): void {
  const hasThreshold = thresholdVal != null && thresholdVal !== 0;
  if (needsParens && basisNode && hasThreshold) {
    const netValue = basisNode.value != null ? basisNode.value - thresholdVal : null;
    children.push({
      id: `${effectId}:net-basis`,
      label: `超出阈值${basisNode.label}`,
      kind: 'sum',
      value: netValue,
      format: basisNode.format,
      ...(children.length > 0 ? { operator: '+' as const } : {}),
      children: [
        basisNode,
        {
          id: `${effectId}:threshold`,
          label: '起算阈值',
          kind: 'leaf',
          value: thresholdVal,
          format: basisNode.format,
          operator: '−',
        },
      ],
    });
    return;
  }
  if (basisNode) {
    children.push({
      ...basisNode,
      ...(children.length > 0 ? { operator: '+' as const } : {}),
    });
  }
  if (hasThreshold) {
    children.push({
      id: `${effectId}:threshold`,
      label: '起算阈值',
      kind: 'leaf',
      value: thresholdVal,
      format: basisNode?.format ?? 'number',
      operator: '−',
    });
  }
}

const formatCapBadge = (capVal: number | null, uncappedVal: number | null, outputFormat: FormulaFormat) =>
  capVal != null && uncappedVal != null && uncappedVal > capVal + 1e-9
    ? `已达上限 ${formatFormulaValue(capVal, outputFormat)}`
    : undefined;

function buildLinearOrBoundedChildren(
  effectNode: CalculationTraceNode,
  byNodeId: Map<string, CalculationTraceNode>,
  subgraph: CalculationTraceNode[],
  traceById: ReadonlyMap<string, CalculationTraceNode>,
  outputFormat: FormulaFormat,
  makeBasis: (readNode: CalculationTraceNode | undefined, idSuffix: string) => FormulaNode | undefined,
) {
  const diffInput = byNodeId.get('$difference')?.dependencies[0];
  const diffNode = diffInput ? traceById.get(diffInput) : undefined;
  const inputNode = (diffNode?.kind === 'read' ? diffNode : undefined)
    ?? byNodeId.get('basis')
    ?? byNodeId.get('input')
    ?? subgraph.find(
      n => n.kind === 'read' && n.value?.kind === 'quantity' && n.nodeId !== 'cap' && n.nodeId !== 'rate',
    );
  const thresholdVal = traceNumeric(byNodeId.get('$threshold'));
  const rateVal = traceNumeric(byNodeId.get('$rate') ?? byNodeId.get('$rate0'));
  const offsetVal = traceNumeric(byNodeId.get('$offset'));
  const capVal = traceNumeric(byNodeId.get('$cap') ?? byNodeId.get('$cap0') ?? byNodeId.get('$dynamicCap'));
  const scaledVal = traceNumeric(byNodeId.get('$scaled') ?? byNodeId.get('$uncapped0'));
  const basisNode = makeBasis(inputNode, 'input');
  const needsParens = Boolean(basisNode && thresholdVal != null && thresholdVal !== 0 && rateVal != null);
  const children: FormulaNode[] = [];
  if (offsetVal != null && offsetVal !== 0 && outputFormat === 'multiplier') {
    children.push({
      id: `${effectNode.id}:offset`,
      label: '基础',
      kind: 'leaf',
      value: offsetVal,
      format: 'number',
    });
  }
  appendBasisAndThreshold(children, effectNode.id, basisNode, thresholdVal, needsParens);
  if (rateVal != null) {
    const isScalarRatio = outputFormat === 'percent' || outputFormat === 'multiplier';
    children.push({
      id: `${effectNode.id}:rate`,
      label: rateVal > 0 && rateVal < 0.01 && isScalarRatio ? '每点转化比例' : '系数',
      kind: 'leaf',
      value: rateVal,
      format: isScalarRatio ? 'percent' : 'number',
      operator: '×',
    });
  }
  if (offsetVal != null && offsetVal !== 0 && outputFormat !== 'multiplier') {
    children.push({
      id: `${effectNode.id}:offset`,
      label: '基础保底',
      kind: 'leaf',
      value: offsetVal,
      format: outputFormat,
      operator: '+',
    });
  }
  return {
    children,
    badge: formatCapBadge(capVal, scaledVal != null ? scaledVal + (offsetVal ?? 0) : null, outputFormat),
  };
}

function buildCappedConversionChildren(
  effectNode: CalculationTraceNode,
  byNodeId: Map<string, CalculationTraceNode>,
  outputFormat: FormulaFormat,
  makeBasis: (readNode: CalculationTraceNode | undefined, idSuffix: string) => FormulaNode | undefined,
) {
  const basisNode = makeBasis(byNodeId.get('basis'), 'basis');
  const thresholdVal = traceNumeric(byNodeId.get('$threshold'));
  const divisorVal = traceNumeric(byNodeId.get('$divisor'));
  const rateVal = traceNumeric(byNodeId.get('rate'));
  const capVal = traceNumeric(byNodeId.get('cap'));
  const scaledVal = traceNumeric(byNodeId.get('$scaled'));
  const needsParens = Boolean(
    basisNode && thresholdVal != null && thresholdVal !== 0 && ((divisorVal != null && divisorVal !== 1) || rateVal != null),
  );
  const children: FormulaNode[] = [];
  appendBasisAndThreshold(children, effectNode.id, basisNode, thresholdVal, needsParens);
  if (divisorVal != null && divisorVal !== 1) {
    children.push({
      id: `${effectNode.id}:divisor`,
      label: '计入步长',
      kind: 'leaf',
      value: divisorVal,
      format: basisNode?.format ?? 'number',
      operator: '/',
    });
  }
  if (rateVal != null) {
    children.push({
      id: `${effectNode.id}:rate`,
      label: '每档增益',
      kind: 'leaf',
      value: rateVal,
      format: outputFormat,
      operator: '×',
    });
  }
  return {
    children,
    badge: formatCapBadge(capVal, scaledVal, outputFormat),
  };
}

function buildAttributeConversionChildren(
  effectNode: CalculationTraceNode,
  byNodeId: Map<string, CalculationTraceNode>,
  traceById: ReadonlyMap<string, CalculationTraceNode>,
  outputFormat: FormulaFormat,
  makeBasis: (readNode: CalculationTraceNode | undefined, idSuffix: string) => FormulaNode | undefined,
) {
  const baseMulNode = byNodeId.get('$base');
  if (byNodeId.has('$healing') || !baseMulNode || baseMulNode.dependencies.length < 2) return undefined;
  const firstDep = traceById.get(baseMulNode.dependencies[0]);
  const rawBasis = firstDep?.nodeId === '$normalized' && firstDep.dependencies[0]
    ? traceById.get(firstDep.dependencies[0])
    : firstDep;
  const basisNode = makeBasis(rawBasis, 'attribute');
  const rateVal = traceNumeric(traceById.get(baseMulNode.dependencies[1]));
  const bonusVal = traceNumeric(byNodeId.get('$bonus'));
  const condMul = byNodeId.get('$conditional');
  const lowRateVal = traceNumeric(condMul?.dependencies[1] ? traceById.get(condMul.dependencies[1]) : undefined);
  const children: FormulaNode[] = [];
  if (basisNode) children.push(basisNode);
  if (rateVal != null) {
    if (bonusVal != null && Math.abs(bonusVal) > 1e-9 && lowRateVal != null && lowRateVal !== 0) {
      children.push({
        id: `${effectNode.id}:rate-sum`,
        label: '总转化倍率',
        kind: 'sum',
        tone: 'percent',
        value: rateVal + lowRateVal,
        format: 'percent',
        operator: '×',
        children: [
          {
            id: `${effectNode.id}:rate`,
            label: '基础转化倍率',
            kind: 'leaf',
            value: rateVal,
            format: 'percent',
            operator: '+',
          },
          {
            id: `${effectNode.id}:low-rate`,
            label: '额外转化倍率',
            kind: 'leaf',
            value: lowRateVal,
            format: 'percent',
            operator: '+',
          },
        ],
      });
    } else {
      children.push({
        id: `${effectNode.id}:rate`,
        label: '转化倍率',
        kind: 'leaf',
        value: rateVal,
        format: 'percent',
        operator: '×',
      });
      if (bonusVal != null && bonusVal !== 0) {
        children.push({
          id: `${effectNode.id}:conditional`,
          label: '额外转化加成',
          kind: 'leaf',
          value: bonusVal,
          format: outputFormat,
          operator: '+',
        });
      }
    }
  }
  return children.length ? { children } : undefined;
}

/** Decompose common buff formula templates into inspectable child expression nodes and cap badges. */
export function extractEffectFormulaChildrenWithBreakdown(
  effectNode: CalculationTraceNode,
  traceById: ReadonlyMap<string, CalculationTraceNode>,
  context?: PanelBreakdownContext,
  format?: FormulaFormat,
  visitedStats: ReadonlySet<string> = new Set(),
  visitedDefinitions: ReadonlySet<string> = new Set(),
  resolveStatBreakdown?: (
    options: BuildStatBreakdownOptions,
    hitTrace?: readonly CalculationTraceNode[],
    hitTraceId?: string,
    visited?: ReadonlySet<string>,
  ) => FormulaNode,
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
    if (resolveStatBreakdown && depAttr && hasStaticSource && (whiteStat || statKey)) {
      const targetKey = whiteStat ? rawKey! : statKey!;
      if (!visitedStats.has(targetKey)) {
        const nextVisited = new Set(visitedStats);
        nextVisited.add(targetKey);
        const tree = resolveStatBreakdown(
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
      const sub = extractEffectFormulaChildrenWithBreakdown(
        readNode,
        traceById,
        context,
        readFormat,
        visitedStats,
        nextVisitedDefs,
        resolveStatBreakdown,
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
