import type { AttributePanel, Build, CalculationTraceNode, PanelStaticBreakdown, StatKey } from '@leyline/schema';
import type { FormulaFormat, FormulaNode } from '../../shared/formula-tree';
import type { CalculatorBuff } from '../buffs';
import { extractEffectFormulaChildrenWithBreakdown } from './effect-children';
import { artifactSlotLabels, resolveEffectMeta, slotOrder, traceNumeric } from './effect-meta';
import type { StatBreakdownResolver } from './types';

export interface EffectNodesToFormulaNodesOptions {
  format: FormulaFormat;
  operator?: '×' | '+';
  panel?: AttributePanel;
  build?: Build;
  buffs?: readonly CalculatorBuff[];
  buildsByActorId?: ReadonlyMap<string, Build>;
  visitedStats?: ReadonlySet<string>;
  idPrefix: string;
  resolveStatBreakdown?: StatBreakdownResolver;
}

/** Collect direct effect nodes feeding an attribute node without crossing nested effect or child attribute boundaries. */
export function collectDirectEffects(
  rootId: string | undefined,
  traceById: ReadonlyMap<string, CalculationTraceNode>,
  options: { stopAtAttributes?: boolean } = {},
): CalculationTraceNode[] {
  if (!rootId) return [];
  const stopAtAttributes = options.stopAtAttributes ?? true;
  const collected: CalculationTraceNode[] = [];
  const seenNodes = new Set<string>();
  const seenEffects = new Set<string>();

  function visit(id: string, isRoot: boolean) {
    if (seenNodes.has(id)) return;
    seenNodes.add(id);
    const node = traceById.get(id);
    if (!node) return;
    if (!isRoot && stopAtAttributes && node.kind === 'attribute') return;
    if (node.kind === 'effect') {
      const key = `${node.context?.effectInstanceId ?? node.definition.id}:${node.nodeId}`;
      if (!seenEffects.has(key)) {
        seenEffects.add(key);
        collected.push(node);
      }
      return;
    }
    // For max-stacking wrapper nodes, only walk the winning branch so unchosen alternatives are not double-listed.
    if (node.kind === 'node' && node.dependencies.length > 1 && node.dependencies.every(depId => traceById.get(depId)?.kind === 'effect')) {
      const target = traceNumeric(node);
      const winner = node.dependencies.find(depId => traceNumeric(traceById.get(depId)) === target) ?? node.dependencies[0];
      visit(winner, false);
      return;
    }
    for (const depId of node.dependencies) visit(depId, false);
  }

  visit(rootId, true);
  return collected;
}

/** Find a direct child attribute node under a composite stat trace without crossing effect boundaries. */
export function findChildAttribute(
  rootId: string | undefined,
  attributeNodeId: string,
  traceById: ReadonlyMap<string, CalculationTraceNode>,
): CalculationTraceNode | undefined {
  if (!rootId) return undefined;
  const seen = new Set<string>();
  const pending = [rootId];
  while (pending.length) {
    const id = pending.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const node = traceById.get(id);
    if (!node) continue;
    if (node.kind === 'attribute' && node.nodeId === attributeNodeId) return node;
    if (node.kind === 'effect') continue;
    if (id !== rootId && node.kind === 'attribute') continue;
    pending.push(...node.dependencies);
  }
  return undefined;
}

/** Convert collected effect trace nodes into formula breakdown nodes using the supplied stat resolver. */
export function effectNodesToFormulaNodesWithBreakdown(
  effects: readonly CalculationTraceNode[],
  traceById: ReadonlyMap<string, CalculationTraceNode>,
  options: EffectNodesToFormulaNodesOptions,
): FormulaNode[] {
  const operator = options.operator ?? '+';
  const rows: FormulaNode[] = [];
  for (const node of effects) {
    const val = traceNumeric(node);
    if (val === 0) continue;
    if (operator === '×' && val === 1) continue;
    const meta = resolveEffectMeta(node, options.buffs, options.build, options.buildsByActorId);
    const sub = extractEffectFormulaChildrenWithBreakdown(node, traceById, {
      format: options.format,
      panel: options.panel,
      build: options.build,
      buffs: options.buffs,
      buildsByActorId: options.buildsByActorId,
      visitedStats: options.visitedStats,
      resolveStatBreakdown: options.resolveStatBreakdown,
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

/** Group equipped artifact main/substat contributions for a single stat into a summed formula node. */
export function buildArtifactGroupNode(
  artifacts: PanelStaticBreakdown['artifacts'],
  stat: StatKey,
  format: FormulaFormat,
  idPrefix: string,
): FormulaNode | undefined {
  const matching = artifacts
    .filter(piece => piece.stat === stat && piece.value !== 0)
    .sort((a, b) => slotOrder[a.slot] - slotOrder[b.slot] || (a.kind === 'main' ? -1 : 1));
  if (!matching.length) return undefined;
  const resolvedFormat: FormulaFormat = format === 'number' ? 'raw' : format;
  const total = matching.reduce((sum, piece) => sum + piece.value, 0);
  const children: FormulaNode[] = matching.map((piece, index) => ({
    id: `${idPrefix}:${piece.slot}:${piece.kind}:${index}`,
    label: artifactSlotLabels[piece.slot],
    source: piece.kind === 'main' ? '主词条' : '副词条',
    kind: 'leaf',
    value: piece.value,
    format: resolvedFormat,
    operator: '+',
  }));
  return {
    id: `${idPrefix}:artifacts`,
    label: '圣遗物',
    source: `${matching.length} 个来源`,
    kind: 'sum',
    tone: 'artifact',
    value: total,
    format: resolvedFormat,
    operator: '+',
    children,
  };
}
