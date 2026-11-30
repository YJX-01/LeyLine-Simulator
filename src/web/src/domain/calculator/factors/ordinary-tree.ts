import { definitionKey, type Build, type CalculationTraceNode, type DamageResult, type EvaluatedValue, type StatKey } from '@leyline/schema';
import type { FormulaNode } from '../../shared/formula-tree';
import { buildStatBreakdown, collectDirectEffects, effectNodesToFormulaNodes, traceNumeric } from '../panel-breakdown';
import { buildAuthorityNode, buildCritNode, buildDefenseNode, buildMasteryFractionNode, buildResistanceNode, buildScalingChildren } from './common-nodes';
import { numeric, reactionNames, type TraceDependencies, type TreeContext } from './types';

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
  const factors: FormulaNode[] = [];

  // 1. 基础伤害区 = 技能主干 (属性 × 倍率 × 普通大权区) + 普通羽毛区 + 激化固定增伤
  const skillBaseStage = stages.get('skill-base');
  const scaledBaseNode = rootNodes.get('scaledBase');
  const baseMultiplierStage = stages.get('base-multiplier');
  const baseFlatStage = stages.get('base-flat');
  const reactionBaseStage = stages.get('reaction-base');
  const baseNode = rootNodes.get('base');

  const scalingChildren = buildScalingChildren(skillBaseStage?.traceId, ctx.real.scaling, trace, traceById, dependencies, ctx, actorBuild);
  const authorityNode = buildAuthorityNode('ordinary-authority', '普通大权区', [baseMultiplierStage?.traceId], traceById, ctx, actorBuild);
  const isMultiTerm = scalingChildren.length > 0 && scalingChildren.every(c => c.id.startsWith('scaling:term:'));
  const scalingSumVal = isMultiTerm ? scalingChildren.reduce((sum, node) => sum + (node.value ?? 0), 0) : null;
  const trunkKind = isMultiTerm && !authorityNode ? 'sum' : 'product';
  const trunkChildren = isMultiTerm
    ? (authorityNode
        ? [{ id: 'scaling:sum', label: '技能缩放', kind: 'sum' as const, value: scalingSumVal, format: 'number' as const, children: scalingChildren }, authorityNode]
        : scalingChildren)
    : [...scalingChildren, ...(authorityNode ? [authorityNode] : [])];

  const trunkNode: FormulaNode = {
    id: 'ordinary-trunk',
    label: '技能主干',
    kind: trunkKind,
    tone: 'base',
    value: numeric(scaledBaseNode) ?? numeric(skillBaseStage),
    format: 'number',
    operator: '+',
    children: trunkChildren,
  };

  const baseChildren: FormulaNode[] = [trunkNode];
  const flatVal = numeric(baseFlatStage);
  if (flatVal !== 0) {
    const flatEffects = collectDirectEffects(baseFlatStage?.traceId, traceById, { stopAtAttributes: false });
    const flatItems = effectNodesToFormulaNodes(flatEffects, traceById, {
      format: 'number', panel: ctx.real.panel, build: actorBuild, buffs: ctx.buffs, buildsByActorId: ctx.buildsByActorId, idPrefix: 'base-flat',
    });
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
  if (additiveVal != null && additiveVal !== 0) {
    const addNodes = dependencies(reactionBaseStage?.traceId, true);
    const additiveDef = addNodes.find(n => n.definition.id === 'additive')?.definition;
    const addKey = additiveDef ? definitionKey(additiveDef) : undefined;
    const addMap = new Map<string, CalculationTraceNode>();
    if (addKey) {
      for (const n of addNodes) if (definitionKey(n.definition) === addKey && !addMap.has(n.nodeId)) addMap.set(n.nodeId, n);
    }
    const levelMult = traceNumeric(addMap.get('levelMultiplier'));
    const coeff = traceNumeric(addMap.get('reactionCoefficient'));
    const emBonus = traceNumeric(addMap.get('emBonus'));
    const emNode = addMap.get('em');
    const emVal = traceNumeric(emNode);
    const emAttr = emNode ? dependencies(emNode.id, true).find(n => n.kind === 'attribute' && n.nodeId === 'attribute.elementalMastery') : undefined;
    const addBonusNode = addMap.get('reactionBonus');
    const factorVal = traceNumeric(addMap.get('factor'));
    const addBonusEffects = collectDirectEffects(addBonusNode?.id, traceById, { stopAtAttributes: false });
    const addBonusItems = effectNodesToFormulaNodes(addBonusEffects, traceById, {
      format: 'percent', panel: ctx.real.panel, build: actorBuild, buffs: ctx.buffs, buildsByActorId: ctx.buildsByActorId, idPrefix: 'additive-bonus',
    });

    const masteryChild = buildMasteryFractionNode('additive:em', 5, 1200, emVal, emBonus, emAttr, ctx, trace, actorBuild);
    const addFactorNode: FormulaNode = {
      id: 'additive:factor',
      label: '激化增伤倍率',
      kind: 'sum',
      tone: 'reaction',
      value: factorVal,
      format: 'multiplier',
      operator: '×',
      children: [
        { id: 'additive:one', label: '基础', kind: 'leaf', value: 1, format: 'percent', operator: '+' },
        masteryChild,
        ...addBonusItems,
      ],
    };

    baseChildren.push({
      id: 'reaction-base',
      label: '激化固定增伤',
      kind: 'product',
      tone: 'reaction',
      value: additiveVal,
      format: 'number',
      operator: '+',
      children: [
        { id: 'additive:level', label: '反应基础值', source: '角色等级', kind: 'leaf', value: levelMult, format: 'number' },
        { id: 'additive:coeff', label: '激化基础系数', kind: 'leaf', value: coeff, format: 'multiplier', operator: '×' },
        addFactorNode,
      ],
    });
  }

  factors.push({
    id: 'base',
    label: '基础伤害区',
    kind: baseChildren.length > 1 ? 'sum' : trunkKind,
    tone: 'base',
    value: numeric(baseNode) ?? numeric(scaledBaseNode),
    format: 'number',
    children: baseChildren.length > 1 ? baseChildren : trunkChildren,
  });

  // 2. 增伤区 = 1 + 元素/物理伤害加成 + 命中伤害加成 − 目标减伤
  const bonusStage = stages.get('bonus');
  if (bonusStage) {
    const bonusNodes = dependencies(bonusStage.traceId, true);
    const elemBonusInput = bonusNodes.find(n => n.nodeId === 'elementBonus');
    const hitBonusInput = bonusNodes.find(n => n.nodeId === 'hitBonus');
    const reductionInput = bonusNodes.find(n => n.nodeId === 'targetReduction');
    const elemAttr = elemBonusInput ? dependencies(elemBonusInput.id, true).find(n => n.kind === 'attribute') : undefined;
    const elemStatKey = elemAttr?.nodeId.replace(/^attribute\./, '') as StatKey | undefined;
    const elemVal = traceNumeric(elemBonusInput);
    const hitVal = traceNumeric(hitBonusInput);
    const redVal = traceNumeric(reductionInput);

    const bonusChildren: FormulaNode[] = [
      { id: 'bonus:one', label: '基础', kind: 'leaf', value: 1, format: 'percent', operator: '+' },
    ];
    if (elemVal != null && elemVal !== 0) {
      if (elemStatKey) {
        const elemStatNode = buildStatBreakdown({
          stat: elemStatKey,
          panel: ctx.real.panel,
          build: actorBuild,
          buffs: ctx.buffs,
          buildsByActorId: ctx.buildsByActorId,
          hitTrace: trace,
          hitTraceId: elemAttr?.id,
          totalOverride: elemVal,
        });
        bonusChildren.push({ ...elemStatNode, id: 'bonus:element', operator: '+' });
      } else {
        bonusChildren.push({ id: 'bonus:element', label: '元素或物理伤害加成', kind: 'leaf', value: elemVal, format: 'percent', operator: '+' });
      }
    }
    if (hitVal != null && hitVal !== 0) {
      const hitEffects = collectDirectEffects(hitBonusInput?.id, traceById);
      const hitItems = effectNodesToFormulaNodes(hitEffects, traceById, {
        format: 'percent', panel: ctx.real.panel, build: actorBuild, buffs: ctx.buffs, buildsByActorId: ctx.buildsByActorId, idPrefix: 'bonus:hit',
      });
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
      bonusChildren.push({ id: 'bonus:reduction', label: '目标减伤', kind: 'leaf', value: redVal, format: 'percent', operator: '−' });
    }
    factors.push({
      id: 'bonus',
      label: '增伤区',
      kind: 'sum',
      tone: 'bonus',
      value: numeric(bonusStage),
      format: 'multiplier',
      operator: '×',
      children: bonusChildren,
    });
  }

  // 3. 暴击区
  const critStage = stages.get('crit');
  if (critStage) {
    const expEvaluation = ctx.expected?.structured;
    const expOutput = expEvaluation?.outputs.find(e => e.outputId === output.outputId);
    const expCritStage = expOutput?.stages.find(s => s.id === 'crit')?.value;
    factors.push(buildCritNode(critStage.traceId, expCritStage?.traceId, expEvaluation?.trace ?? trace, trace, output.family, ctx, actorBuild));
  }

  // 4. 防御区
  const defenseStage = stages.get('defense');
  if (defenseStage) {
    factors.push(buildDefenseNode(defenseStage.traceId, numeric(defenseStage), traceById, dependencies, ctx, actorBuild));
  }

  // 5. 抗性区
  const resistanceStage = stages.get('resistance');
  if (resistanceStage) {
    factors.push(buildResistanceNode(resistanceStage.traceId, numeric(resistanceStage), traceById, dependencies, ctx, actorBuild));
  }

  // 6. 增幅反应区
  const ampStage = stages.get('amplification');
  const ampVal = numeric(ampStage);
  if (ampStage && ((ampVal != null && Math.abs(ampVal - 1) > 1e-9) || ctx.real.reaction?.family === 'amplifying')) {
    const ampNodes = dependencies(ampStage.traceId, true);
    const ampDef = ampNodes.find(n => n.definition.id === 'amplifying')?.definition;
    const ampKey = ampDef ? definitionKey(ampDef) : undefined;
    const ampMap = new Map<string, CalculationTraceNode>();
    if (ampKey) for (const n of ampNodes) if (definitionKey(n.definition) === ampKey && !ampMap.has(n.nodeId)) ampMap.set(n.nodeId, n);

    const coeff = traceNumeric(ampMap.get('reactionCoefficient')) ?? ctx.real.reaction?.coefficient ?? null;
    const emBonus = traceNumeric(ampMap.get('emBonus'));
    const emNode = ampMap.get('em');
    const emVal = traceNumeric(emNode) ?? ctx.real.reaction?.elementalMastery ?? null;
    const emAttr = emNode ? dependencies(emNode.id, true).find(n => n.kind === 'attribute' && n.nodeId === 'attribute.elementalMastery') : undefined;
    const bonusNode = ampMap.get('reactionBonus');
    const factorVal = traceNumeric(ampMap.get('factor'));
    const bonusEffects = collectDirectEffects(bonusNode?.id, traceById, { stopAtAttributes: false });
    const bonusItems = effectNodesToFormulaNodes(bonusEffects, traceById, {
      format: 'percent', panel: ctx.real.panel, build: actorBuild, buffs: ctx.buffs, buildsByActorId: ctx.buildsByActorId, idPrefix: 'amp-bonus',
    });

    const reactionTitle = ctx.damage.reaction && ctx.damage.reaction !== 'none' ? reactionNames[ctx.damage.reaction.type] : '增幅反应';
    const masteryChild = buildMasteryFractionNode('amp:em', 2.78, 1400, emVal, emBonus, emAttr, ctx, trace, actorBuild);
    const ampFactorNode: FormulaNode = {
      id: 'amp:factor',
      label: '增幅反应倍率',
      kind: 'sum',
      tone: 'reaction',
      value: factorVal,
      format: 'multiplier',
      operator: '×',
      children: [
        { id: 'amp:one', label: '基础', kind: 'leaf', value: 1, format: 'percent', operator: '+' },
        masteryChild,
        ...bonusItems,
      ],
    };

    factors.push({
      id: 'amplification',
      label: `${reactionTitle}增幅区`,
      kind: 'product',
      tone: 'reaction',
      value: ampVal,
      format: 'multiplier',
      operator: '×',
      children: [
        { id: 'amp:coeff', label: '增幅基础系数', kind: 'leaf', value: coeff, format: 'multiplier' },
        ampFactorNode,
      ],
    });
  }

  // 7. 擢升区
  const ordElevStage = stages.get('ordinary-elevation');
  const ordElevVal = numeric(ordElevStage);
  if (ordElevStage && ordElevVal != null && Math.abs(ordElevVal - 1) > 1e-9) {
    const elevEffects = collectDirectEffects(ordElevStage.traceId, traceById, { stopAtAttributes: false });
    const elevItems = effectNodesToFormulaNodes(elevEffects, traceById, {
      format: 'multiplier', operator: '×', panel: ctx.real.panel, build: actorBuild, buffs: ctx.buffs, buildsByActorId: ctx.buildsByActorId, idPrefix: 'ord-elev',
    });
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
