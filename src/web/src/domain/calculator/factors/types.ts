import { definitionKey, type Build, type CalculationTraceNode, type DamageRequest, type DamageResult, type EvaluatedValue, type Project } from '@leyline/schema';
import type { CalculatorBuff } from '../../calculator-buffs';
import type { FormulaTone } from '../../formula-tree';
import { traceNumeric } from '../../panel-breakdown';

/** Current-format files can carry support notes written by earlier catalog revisions. */
export function calculatorSupportText(message: string) {
  return message.replace(/(?:尚|仍)?待(?:核实|核验|确认)/g, '尚无验证结论').replaceAll('需补充条件', '缺少计算所需的输入');
}

export const critNames = { noncritical: '非暴击', critical: '暴击', expected: '期望' };
export const reactionNames = { none: '无反应', vaporize: '蒸发', melt: '融化', aggravate: '超激化', spread: '蔓激化' };

export const numeric = (entry?: EvaluatedValue | CalculationTraceNode) =>
  entry?.state === 'known' && entry.value?.kind === 'quantity' ? entry.value.value : null;

export type Row = [string, string];
export type TraceDependencies = (start?: string, stopAtEffects?: boolean) => CalculationTraceNode[];

export interface TreeContext {
  real: DamageResult;
  expected?: DamageResult;
  damage: DamageRequest;
  buffs: readonly CalculatorBuff[];
  guaranteedCrit: boolean;
  buildsByActorId: Map<string, Build>;
  defaultBuild?: Build;
  actors?: Project['candidate']['actors'];
}

export interface BuildDamageFormulaTreeOptions {
  real: DamageResult;
  expected?: DamageResult;
  damage: DamageRequest;
  buffs: readonly CalculatorBuff[];
  guaranteedCrit?: boolean;
  build?: Build;
  actors?: Project['candidate']['actors'];
}

export function traceReader(nodes: readonly CalculationTraceNode[]): TraceDependencies {
  const trace = new Map(nodes.map(node => [node.id, node]));
  const branches = new Map<string, CalculationTraceNode[]>();
  const directBranches = new Map<string, CalculationTraceNode[]>();
  return function dependencies(start?: string, stopAtEffects = false) {
    if (!start) return [];
    const cache = stopAtEffects ? directBranches : branches;
    const cached = cache.get(start);
    if (cached) return cached;
    const pending = [start], visited = new Set<string>(), collected: CalculationTraceNode[] = [];
    while (pending.length) {
      const id = pending.pop()!;
      if (visited.has(id)) continue;
      visited.add(id);
      const node = trace.get(id);
      if (!node) continue;
      collected.push(node);
      if (!stopAtEffects || node.kind !== 'effect') pending.push(...node.dependencies);
    }
    cache.set(start, collected);
    return collected;
  };
}

export function findAttributeInBranch(nodes: readonly CalculationTraceNode[], attrId: string, expectedValue?: number | null): CalculationTraceNode | undefined {
  const matches = nodes.filter(node => node.kind === 'attribute' && node.nodeId === attrId);
  if (!matches.length) return undefined;
  if (matches.length === 1 || expectedValue == null) return matches[0];
  return matches.find(node => {
    const value = traceNumeric(node);
    return value != null && Math.abs(value - expectedValue) < 1e-6;
  }) ?? matches[0];
}

export function findScalingTermsFromTrace(
  skillBaseId: string | undefined,
  traceById: ReadonlyMap<string, CalculationTraceNode>,
  dependencies: TraceDependencies,
): DamageResult['scaling'] {
  if (!skillBaseId) return [];
  const startNode = traceById.get(skillBaseId);
  const startNodes = dependencies(skillBaseId, true);
  // Handle product.damage wrapping scaled-damage (e.g. Nefer)
  const productNode = startNodes.find(node => node.definition.id === 'product.damage');
  const basisCall = productNode ? startNodes.find(node => node.nodeId === 'basis' && definitionKey(node.definition) === definitionKey(productNode.definition)) : undefined;
  const searchId = basisCall?.dependencies[0] ?? startNode?.id;
  const branchNodes = dependencies(searchId, true);
  const attr = branchNodes.find(node => node.kind === 'attribute' && node.nodeId.startsWith('attribute.'));
  const ratio = branchNodes.find(node => node.nodeId === 'ratio' && node.kind === 'read');
  const contrib = branchNodes.find(node => node.nodeId === '$term0.scaled' || node.nodeId === '$term0.value');
  if (!attr) return [];
  const stat = attr.nodeId.slice('attribute.'.length) as DamageResult['scaling'][number]['stat'];
  return [{
    stat,
    parameter: ratio?.nodeId ?? 'ratio',
    attribute: traceNumeric(attr),
    multiplier: traceNumeric(ratio),
    contribution: traceNumeric(contrib) ?? traceNumeric(traceById.get(searchId ?? '')),
  }];
}

export const toneOrder: Record<FormulaTone, number> = {
  base: 0,
  bonus: 1,
  crit: 2,
  defense: 3,
  resistance: 4,
  reaction: 5,
  elevation: 6,
  stat: 7,
  white: 8,
  percent: 9,
  flat: 10,
  artifact: 11,
  mastery: 12,
  authority: 13,
  buff: 14,
  neutral: 15,
};
