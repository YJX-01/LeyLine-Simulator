import { definitionKey, type Build, type CalculationTraceNode, type DamageResult, type EvaluatedValue } from '@leyline/schema';
import { damageNumber, formatPercent, type FormulaNode, type FormulaState } from '../../shared/formula-tree';
import { collectDirectEffects, effectNodesToFormulaNodes, traceNumeric } from '../panel';
import { damageFamilyLabel } from '../../shared/workbench-labels';
import { buildCritNode, buildMasteryFractionNode, buildResistanceNode } from './common-nodes';
import { buildReactionHitL1Factors } from './reaction-l1';
import { numeric, traceReader, type TraceDependencies, type TreeContext } from './types';

export { buildReactionHitL1Factors };

export function collectIndividualNodes(
  itemRootId: string,
  traceById: ReadonlyMap<string, CalculationTraceNode>,
): Map<string, CalculationTraceNode> {
  const root = traceById.get(itemRootId);
  const map = new Map<string, CalculationTraceNode>();
  if (!root) return map;
  const targetKey = definitionKey(root.definition);
  const seen = new Set<string>();
  const pending = [itemRootId];
  while (pending.length) {
    const id = pending.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const node = traceById.get(id);
    if (!node || definitionKey(node.definition) !== targetKey) continue;
    if (!map.has(node.nodeId)) map.set(node.nodeId, node);
    pending.push(...node.dependencies);
  }
  return map;
}

