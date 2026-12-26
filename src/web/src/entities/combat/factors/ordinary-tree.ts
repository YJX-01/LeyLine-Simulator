import type { Build, CalculationTraceNode, DamageResult, EvaluatedValue, StatKey } from '@leyline/schema';
import type { FormulaNode } from '../../../shared/lib/formula-tree';
import { buildStatBreakdown, traceNumeric } from '../panel';
import {
  buildAuthorityNode,
  buildCritNode,
  buildDefenseNode,
  buildMasteryFractionNode,
  buildResistanceNode,
  buildScalingChildren,
  effectChildren,
  extractDefNodeMap,
  leafNode,
  numeric,
  panelContext,
  reactionNames,
  type TraceDependencies,
  type TreeContext,
} from './common-nodes';

function buildReactionFactorNode(
  id: string,
  label: string,
  defId: string,
  coeffLabel: string,
  factorLabel: string,
  bonusPrefix: string,
  emArgs: [string, number, number],
  stage: EvaluatedValue,
  value: number | null,
  trace: readonly CalculationTraceNode[],
  traceById: ReadonlyMap<string, CalculationTraceNode>,
  dependencies: TraceDependencies,
  ctx: TreeContext,
  actorBuild?: Build,
  operator: '+' | '×' = '×',
  fallbackCoeff: number | null = null,
  fallbackEm: number | null = null,
): FormulaNode {
  const map = extractDefNodeMap(dependencies(stage.traceId, true), defId);
  const emNode = map.get('em');
  const emAttr = emNode
    ? dependencies(emNode.id, true).find(n => n.kind === 'attribute' && n.nodeId === 'attribute.elementalMastery')
    : undefined;
  const bonusItems = effectChildren(map.get('reactionBonus')?.id, traceById, bonusPrefix, 'percent', ctx, actorBuild);
  const prefix = emArgs[0].split(':')[0];
  return {
    id,
    label,
    kind: 'product',
    tone: 'reaction',
    value,
    format: id === 'reaction-base' ? 'number' : 'multiplier',
    operator,
    children: [
      ...(id === 'reaction-base'
        ? [leafNode('additive:level', '反应基础值', traceNumeric(map.get('levelMultiplier')), 'number')]
        : []),
      leafNode(
        `${prefix}:coeff`,
        coeffLabel,
        traceNumeric(map.get('reactionCoefficient')) ?? fallbackCoeff,
        'multiplier',
        id === 'reaction-base' ? '×' : undefined,
      ),
      {
        id: `${prefix}:factor`,
        label: factorLabel,
        kind: 'sum',
        tone: 'reaction',
        value: traceNumeric(map.get('factor')),
        format: 'multiplier',
        operator: '×',
        children: [
          leafNode(`${prefix}:one`, '基础', 1, 'percent', '+'),
          buildMasteryFractionNode(
            emArgs[0],
            emArgs[1],
            emArgs[2],
            traceNumeric(emNode) ?? fallbackEm,
            traceNumeric(map.get('emBonus')),
            emAttr,
            ctx,
            trace,
            actorBuild,
          ),
          ...bonusItems,
        ],
      },
    ],
  };
}

