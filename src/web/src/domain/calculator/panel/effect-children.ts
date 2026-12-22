import {
  definitionKey,
  type AttributePanel,
  type Build,
  type CalculationTraceNode,
  type StatKey,
} from '@leyline/schema';
import { accountStatLabels } from '../../account/account-real';
import { formatFormulaValue, type FormulaFormat, type FormulaNode } from '../../shared/formula-tree';
import type { CalculatorBuff } from '../buffs';
import {
  traceNodeStatLabel,
  traceNumeric,
  type StatBreakdownResolver,
  type TraceLabelContext,
} from './effect-meta';

export type ExtractEffectFormulaChildrenOptions = {
  format?: FormulaFormat;
  panel?: AttributePanel;
  build?: Build;
  buffs?: readonly CalculatorBuff[];
  buildsByActorId?: ReadonlyMap<string, Build>;
  visitedStats?: ReadonlySet<string>;
  visitedDefinitions?: ReadonlySet<string>;
  resolveStatBreakdown?: StatBreakdownResolver;
};

type BasisMaker = (readNode: CalculationTraceNode | undefined, idSuffix: string) => FormulaNode | undefined;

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
  if (basisNode) {
    children.push({
      ...basisNode,
      ...(children.length > 0 ? { operator: '+' as const } : {}),
      ...(needsParens ? { openParen: true } : {}),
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
      ...(needsParens ? { closeParen: true } : {}),
    });
  }
}

function formatCapBadge(
  capVal: number | null,
  uncappedVal: number | null,
  outputFormat: FormulaFormat,
): string | undefined {
  const capped = capVal != null && uncappedVal != null && uncappedVal > capVal + 1e-9;
  return capped ? `已达上限 ${formatFormulaValue(capVal, outputFormat)}` : undefined;
}

function buildLinearOrBoundedChildren(
  effectNode: CalculationTraceNode,
  byNodeId: Map<string, CalculationTraceNode>,
  subgraph: CalculationTraceNode[],
  traceById: ReadonlyMap<string, CalculationTraceNode>,
  outputFormat: FormulaFormat,
  makeBasisNode: BasisMaker,
) {
  const diffNode = byNodeId.get('$difference');
  const diffInput = diffNode?.dependencies[0] ? traceById.get(diffNode.dependencies[0]) : undefined;
  const inputNode = (diffInput?.kind === 'read' ? diffInput : undefined)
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
  const basisNode = makeBasisNode(inputNode, 'input');
  const hasThreshold = thresholdVal != null && thresholdVal !== 0;
  const needsParens = Boolean(basisNode && hasThreshold && rateVal != null);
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
  const uncappedVal = scaledVal != null ? scaledVal + (offsetVal ?? 0) : null;
  return {
    children,
    badge: formatCapBadge(capVal, uncappedVal, outputFormat),
  };
}