export function buildBoundAggregateTree(
  output: NonNullable<DamageResult['structured']>['outputs'][number],
  trace: readonly CalculationTraceNode[],
  traceById: ReadonlyMap<string, CalculationTraceNode>,
  dependencies: TraceDependencies,
  ctx: TreeContext,
): FormulaNode | null {
  const aggData = output.aggregation;
  if (!aggData?.states.length) return null;

  const findAggNodes = (rootId: string | undefined, list: readonly CalculationTraceNode[]) => {
    const byId = new Map(list.map(n => [n.id, n]));
    const outer = rootId ? byId.get(rootId) : undefined;
    const inner = outer?.dependencies[0] ? byId.get(outer.dependencies[0]) : undefined;
    return { byId, outer, inner };
  };

  const realAgg = findAggNodes(output.value.traceId, trace);
  const expectedOutput = ctx.expected?.structured?.outputs.find(e => e.outputId === output.outputId);
  const expectedTrace = ctx.expected?.structured?.trace ?? [];
  const expectedAgg = expectedOutput ? findAggNodes(expectedOutput.value.traceId, expectedTrace) : undefined;
  const expectedDeps = traceReader(expectedTrace);

  const contributorCount = output.contributorIds.length;
  const actorName = (id: string) =>
    ctx.actors?.find(actor => actor.id === id)?.build?.character.identity.name
    ?? ctx.buildsByActorId.get(id)?.character.identity.name
    ?? id;

  const buildContributorNode = (
    stateIndex: number,
    entry: NonNullable<typeof aggData>['states'][number]['ranking'][number],
    rankIndex: number,
    sourceTrace: readonly CalculationTraceNode[],
    sourceById: ReadonlyMap<string, CalculationTraceNode>,
    sourceDeps: TraceDependencies,
    innerAggNode: CalculationTraceNode | undefined,
    expectedCritRootId?: string,
  ): FormulaNode => {
    const cIndex = output.contributorIds.indexOf(entry.contributorId);
    const itemTraceId = innerAggNode && cIndex >= 0
      ? innerAggNode.dependencies[stateIndex * contributorCount + cIndex]
      : undefined;
    const itemNodes = itemTraceId ? collectIndividualNodes(itemTraceId, sourceById) : new Map<string, CalculationTraceNode>();
    const actorBuild = ctx.buildsByActorId.get(entry.contributorId) ?? ctx.defaultBuild;
    const l1Factors = buildReactionHitL1Factors({
      family: output.family,
      origin: 'individual',
      prefixId: `agg:s${stateIndex}:c${entry.contributorId}`,
      rootNodes: itemNodes,
      stages: new Map(),
      trace: sourceTrace,
      traceById: sourceById,
      dependencies: sourceDeps,
      ctx,
      actorBuild,
      expectedCritTraceId: expectedCritRootId,
      expectedTrace: expectedTrace.length ? expectedTrace : sourceTrace,
    });
    return {
      id: `agg:s${stateIndex}:rank${rankIndex}:${entry.contributorId}`,
      label: actorName(entry.contributorId),
      source: contributorCount > 1 ? `第 ${rankIndex + 1} 位贡献` : undefined,
      kind: 'product',
      tone: 'reaction',
      value: entry.value,
      weight: entry.weight,
      format: 'number',
      operator: '+',
      children: l1Factors,
    };
  };

  // Single contributor: expand weight × L1 factors directly on the top formula
  if (contributorCount === 1 && aggData.states[0]?.ranking.length === 1) {
    const entry = aggData.states[0].ranking[0];
    const itemTraceId = realAgg.inner?.dependencies[0];
    const itemNodes = itemTraceId ? collectIndividualNodes(itemTraceId, traceById) : new Map<string, CalculationTraceNode>();
    const actorBuild = ctx.buildsByActorId.get(entry.contributorId) ?? ctx.defaultBuild;

    let expCritId: string | undefined;
    let expBranchTrace: readonly CalculationTraceNode[] = trace;
    const overrideRateTraceId = expectedAgg?.outer?.dependencies[1];
    if (expectedOutput?.aggregation?.states.length) {
      const states = expectedOutput.aggregation.states;
      const critStateIndex = states.findIndex(s => s.id.endsWith('=true')) >= 0 ? states.findIndex(s => s.id.endsWith('=true')) : 0;
      const expItemTraceId = expectedAgg?.inner?.dependencies[critStateIndex];
      if (expItemTraceId) {
        const expItemNodes = collectIndividualNodes(expItemTraceId, expectedAgg!.byId);
        expCritId = expItemNodes.get('critFactor')?.id;
        expBranchTrace = expectedTrace;
      }
    }

    const l1 = buildReactionHitL1Factors({
      family: output.family,
      origin: 'individual',
      prefixId: `agg:single:${entry.contributorId}`,
      rootNodes: itemNodes,
      stages: new Map(),
      trace,
      traceById,
      dependencies,
      ctx,
      actorBuild,
      expectedCritTraceId: expCritId,
      expectedTrace: expBranchTrace,
      overrideRateTraceId,
    });

    const weightNode: FormulaNode = {
      id: 'agg:weight',
      label: '排名权重',
      source: '单人最高贡献',
      kind: 'leaf',
      tone: 'reaction',
      value: entry.weight,
      format: 'multiplier',
    };
    return {
      id: 'root:reaction-aggregate',
      label: damageFamilyLabel(output.family),
      kind: 'product',
      value: numeric(expectedOutput?.value ?? output.value),
      format: 'number',
      children: [weightNode, ...l1],
    };
  }

  // Multi-contributor reaction (always aligned to expected probability states when available)
  const useExpectedAgg = Boolean(!ctx.guaranteedCrit && expectedOutput?.aggregation?.states.length);
  const rawStates = useExpectedAgg ? expectedOutput!.aggregation!.states : aggData.states;
  const sTrace = useExpectedAgg ? expectedTrace : trace;
  const sById = useExpectedAgg ? expectedAgg!.byId : traceById;
  const sDeps = useExpectedAgg ? expectedDeps : dependencies;
  const sInner = useExpectedAgg ? expectedAgg!.inner : realAgg.inner;

  const states: FormulaState[] = rawStates.map((state, sIdx) => ({
    id: state.id,
    label: state.id === 'fixed' ? '固定状态' : `分支 ${sIdx + 1}（${formatPercent(state.probability)}）`,
    probability: state.probability,
    value: state.value,
    ranking: state.ranking.map((entry, rIdx) => buildContributorNode(sIdx, entry, rIdx, sTrace, sById, sDeps, sInner)),
  }));

  return {
    id: 'root:reaction-aggregate',
    label: damageFamilyLabel(output.family),
    kind: 'weighted-sum',
    tone: 'reaction',
    value: numeric((useExpectedAgg ? expectedOutput!.value : output.value)),
    format: 'number',
    children: states[0].ranking,
    ...(states.length > 1 ? { states } : {}),
  };
}