function buildOrdinaryBonusNode(
  bonusStage: EvaluatedValue,
  trace: readonly CalculationTraceNode[],
  traceById: ReadonlyMap<string, CalculationTraceNode>,
  dependencies: TraceDependencies,
  ctx: TreeContext,
  actorBuild?: Build,
): FormulaNode {
  const bonusNodes = dependencies(bonusStage.traceId, true);
  const elemBonusInput = bonusNodes.find(n => n.nodeId === 'elementBonus');
  const hitBonusInput = bonusNodes.find(n => n.nodeId === 'hitBonus');
  const reductionInput = bonusNodes.find(n => n.nodeId === 'targetReduction');
  const elemAttr = elemBonusInput
    ? dependencies(elemBonusInput.id, true).find(n => n.kind === 'attribute')
    : undefined;
  const elemStatKey = elemAttr?.nodeId.replace(/^attribute\./, '') as StatKey | undefined;
  const elemVal = traceNumeric(elemBonusInput);
  const hitVal = traceNumeric(hitBonusInput);
  const redVal = traceNumeric(reductionInput);
  const bonusChildren: FormulaNode[] = [leafNode('bonus:one', '基础', 1, 'percent', '+')];
  if (elemVal != null && elemVal !== 0) {
    if (elemStatKey) {
      const elemBreakdown = buildStatBreakdown(
        { stat: elemStatKey, ...panelContext(ctx, actorBuild), totalOverride: elemVal },
        trace,
        elemAttr?.id,
      );
      bonusChildren.push({ ...elemBreakdown, id: 'bonus:element', operator: '+' });
    } else {
      bonusChildren.push(leafNode('bonus:element', '元素或物理伤害加成', elemVal, 'percent', '+'));
    }
  }
  if (hitVal != null && hitVal !== 0) {
    const hitItems = effectChildren(hitBonusInput?.id, traceById, 'bonus:hit', 'percent', ctx, actorBuild, '+', true);
    bonusChildren.push({
      id: 'bonus:hit',
      label: '命中伤害加成',
      kind: hitItems.length ? 'sum' : 'leaf',
      tone: 'bonus',
      value: hitVal,
      format: 'percent',
      operator: '+',
      ...(hitItems.length ? { children: hitItems } : {}),
    });
  }
  if (redVal != null && redVal !== 0) {
    bonusChildren.push(leafNode('bonus:reduction', '目标减伤', redVal, 'percent', '−'));
  }
  return {
    id: 'bonus',
    label: '增伤区',
    kind: 'sum',
    tone: 'bonus',
    value: numeric(bonusStage),
    format: 'multiplier',
    operator: '×',
    children: bonusChildren,
  };
}