function buildCappedConversionChildren(
  effectNode: CalculationTraceNode,
  byNodeId: Map<string, CalculationTraceNode>,
  outputFormat: FormulaFormat,
  makeBasisNode: BasisMaker,
) {
  const basisNode = makeBasisNode(byNodeId.get('basis'), 'basis');
  const thresholdVal = traceNumeric(byNodeId.get('$threshold'));
  const divisorVal = traceNumeric(byNodeId.get('$divisor'));
  const rateVal = traceNumeric(byNodeId.get('rate'));
  const capVal = traceNumeric(byNodeId.get('cap'));
  const scaledVal = traceNumeric(byNodeId.get('$scaled'));
  const hasThreshold = thresholdVal != null && thresholdVal !== 0;
  const needsParens = Boolean(
    basisNode && hasThreshold && ((divisorVal != null && divisorVal !== 1) || rateVal != null),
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
  makeBasisNode: BasisMaker,
) {
  const baseMulNode = byNodeId.get('$base');
  if (byNodeId.has('$healing') || !baseMulNode || baseMulNode.dependencies.length < 2) return undefined;
  const firstDep = traceById.get(baseMulNode.dependencies[0]);
  const rawBasisNode = firstDep?.nodeId === '$normalized' && firstDep.dependencies[0]
    ? traceById.get(firstDep.dependencies[0])
    : firstDep;
  const basisNode = makeBasisNode(rawBasisNode, 'attribute');
  const rateVal = traceNumeric(traceById.get(baseMulNode.dependencies[1]));
  const bonusVal = traceNumeric(byNodeId.get('$bonus'));
  const condMulNode = byNodeId.get('$conditional');
  const lowRateVal = traceNumeric(
    condMulNode?.dependencies[1] ? traceById.get(condMulNode.dependencies[1]) : undefined,
  );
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
  options: ExtractEffectFormulaChildrenOptions = {},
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
    for (const depId of current.dependencies) stack.push(depId);
  }
  const byNodeId = new Map<string, CalculationTraceNode>();
  for (const item of subgraph) {
    if (!byNodeId.has(item.nodeId)) byNodeId.set(item.nodeId, item);
  }

  const outputFormat = options.format
    ?? (rootDep.value?.kind === 'quantity' && rootDep.value.unit === 'scalar' ? 'percent' : 'number');
  const visitedStats = options.visitedStats ?? new Set<string>();
  const visitedDefinitions = options.visitedDefinitions ?? new Set<string>();
  const resolveStatBreakdown = options.resolveStatBreakdown;
  const labelContext: TraceLabelContext = {
    effectNode,
    build: options.build,
    buildsByActorId: options.buildsByActorId,
    buffs: options.buffs,
  };

  const makeBasisNode: BasisMaker = (readNode, idSuffix) => {
    if (!readNode) return undefined;
    const val = traceNumeric(readNode);
    const depAttr = unwrapAttributeNode(readNode, traceById);
    const label = traceNodeStatLabel(depAttr ?? readNode, traceById, labelContext);
    const rawKey = depAttr?.nodeId.replace(/^attribute\./, '');
    const whiteMap: Record<string, 'hp' | 'attack' | 'defense'> = {
      whiteHp: 'hp',
      whiteAttack: 'attack',
      whiteDefense: 'defense',
    };
    const hasStaticSource = Boolean(options.build || options.panel?.staticBreakdown);
    if (resolveStatBreakdown && depAttr && rawKey && whiteMap[rawKey] && !visitedStats.has(rawKey) && hasStaticSource) {
      const nextVisited = new Set(visitedStats);
      nextVisited.add(rawKey);
      const statTree = resolveStatBreakdown({
        stat: whiteMap[rawKey],
        panel: options.panel,
        build: options.build,
        buffs: options.buffs,
        buildsByActorId: options.buildsByActorId,
        hitTrace: [...traceById.values()],
        hitTraceId: depAttr.id,
        totalOverride: val,
        visitedStats: nextVisited,
      });
      const whiteNode = statTree.children?.find(c => c.id.endsWith(':white'))
        ?? statTree.children?.[0]?.children?.find(c => c.id.endsWith(':white'));
      if (whiteNode) return { ...whiteNode, id: `${effectNode.id}:${idSuffix}`, label };
    }
    const statKey = rawKey && Object.hasOwn(accountStatLabels, rawKey) ? (rawKey as StatKey) : undefined;
    if (resolveStatBreakdown && depAttr && statKey && !visitedStats.has(statKey) && hasStaticSource) {
      const nextVisited = new Set(visitedStats);
      nextVisited.add(statKey);
      return {
        ...resolveStatBreakdown({
          stat: statKey,
          panel: options.panel,
          build: options.build,
          buffs: options.buffs,
          buildsByActorId: options.buildsByActorId,
          hitTrace: [...traceById.values()],
          hitTraceId: depAttr.id,
          totalOverride: val,
          visitedStats: nextVisited,
        }),
        id: `${effectNode.id}:${idSuffix}`,
        label,
      };
    }
    const readFormat: FormulaFormat = readNode.value?.kind === 'quantity' && readNode.value.unit === 'scalar'
      ? 'percent'
      : 'number';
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
      const sub = extractEffectFormulaChildrenWithBreakdown(readNode, traceById, {
        ...options,
        format: readFormat,
        visitedDefinitions: nextVisitedDefs,
      });
      const isIdentityClamp = sub.children.length === 2
        && sub.children[1].id.endsWith(':rate')
        && sub.children[1].value === 1;
      if (sub.children.length > 0 && !isIdentityClamp) {
        return {
          id: `${effectNode.id}:${idSuffix}`,
          label,
          kind: 'product',
          value: val,
          format: readFormat,
          ...(sub.badge ? { badge: sub.badge } : {}),
          children: sub.children,
        };
      }
      return {
        id: `${effectNode.id}:${idSuffix}`,
        label,
        kind: 'leaf',
        value: val,
        format: readFormat,
        ...(sub.badge ? { badge: sub.badge } : {}),
      };
    }
    return {
      id: `${effectNode.id}:${idSuffix}`,
      label,
      kind: 'leaf',
      value: val,
      format: readFormat,
    };
  };

  if (byNodeId.has('basis') && byNodeId.has('rate') && byNodeId.has('$product')) {
    const basisNode = makeBasisNode(byNodeId.get('basis'), 'basis');
    const rateNode = byNodeId.get('rate');
    const rateVal = traceNumeric(rateNode);
    if (basisNode && rateVal != null) {
      const rateFormat: FormulaFormat = rateNode?.value?.kind === 'quantity' && rateNode.value.unit === 'scalar'
        ? 'percent'
        : 'number';
      return {
        children: [
          basisNode,
          {
            id: `${effectNode.id}:rate`,
            label: '转化倍率',
            kind: 'leaf',
            value: rateVal,
            format: rateFormat,
            operator: '×',
          },
        ],
      };
    }
  }
  if (byNodeId.has('$rate') || byNodeId.has('$rate0')) {
    const res = buildLinearOrBoundedChildren(effectNode, byNodeId, subgraph, traceById, outputFormat, makeBasisNode);
    if (res.children.length) return res;
  }
  if (byNodeId.has('$units') && byNodeId.has('$divisor')) {
    return buildCappedConversionChildren(effectNode, byNodeId, outputFormat, makeBasisNode);
  }
  const attrConv = buildAttributeConversionChildren(effectNode, byNodeId, traceById, outputFormat, makeBasisNode);
  if (attrConv) return attrConv;
  if (byNodeId.has('$coefficient') && byNodeId.has('count')) {
    const countNode = byNodeId.get('count')!;
    return {
      children: [
        {
          id: `${effectNode.id}:count`,
          label: traceNodeStatLabel(countNode, traceById, labelContext),
          kind: 'leaf',
          value: traceNumeric(countNode),
          format: 'integer',
        },
      ],
    };
  }
  return { children: [] };
}