export function buildTransformativeTree(
  output: NonNullable<DamageResult['structured']>['outputs'][number],
  stages: Map<string, EvaluatedValue>,
  rootNodes: Map<string, CalculationTraceNode>,
  trace: readonly CalculationTraceNode[],
  traceById: ReadonlyMap<string, CalculationTraceNode>,
  dependencies: TraceDependencies,
  ctx: TreeContext,
  actorBuild?: Build,
): FormulaNode {
  const levelNode = rootNodes.get('levelMultiplier');
  const coeffNode = rootNodes.get('reactionCoefficient');
  const emNode = rootNodes.get('em');
  const emBonusNode = rootNodes.get('emBonus');
  const bonusNode = rootNodes.get('reactionBonus');
  const factorNode = rootNodes.get('factor');
  const baseNode = rootNodes.get('reactionBase');
  const flatNode = rootNodes.get('flatBaseBonus');
  const withFlatNode = rootNodes.get('withFlat');
  const critNode = rootNodes.get('critFactor');
  const resNode = rootNodes.get('resistanceFactor');

  const levelVal = traceNumeric(levelNode);
  const levelAttr = levelNode ? dependencies(levelNode.id, true).find(n => n.kind === 'attribute' && n.nodeId === 'attribute.level') : undefined;
  const charLevel = traceNumeric(levelAttr);
  const coeffVal = traceNumeric(coeffNode);
  const emVal = traceNumeric(emNode);
  const emBonusVal = traceNumeric(emBonusNode);
  const emAttr = emNode ? dependencies(emNode.id, true).find(n => n.kind === 'attribute' && n.nodeId === 'attribute.elementalMastery') : undefined;
  const factorVal = traceNumeric(factorNode);
  const bonusEffects = collectDirectEffects(bonusNode?.id, traceById, { stopAtAttributes: false });
  const bonusItems = effectNodesToFormulaNodes(bonusEffects, traceById, {
    format: 'percent', panel: ctx.real.panel, build: actorBuild, buffs: ctx.buffs, buildsByActorId: ctx.buildsByActorId, idPrefix: 'trans:bonus',
  });

  const trunkChildren: FormulaNode[] = [
    {
      id: 'trans:level',
      label: '反应基础值',
      source: charLevel != null ? `${damageNumber(charLevel)} 级` : '角色等级',
      kind: 'leaf',
      value: levelVal,
      format: 'number',
    },
    {
      id: 'trans:coeff',
      label: '剧变基础系数',
      kind: 'leaf',
      value: coeffVal,
      format: 'multiplier',
      operator: '×',
    },
    {
      id: 'trans:factor',
      label: '剧变增伤倍率',
      kind: 'sum',
      tone: 'reaction',
      value: factorVal,
      format: 'multiplier',
      operator: '×',
      children: [
        { id: 'trans:factor:one', label: '基础', kind: 'leaf', value: 1, format: 'percent', operator: '+' },
        buildMasteryFractionNode('trans:em', 16, 2000, emVal, emBonusVal, emAttr, ctx, trace, actorBuild),
        ...bonusItems,
      ],
    },
  ];

  const trunkNode: FormulaNode = {
    id: 'trans:trunk',
    label: '剧变主干伤害',
    kind: 'product',
    tone: 'base',
    value: traceNumeric(baseNode),
    format: 'number',
    operator: '+',
    children: trunkChildren,
  };

  const flatVal = traceNumeric(flatNode);
  const coreChildren: FormulaNode[] = [trunkNode];
  if (flatVal != null && flatVal !== 0) {
    const flatEffects = collectDirectEffects(flatNode?.id, traceById, { stopAtAttributes: false });
    const flatItems = effectNodesToFormulaNodes(flatEffects, traceById, {
      format: 'number', panel: ctx.real.panel, build: actorBuild, buffs: ctx.buffs, buildsByActorId: ctx.buildsByActorId, idPrefix: 'trans:flat',
    });
    coreChildren.push({
      id: 'trans:flat',
      label: '剧变羽毛区',
      kind: flatItems.length ? 'sum' : 'leaf',
      tone: 'flat',
      value: flatVal,
      format: 'number',
      operator: '+',
      ...(flatItems.length ? { children: flatItems } : {}),
    });
  }

  const factors: FormulaNode[] = [
    {
      id: 'transformative-core',
      label: '剧变核心伤害区',
      kind: coreChildren.length > 1 ? 'sum' : 'product',
      tone: 'base',
      value: traceNumeric(withFlatNode),
      format: 'number',
      children: coreChildren.length > 1 ? coreChildren : trunkChildren,
    },
  ];

  const critStage = stages.get('crit');
  if (critStage || critNode) {
    const expCritStage = ctx.expected?.structured?.outputs.find(o => o.outputId === output.outputId)?.stages.find(s => s.id === 'crit')?.value;
    factors.push(buildCritNode(critNode?.id ?? critStage?.traceId, expCritStage?.traceId, ctx.expected?.structured?.trace ?? trace, trace, 'transformative', ctx, actorBuild));
  }

  const resStage = stages.get('resistance');
  if (resStage || resNode) {
    factors.push(buildResistanceNode(resNode?.id ?? resStage?.traceId, traceNumeric(resNode) ?? numeric(resStage), traceById, dependencies, ctx, actorBuild));
  }

  return {
    id: 'root:transformative',
    label: '剧变伤害',
    kind: 'product',
    value: numeric(output.value),
    format: 'number',
    children: factors,
  };
}
