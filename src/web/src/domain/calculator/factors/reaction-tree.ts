import { definitionKey, type Build, type CalculationTraceNode, type DamageResult, type EvaluatedValue } from '@leyline/schema';
import { damageNumber, formatPercent, type FormulaNode, type FormulaState } from '../../shared/formula-tree';
import { collectDirectEffects, effectNodesToFormulaNodes, traceNumeric } from '../panel-breakdown';
import { damageFamilyLabel } from '../../shared/workbench-labels';
import { buildAuthorityNode, buildCritNode, buildMasteryFractionNode, buildResistanceNode, buildScalingChildren } from './common-nodes';
import { numeric, traceReader, type TraceDependencies, type TreeContext } from './types';

export function buildReactionHitL1Factors(options: {
  family: string;
  origin: 'direct' | 'individual';
  prefixId: string;
  rootNodes: Map<string, CalculationTraceNode>;
  stages: Map<string, EvaluatedValue>;
  trace: readonly CalculationTraceNode[];
  traceById: ReadonlyMap<string, CalculationTraceNode>;
  dependencies: TraceDependencies;
  ctx: TreeContext;
  actorBuild?: Build;
  expectedCritTraceId?: string;
  expectedTrace?: readonly CalculationTraceNode[];
  overrideRateTraceId?: string;
  outputId?: string;
}): FormulaNode[] {
  const { family, origin, prefixId, rootNodes, stages, trace, traceById, dependencies, ctx, actorBuild } = options;
  const isStellar = family.startsWith('stellar-');
  const title = isStellar ? '星烁' : '月曜';
  const factors: FormulaNode[] = [];

  // Core damage = trunk + feather flat bonus
  const withFlatNode = rootNodes.get('withFlat');
  const afterReactionNode = rootNodes.get('afterReactionBonus');
  const flatNode = rootNodes.get('flatBaseBonus');
  const baseDamageBonusNode = rootNodes.get('baseDamageBonus');
  const scaledNode = rootNodes.get('scaledBase');
  const levelMultNode = rootNodes.get('levelMultiplier');
  const coeffNode = rootNodes.get('reactionCoefficient');
  const baseFactorNode = rootNodes.get('baseFactor');
  const reactionBaseBonusNode = rootNodes.get('reactionBaseBonus');
  const emBonusNode = rootNodes.get('emBonus');
  const emNode = rootNodes.get('em');
  const reactionFactorNode = rootNodes.get('reactionFactor');
  const reactionBonusNode = rootNodes.get('reactionBonus');
  const critNode = rootNodes.get('critFactor');
  const resNode = rootNodes.get('resistanceFactor');
  const elevNode = rootNodes.get('elevationFactor');
  const generalBaseMultNode = rootNodes.get('baseMultiplier');

  // Inspect product.damage inside scaledBase (stellar direct) or inside skillBase (lunar e.g. Nefer)
  const scaledDeps = scaledNode ? dependencies(scaledNode.dependencies[0], true) : [];
  const topProduct = scaledDeps.find(n => n.definition.id === 'product.damage');
  const topProductDefKey = topProduct ? definitionKey(topProduct.definition) : undefined;
  const topProductPort = (id: string) => topProductDefKey
    ? scaledDeps.find(n => n.nodeId === id && definitionKey(n.definition) === topProductDefKey)
    : undefined;
  const productBasis = topProductPort('basis');
  const productRate = topProductPort('rate');

  const baseDamageBonusVal = traceNumeric(baseDamageBonusNode);
  const hasBaseDamageBonus = baseDamageBonusVal != null && Math.abs(baseDamageBonusVal) > 1e-9;

  const trunkChildren: FormulaNode[] = [];
  const specialAuthAttrId = isStellar ? productRate?.dependencies[0] : undefined;
  const innerAuthAttrId = !isStellar && productRate?.id ? productRate.id : undefined;

  if (origin === 'direct') {
    const skillBaseId = productBasis?.dependencies[0] ?? scaledNode?.id;
    const scalingNodes = buildScalingChildren(skillBaseId, ctx.real.scaling, trace, traceById, dependencies, ctx, actorBuild);
    const isMultiTerm = scalingNodes.length > 0 && scalingNodes.every(c => c.id.startsWith('scaling:term:'));
    const scalingSumVal = isMultiTerm ? scalingNodes.reduce((sum, node) => sum + (node.value ?? 0), 0) : null;

    if (hasBaseDamageBonus) {
      const innerAuth = innerAuthAttrId
        ? buildAuthorityNode(
            `${prefixId}:inner-auth`,
            `${title}大权区`,
            [innerAuthAttrId],
            traceById,
            ctx,
            actorBuild,
            { fallbackLabel: !isStellar && actorBuild?.character.id === 'nefer' ? '伪秘之帷' : undefined },
          )
        : undefined;
      const skillChildren = isMultiTerm
        ? (innerAuth
            ? [{ id: `${prefixId}:scaling-sum`, label: '技能缩放', kind: 'sum' as const, value: scalingSumVal, format: 'number' as const, children: scalingNodes }, innerAuth]
            : scalingNodes)
        : [...scalingNodes, ...(innerAuth ? [innerAuth] : [])];
      const skillPartKind = isMultiTerm && !innerAuth ? 'sum' : 'product';
      const scaledSkillVal = traceNumeric(scaledNode);
      const baseBonusEffects = collectDirectEffects(baseDamageBonusNode?.id, traceById, { stopAtAttributes: false });
      const baseBonusItems = effectNodesToFormulaNodes(baseBonusEffects, traceById, {
        format: 'number', panel: ctx.real.panel, build: actorBuild, buffs: ctx.buffs, buildsByActorId: ctx.buildsByActorId, idPrefix: `${prefixId}:bdb`,
      });
      trunkChildren.push({
        id: `${prefixId}:basis-plus-bonus`,
        label: '基础缩放与加值',
        kind: 'sum',
        value: scaledSkillVal != null && baseDamageBonusVal != null ? scaledSkillVal + baseDamageBonusVal : null,
        format: 'number',
        children: [
          {
            id: `${prefixId}:skill-part`,
            label: '技能缩放',
            kind: skillPartKind,
            value: scaledSkillVal,
            format: 'number',
            operator: '+',
            children: skillChildren,
          },
          {
            id: `${prefixId}:bdb`,
            label: '附加基础伤害',
            kind: baseBonusItems.length ? 'sum' : 'leaf',
            value: baseDamageBonusVal,
            format: 'number',
            operator: '+',
            ...(baseBonusItems.length ? { children: baseBonusItems } : {}),
          },
        ],
      });
    } else if (isMultiTerm) {
      trunkChildren.push({
        id: `${prefixId}:scaling-sum`,
        label: '技能缩放',
        kind: 'sum',
        value: scalingSumVal,
        format: 'number',
        children: scalingNodes,
      });
    } else {
      trunkChildren.push(...scalingNodes);
    }

    const coeffVal = traceNumeric(coeffNode);
    if (family === 'stellar-conduct') {
      const coeffDeps = dependencies(coeffNode?.id, true);
      const attachNode = coeffDeps.find(n => n.nodeId === 'stellarAttachments' || n.nodeId === 'count');
      const attachVal = traceNumeric(attachNode);
      const radianceNode = trace.find(n => n.nodeId === 'radiance' && n.state === 'known' && n.value?.kind === 'enum');
      const notConduct = radianceNode?.value?.kind === 'enum' && radianceNode.value.value !== 'stellar-conduct';
      let badge: string | undefined;
      let coeffChildren: FormulaNode[] | undefined;
      if (!notConduct && attachVal != null && attachVal > 0) {
        if (attachVal <= 12) {
          badge = `附着 ${damageNumber(attachVal)} 层`;
          coeffChildren = [
            { id: `${prefixId}:coeff:step`, label: '每层系数', kind: 'leaf', value: 0.05, format: 'number' },
            { id: `${prefixId}:attach`, label: '极星辉域附着层数', kind: 'leaf', value: attachVal, format: 'integer', operator: '×' },
            { id: `${prefixId}:coeff:base`, label: '基础系数', kind: 'leaf', value: 1.4, format: 'number', operator: '+' },
          ];
        } else {
          badge = `附着 ${damageNumber(attachVal)} 层，上限 12 层`;
          coeffChildren = [{ id: `${prefixId}:attach`, label: '极星辉域附着层数', kind: 'leaf', value: attachVal, format: 'integer' }];
        }
      }
      trunkChildren.push({
        id: `${prefixId}:coeff`,
        label: '星烁基础系数',
        kind: 'piecewise',
        tone: 'mastery',
        value: coeffVal,
        format: 'multiplier',
        operator: '×',
        badge,
        ...(coeffChildren ? { children: coeffChildren } : {}),
      });
    } else {
      trunkChildren.push({
        id: `${prefixId}:coeff`,
        label: `${title}基础系数`,
        kind: 'leaf',
        tone: 'mastery',
        value: coeffVal,
        format: 'multiplier',
        operator: '×',
      });
    }
  } else {
    const levelVal = traceNumeric(levelMultNode);
    const levelAttr = levelMultNode ? dependencies(levelMultNode.id, true).find(n => n.kind === 'attribute' && n.nodeId === 'attribute.level') : undefined;
    const charLevel = traceNumeric(levelAttr);
    trunkChildren.push({
      id: `${prefixId}:level-mult`,
      label: '反应基础值',
      source: charLevel != null ? `${damageNumber(charLevel)} 级` : '角色等级',
      kind: 'leaf',
      value: levelVal,
      format: 'number',
    });

    const coeffVal = traceNumeric(coeffNode);
    let coeffBadge: string | undefined;
    if (family === 'stellar-swirl' && coeffVal != null) {
      coeffBadge = Math.abs(coeffVal - 0.75) < 1e-6 ? '反应星扩散·风'
        : Math.abs(coeffVal - 2) < 1e-6 ? '反应星扩散·冰（风旋 1–2 级）'
          : Math.abs(coeffVal - 3) < 1e-6 ? '反应星扩散·冰（风旋 3–6 级）' : undefined;
    }
    trunkChildren.push({
      id: `${prefixId}:coeff`,
      label: `${title}基础系数`,
      kind: 'leaf',
      value: coeffVal,
      format: 'multiplier',
      operator: '×',
      ...(coeffBadge ? { badge: coeffBadge } : {}),
    });
  }

  // Reaction base bonus factor: 1 + reactionBaseBonus
  const baseBonusEffects = collectDirectEffects(reactionBaseBonusNode?.id, traceById, { stopAtAttributes: false });
  const baseBonusItems = effectNodesToFormulaNodes(baseBonusEffects, traceById, {
    format: 'percent', panel: ctx.real.panel, build: actorBuild, buffs: ctx.buffs, buildsByActorId: ctx.buildsByActorId, idPrefix: `${prefixId}:base-bonus`,
  });
  const baseFactorVal = traceNumeric(baseFactorNode);
  trunkChildren.push({
    id: `${prefixId}:base-factor`,
    label: `${title}基础增伤`,
    kind: baseBonusItems.length ? 'sum' : 'leaf',
    tone: 'percent',
    value: baseFactorVal,
    format: 'multiplier',
    operator: '×',
    ...(baseBonusItems.length
      ? {
          children: [
            { id: `${prefixId}:base-factor:one`, label: '基础', kind: 'leaf', value: 1, format: 'number', operator: '+' },
            ...baseBonusItems,
          ],
        }
      : {}),
  });

  // Reaction EM + bonus factor: 1 + 6*EM/(EM+2000) + reactionBonus
  const emVal = traceNumeric(emNode);
  const emBonusVal = traceNumeric(emBonusNode);
  const emAttr = emNode ? dependencies(emNode.id, true).find(n => n.kind === 'attribute' && n.nodeId === 'attribute.elementalMastery') : undefined;
  const reactionFactorVal = traceNumeric(reactionFactorNode);
  const reactionBonusEffects = collectDirectEffects(reactionBonusNode?.id, traceById, { stopAtAttributes: false });
  const reactionBonusItems = effectNodesToFormulaNodes(reactionBonusEffects, traceById, {
    format: 'percent', panel: ctx.real.panel, build: actorBuild, buffs: ctx.buffs, buildsByActorId: ctx.buildsByActorId, idPrefix: `${prefixId}:rx-bonus`,
  });
  trunkChildren.push({
    id: `${prefixId}:reaction-bonus`,
    label: `${title}增伤`,
    kind: 'sum',
    tone: 'bonus',
    value: reactionFactorVal,
    format: 'multiplier',
    operator: '×',
    children: [
      { id: `${prefixId}:rx-bonus:one`, label: '基础', kind: 'leaf', value: 1, format: 'number', operator: '+' },
      buildMasteryFractionNode(`${prefixId}:em`, 6, 2000, emVal, emBonusVal, emAttr, ctx, trace, actorBuild),
      ...reactionBonusItems,
    ],
  });

  if (origin === 'direct' && !hasBaseDamageBonus) {
    const authNode = buildAuthorityNode(
      `${prefixId}:authority`,
      `${title}大权区`,
      [specialAuthAttrId ?? productRate?.id, generalBaseMultNode?.id],
      traceById,
      ctx,
      actorBuild,
      {
        alwaysShow: true,
        fallbackLabel: !isStellar && actorBuild?.character.id === 'nefer' ? '伪秘之帷' : undefined,
      },
    );
    if (authNode) trunkChildren.push(authNode);
  }

  const trunkNode: FormulaNode = {
    id: `${prefixId}:trunk`,
    label: `${origin === 'direct' ? '' : '单人'}${title}主干伤害`,
    kind: 'product',
    tone: 'base',
    value: traceNumeric(afterReactionNode),
    format: 'number',
    operator: '+',
    children: trunkChildren,
  };

  const flatVal = traceNumeric(flatNode);
  const coreChildren: FormulaNode[] = [trunkNode];
  if (flatVal != null && flatVal !== 0) {
    const flatEffects = collectDirectEffects(flatNode?.id, traceById, { stopAtAttributes: false });
    const flatItems = effectNodesToFormulaNodes(flatEffects, traceById, {
      format: 'number', panel: ctx.real.panel, build: actorBuild, buffs: ctx.buffs, buildsByActorId: ctx.buildsByActorId, idPrefix: `${prefixId}:flat`,
    });
    coreChildren.push({
      id: `${prefixId}:flat`,
      label: `${origin === 'direct' ? '直伤' : '反应'}${title}羽毛区`,
      kind: flatItems.length ? 'sum' : 'leaf',
      tone: 'flat',
      value: flatVal,
      format: 'number',
      operator: '+',
      ...(flatItems.length ? { children: flatItems } : {}),
    });
  }

  factors.push({
    id: `${prefixId}:core`,
    label: `${origin === 'direct' ? '' : '单人'}${title}核心伤害区`,
    kind: coreChildren.length > 1 ? 'sum' : 'product',
    tone: 'base',
    value: traceNumeric(withFlatNode),
    format: 'number',
    children: coreChildren.length > 1 ? coreChildren : trunkChildren,
  });

  // Crit
  const expCritId = options.expectedCritTraceId
    ?? (options.outputId
      ? ctx.expected?.structured?.outputs.find(o => o.outputId === options.outputId)?.stages.find(s => s.id === 'crit')?.value.traceId
      : undefined)
    ?? stages.get('crit')?.traceId;
  factors.push(buildCritNode(critNode?.id ?? stages.get('crit')?.traceId, expCritId, options.expectedTrace ?? ctx.expected?.structured?.trace ?? trace, trace, family, ctx, actorBuild, options.overrideRateTraceId));

  // Resistance
  factors.push(buildResistanceNode(resNode?.id ?? stages.get('resistance')?.traceId, traceNumeric(resNode) ?? numeric(stages.get('resistance')), traceById, dependencies, ctx, actorBuild));

  // Elevation: 1 + stellar/lunar elevation
  const elevStage = stages.get('elevation');
  const elevVal = traceNumeric(elevNode) ?? numeric(elevStage);
  if (elevVal != null) {
    const elevDeps = dependencies(elevNode?.id ?? elevStage?.traceId, true);
    const elevInput = elevDeps.find(n => n.nodeId === 'input');
    const elevEffects = collectDirectEffects(elevInput?.id ?? elevNode?.id, traceById, { stopAtAttributes: false });
    const elevItems = effectNodesToFormulaNodes(elevEffects, traceById, {
      format: 'percent', panel: ctx.real.panel, build: actorBuild, buffs: ctx.buffs, buildsByActorId: ctx.buildsByActorId, idPrefix: `${prefixId}:elev`,
    });
    factors.push({
      id: `${prefixId}:elevation`,
      label: `${title}擢升区`,
      kind: elevItems.length ? 'sum' : 'leaf',
      tone: 'elevation',
      value: elevVal,
      format: 'multiplier',
      operator: '×',
      ...(elevItems.length
        ? {
            children: [
              { id: `${prefixId}:elev:one`, label: '基础', kind: 'leaf', value: 1, format: 'number', operator: '+' },
              ...elevItems,
            ],
          }
        : {}),
    });
  }

  return factors;
}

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