export function buildOrdinaryTree(
  output: NonNullable<DamageResult['structured']>['outputs'][number],
  stages: Map<string, EvaluatedValue>,
  rootNodes: Map<string, CalculationTraceNode>,
  trace: readonly CalculationTraceNode[],
  traceById: ReadonlyMap<string, CalculationTraceNode>,
  dependencies: TraceDependencies,
  ctx: TreeContext,
  actorBuild?: Build,
): FormulaNode {
  const skillBaseStage = stages.get('skill-base');
  const scaledBaseNode = rootNodes.get('scaledBase');
  const baseFlatStage = stages.get('base-flat');
  const reactionBaseStage = stages.get('reaction-base');
  const scalingChildren = buildScalingChildren(
    skillBaseStage?.traceId,
    ctx.real.scaling,
    trace,
    traceById,
    dependencies,
    ctx,
    actorBuild,
  );
  const authorityNode = buildAuthorityNode(
    'ordinary-authority',
    '普通大权区',
    [stages.get('base-multiplier')?.traceId],
    traceById,
    ctx,
    actorBuild,
  );
  const isMultiTerm = scalingChildren.length > 0 && scalingChildren.every(c => c.id.startsWith('scaling:term:'));
  const trunkKind = isMultiTerm && !authorityNode ? 'sum' : 'product';
  const trunkChildren: FormulaNode[] = isMultiTerm
    ? (authorityNode
      ? [
        {
          id: 'scaling:sum',
          label: '技能基础伤',
          kind: 'sum',
          value: scalingChildren.reduce((s, n) => s + (n.value ?? 0), 0),
          format: 'number',
          children: scalingChildren,
        },
        authorityNode,
      ]
      : scalingChildren)
    : [...scalingChildren, ...(authorityNode ? [authorityNode] : [])];

  const baseChildren: FormulaNode[] = [
    {
      id: 'ordinary-trunk',
      label: '技能主干',
      kind: trunkKind,
      tone: 'base',
      value: numeric(scaledBaseNode) ?? numeric(skillBaseStage),
      format: 'number',
      operator: '+',
      children: trunkChildren,
    },
  ];
  const flatVal = numeric(baseFlatStage);
  if (flatVal !== 0) {
    const flatItems = effectChildren(baseFlatStage?.traceId, traceById, 'base-flat', 'number', ctx, actorBuild);
    baseChildren.push({
      id: 'base-flat',
      label: '普通羽毛区',
      kind: flatItems.length ? 'sum' : 'leaf',
      tone: 'flat',
      value: flatVal,
      format: 'number',
      operator: '+',
      ...(flatItems.length ? { children: flatItems } : {}),
    });
  }
  const additiveVal = numeric(reactionBaseStage);
  if (reactionBaseStage && additiveVal != null && additiveVal !== 0) {
    baseChildren.push(
      buildReactionFactorNode(
        'reaction-base',
        '激化固定增伤',
        'additive',
        '激化基础系数',
        '激化增伤倍率',
        'additive-bonus',
        ['additive:em', 5, 1200],
        reactionBaseStage,
        additiveVal,
        trace,
        traceById,
        dependencies,
        ctx,
        actorBuild,
        '+',
      ),
    );
  }

  const factors: FormulaNode[] = [
    {
      id: 'base',
      label: '基础伤害区',
      kind: baseChildren.length > 1 ? 'sum' : trunkKind,
      tone: 'base',
      value: numeric(rootNodes.get('base')) ?? numeric(scaledBaseNode),
      format: 'number',
      children: baseChildren.length > 1 ? baseChildren : trunkChildren,
    },
  ];
  const bonusStage = stages.get('bonus');
  if (bonusStage) {
    factors.push(buildOrdinaryBonusNode(bonusStage, trace, traceById, dependencies, ctx, actorBuild));
  }
  const critStage = stages.get('crit');
  if (critStage) {
    const expEval = ctx.expected?.structured;
    const expCritId = expEval?.outputs
      .find(e => e.outputId === output.outputId)
      ?.stages.find(s => s.id === 'crit')?.value.traceId;
    factors.push(
      buildCritNode(critStage.traceId, expCritId, expEval?.trace ?? trace, trace, output.family, ctx, actorBuild),
    );
  }
  const defenseStage = stages.get('defense');
  if (defenseStage) {
    factors.push(
      buildDefenseNode(defenseStage.traceId, numeric(defenseStage), traceById, dependencies, ctx, actorBuild),
    );
  }
  const resistanceStage = stages.get('resistance');
  if (resistanceStage) {
    factors.push(
      buildResistanceNode(resistanceStage.traceId, numeric(resistanceStage), traceById, dependencies, ctx, actorBuild),
    );
  }

  const ampStage = stages.get('amplification');
  const ampVal = numeric(ampStage);
  if (ampStage && ((ampVal != null && Math.abs(ampVal - 1) > 1e-9) || ctx.real.reaction?.family === 'amplifying')) {
    const title = ctx.damage.reaction && ctx.damage.reaction !== 'none'
      ? reactionNames[ctx.damage.reaction.type]
      : '增幅反应';
    factors.push(
      buildReactionFactorNode(
        'amplification',
        `${title}增幅区`,
        'amplifying',
        '增幅基础系数',
        '增幅反应倍率',
        'amp-bonus',
        ['amp:em', 2.78, 1400],
        ampStage,
        ampVal,
        trace,
        traceById,
        dependencies,
        ctx,
        actorBuild,
        '×',
        ctx.real.reaction?.coefficient ?? null,
        ctx.real.reaction?.elementalMastery ?? null,
      ),
    );
  }
  const ordElevStage = stages.get('ordinary-elevation');
  const ordElevVal = numeric(ordElevStage);
  if (ordElevStage && ordElevVal != null && Math.abs(ordElevVal - 1) > 1e-9) {
    const elevItems = effectChildren(ordElevStage.traceId, traceById, 'ord-elev', 'multiplier', ctx, actorBuild, '×');
    factors.push({
      id: 'ordinary-elevation',
      label: '擢升区',
      kind: elevItems.length ? 'product' : 'leaf',
      tone: 'elevation',
      value: ordElevVal,
      format: 'multiplier',
      operator: '×',
      ...(elevItems.length ? { children: elevItems } : {}),
    });
  }
  return {
    id: 'root:ordinary',
    label: '普通伤害',
    kind: 'product',
    value: numeric(output.value),
    format: 'number',
    children: factors,
  };
}
