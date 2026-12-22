import {
  definitionKey,
  type Build,
  type CalculationTraceNode,
  type DamageResult,
  type EvaluatedValue,
} from '@leyline/schema';
import {
  damageNumber,
  formatPercent,
  type FormulaNode,
  type FormulaState,
} from '../../shared/formula-tree';
import { damageFamilyLabel } from '../../shared/workbench-labels';
import { collectDirectEffects, effectNodesToFormulaNodes, traceNumeric } from '../panel';
import {
  buildAuthorityNode,
  buildCritNode,
  buildMasteryFractionNode,
  buildResistanceNode,
  buildScalingChildren,
  numeric,
  traceReader,
  type TraceDependencies,
  type TreeContext,
} from './common-nodes';

function buildDirectReactionBaseChildren(
  family: string,
  title: string,
  prefixId: string,
  isStellar: boolean,
  rootNodes: Map<string, CalculationTraceNode>,
  trace: readonly CalculationTraceNode[],
  traceById: ReadonlyMap<string, CalculationTraceNode>,
  dependencies: TraceDependencies,
  ctx: TreeContext,
  actorBuild: Build | undefined,
  productBasis: CalculationTraceNode | undefined,
  productRate: CalculationTraceNode | undefined,
  hasBaseDamageBonus: boolean,
  baseDamageBonusVal: number | null,
): FormulaNode[] {
  const scaledNode = rootNodes.get('scaledBase');
  const coeffNode = rootNodes.get('reactionCoefficient');
  const baseDamageBonusNode = rootNodes.get('baseDamageBonus');
  const scalingNodes = buildScalingChildren(
    productBasis?.dependencies[0] ?? scaledNode?.id,
    ctx.real.scaling,
    trace,
    traceById,
    dependencies,
    ctx,
    actorBuild,
  );
  const isMultiTerm = scalingNodes.length > 0 && scalingNodes.every(c => c.id.startsWith('scaling:term:'));
  const scalingSumVal = isMultiTerm ? scalingNodes.reduce((sum, node) => sum + (node.value ?? 0), 0) : null;
  const trunkChildren: FormulaNode[] = [];

  if (hasBaseDamageBonus) {
    const innerAuth = !isStellar && productRate?.id
      ? buildAuthorityNode(
        `${prefixId}:inner-auth`,
        `${title}大权区`,
        [productRate.id],
        traceById,
        ctx,
        actorBuild,
        { fallbackLabel: actorBuild?.character.id === 'nefer' ? '伪秘之帷' : undefined },
      )
      : undefined;
    const skillChildren: FormulaNode[] = isMultiTerm
      ? (innerAuth
        ? [
          {
            id: `${prefixId}:scaling-sum`,
            label: '技能基础伤',
            kind: 'sum',
            value: scalingSumVal,
            format: 'number',
            children: scalingNodes,
          },
          innerAuth,
        ]
        : scalingNodes)
      : [...scalingNodes, ...(innerAuth ? [innerAuth] : [])];
    const scaledSkillVal = traceNumeric(scaledNode);
    const baseBonusEffects = collectDirectEffects(baseDamageBonusNode?.id, traceById, { stopAtAttributes: false });
    const baseBonusItems = effectNodesToFormulaNodes(baseBonusEffects, traceById, {
      format: 'number',
      panel: ctx.real.panel,
      build: actorBuild,
      buffs: ctx.buffs,
      buildsByActorId: ctx.buildsByActorId,
      idPrefix: `${prefixId}:bdb`,
    });
    trunkChildren.push({
      id: `${prefixId}:basis-plus-bonus`,
      label: '基础倍率与加值',
      kind: 'sum',
      value: scaledSkillVal != null && baseDamageBonusVal != null ? scaledSkillVal + baseDamageBonusVal : null,
      format: 'number',
      children: [
        {
          id: `${prefixId}:skill-part`,
          label: '技能基础伤',
          kind: isMultiTerm && !innerAuth ? 'sum' : 'product',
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
      label: '技能基础伤',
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
    const attachNode = dependencies(coeffNode?.id, false)
      .find(n => n.nodeId === 'stellarAttachments' || n.nodeId === 'count');
    const attachVal = traceNumeric(attachNode);
    const radianceNode = trace.find(n => n.nodeId === 'radiance' && n.state === 'known' && n.value?.kind === 'enum');
    const notConduct = radianceNode?.value?.kind === 'enum' && radianceNode.value.value !== 'stellar-conduct';
    let coeffChildren: FormulaNode[] | undefined;
    if (!notConduct && attachVal != null && attachVal > 0) {
      coeffChildren = attachVal <= 12
        ? [
          { id: `${prefixId}:coeff:step`, label: '每层系数', kind: 'leaf', value: 0.05, format: 'number' },
          { id: `${prefixId}:attach`, label: '极星辉域层数', kind: 'leaf', value: attachVal, format: 'integer', operator: '×' },
          { id: `${prefixId}:coeff:base`, label: '基础系数', kind: 'leaf', value: 1.4, format: 'number', operator: '+' },
        ]
        : [
          { id: `${prefixId}:attach`, label: '极星辉域层数', kind: 'leaf', value: attachVal, format: 'integer' },
        ];
    }
    trunkChildren.push({
      id: `${prefixId}:coeff`,
      label: '星烁基础系数',
      kind: 'piecewise',
      tone: 'mastery',
      value: coeffVal,
      format: 'multiplier',
      operator: '×',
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
  return trunkChildren;
}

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
  const scaledNode = rootNodes.get('scaledBase');
  const baseDamageBonusNode = rootNodes.get('baseDamageBonus');
  const scaledDeps = scaledNode ? dependencies(scaledNode.dependencies[0], true) : [];
  const topProduct = scaledDeps.find(n => n.definition.id === 'product.damage');
  const topDefKey = topProduct ? definitionKey(topProduct.definition) : undefined;
  const productBasis = topDefKey
    ? scaledDeps.find(n => n.nodeId === 'basis' && definitionKey(n.definition) === topDefKey)
    : undefined;
  const productRate = topDefKey
    ? scaledDeps.find(n => n.nodeId === 'rate' && definitionKey(n.definition) === topDefKey)
    : undefined;
  const baseDamageBonusVal = traceNumeric(baseDamageBonusNode);
  const hasBaseDamageBonus = baseDamageBonusVal != null && Math.abs(baseDamageBonusVal) > 1e-9;

  let trunkChildren: FormulaNode[];
  if (origin === 'direct') {
    trunkChildren = buildDirectReactionBaseChildren(
      family,
      title,
      prefixId,
      isStellar,
      rootNodes,
      trace,
      traceById,
      dependencies,
      ctx,
      actorBuild,
      productBasis,
      productRate,
      hasBaseDamageBonus,
      baseDamageBonusVal,
    );
  } else {
    const levelMultNode = rootNodes.get('levelMultiplier');
    const charLevelNode = levelMultNode
      ? dependencies(levelMultNode.id, true).find(n => n.kind === 'attribute' && n.nodeId === 'attribute.level')
      : undefined;
    const charLevel = traceNumeric(charLevelNode);
    trunkChildren = [
      {
        id: `${prefixId}:level-mult`,
        label: '反应基础值',
        source: charLevel != null ? `${damageNumber(charLevel)} 级` : '角色等级',
        kind: 'leaf',
        value: traceNumeric(levelMultNode),
        format: 'number',
      },
      {
        id: `${prefixId}:coeff`,
        label: `${title}基础系数`,
        kind: 'leaf',
        value: traceNumeric(rootNodes.get('reactionCoefficient')),
        format: 'multiplier',
        operator: '×',
      },
    ];
  }

  const baseBonusEffects = collectDirectEffects(rootNodes.get('reactionBaseBonus')?.id, traceById, {
    stopAtAttributes: false,
  });
  const baseBonusItems = effectNodesToFormulaNodes(baseBonusEffects, traceById, {
    format: 'percent',
    panel: ctx.real.panel,
    build: actorBuild,
    buffs: ctx.buffs,
    buildsByActorId: ctx.buildsByActorId,
    idPrefix: `${prefixId}:base-bonus`,
  });
  trunkChildren.push({
    id: `${prefixId}:base-factor`,
    label: `${title}基础增伤`,
    kind: baseBonusItems.length ? 'sum' : 'leaf',
    tone: 'percent',
    value: traceNumeric(rootNodes.get('baseFactor')),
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

  const emNode = rootNodes.get('em');
  const emAttr = emNode
    ? dependencies(emNode.id, true).find(n => n.kind === 'attribute' && n.nodeId === 'attribute.elementalMastery')
    : undefined;
  const reactionBonusEffects = collectDirectEffects(rootNodes.get('reactionBonus')?.id, traceById, {
    stopAtAttributes: false,
  });
  const reactionBonusItems = effectNodesToFormulaNodes(reactionBonusEffects, traceById, {
    format: 'percent',
    panel: ctx.real.panel,
    build: actorBuild,
    buffs: ctx.buffs,
    buildsByActorId: ctx.buildsByActorId,
    idPrefix: `${prefixId}:rx-bonus`,
  });
  trunkChildren.push({
    id: `${prefixId}:reaction-bonus`,
    label: `${title}增伤`,
    kind: 'sum',
    tone: 'bonus',
    value: traceNumeric(rootNodes.get('reactionFactor')),
    format: 'multiplier',
    operator: '×',
    children: [
      { id: `${prefixId}:rx-bonus:one`, label: '基础', kind: 'leaf', value: 1, format: 'number', operator: '+' },
      buildMasteryFractionNode(
        `${prefixId}:em`,
        6,
        2000,
        traceNumeric(emNode),
        traceNumeric(rootNodes.get('emBonus')),
        emAttr,
        ctx,
        trace,
        actorBuild,
      ),
      ...reactionBonusItems,
    ],
  });

  if (origin === 'direct' && !hasBaseDamageBonus) {
    const authAttrs = [
      (isStellar ? productRate?.dependencies[0] : undefined) ?? productRate?.id,
      rootNodes.get('baseMultiplier')?.id,
    ];
    const authNode = buildAuthorityNode(`${prefixId}:authority`, `${title}大权区`, authAttrs, traceById, ctx, actorBuild, {
      alwaysShow: true,
      fallbackLabel: !isStellar && actorBuild?.character.id === 'nefer' ? '伪秘之帷' : undefined,
    });
    if (authNode) trunkChildren.push(authNode);
  }

  const coreChildren: FormulaNode[] = [
    {
      id: `${prefixId}:trunk`,
      label: `${origin === 'direct' ? '' : '单人'}${title}主干伤害`,
      kind: 'product',
      tone: 'base',
      value: traceNumeric(rootNodes.get('afterReactionBonus')),
      format: 'number',
      operator: '+',
      children: trunkChildren,
    },
  ];
  const flatNode = rootNodes.get('flatBaseBonus');
  const flatVal = traceNumeric(flatNode);
  if (flatVal != null && flatVal !== 0) {
    const flatEffects = collectDirectEffects(flatNode?.id, traceById, { stopAtAttributes: false });
    const flatItems = effectNodesToFormulaNodes(flatEffects, traceById, {
      format: 'number',
      panel: ctx.real.panel,
      build: actorBuild,
      buffs: ctx.buffs,
      buildsByActorId: ctx.buildsByActorId,
      idPrefix: `${prefixId}:flat`,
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

  const expectedCritFromOutput = options.outputId
    ? ctx.expected?.structured?.outputs
      .find(o => o.outputId === options.outputId)
      ?.stages.find(s => s.id === 'crit')?.value.traceId
    : undefined;
  const expCritId = options.expectedCritTraceId ?? expectedCritFromOutput ?? stages.get('crit')?.traceId;
  const factors: FormulaNode[] = [
    {
      id: `${prefixId}:core`,
      label: `${origin === 'direct' ? '' : '单人'}${title}核心伤害区`,
      kind: coreChildren.length > 1 ? 'sum' : 'product',
      tone: 'base',
      value: traceNumeric(rootNodes.get('withFlat')),
      format: 'number',
      children: coreChildren.length > 1 ? coreChildren : trunkChildren,
    },
    buildCritNode(
      rootNodes.get('critFactor')?.id ?? stages.get('crit')?.traceId,
      expCritId,
      options.expectedTrace ?? ctx.expected?.structured?.trace ?? trace,
      trace,
      family,
      ctx,
      actorBuild,
      options.overrideRateTraceId,
    ),
    buildResistanceNode(
      rootNodes.get('resistanceFactor')?.id ?? stages.get('resistance')?.traceId,
      traceNumeric(rootNodes.get('resistanceFactor')) ?? numeric(stages.get('resistance')),
      traceById,
      dependencies,
      ctx,
      actorBuild,
    ),
  ];

  const elevNode = rootNodes.get('elevationFactor');
  const elevStage = stages.get('elevation');
  const elevVal = traceNumeric(elevNode) ?? numeric(elevStage);
  if (elevVal != null) {
    const elevInput = dependencies(elevNode?.id ?? elevStage?.traceId, true).find(n => n.nodeId === 'input');
    const elevEffects = collectDirectEffects(elevInput?.id ?? elevNode?.id, traceById, { stopAtAttributes: false });
    const elevItems = effectNodesToFormulaNodes(elevEffects, traceById, {
      format: 'percent',
      panel: ctx.real.panel,
      build: actorBuild,
      buffs: ctx.buffs,
      buildsByActorId: ctx.buildsByActorId,
      idPrefix: `${prefixId}:elev`,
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

function collectIndividualNodes(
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
  const findAgg = (rootId: string | undefined, list: readonly CalculationTraceNode[]) => {
    const byId = new Map(list.map(n => [n.id, n]));
    const outer = rootId ? byId.get(rootId) : undefined;
    return {
      byId,
      outer,
      inner: outer?.dependencies[0] ? byId.get(outer.dependencies[0]) : undefined,
    };
  };
  const realAgg = findAgg(output.value.traceId, trace);
  const expectedOutput = ctx.expected?.structured?.outputs.find(e => e.outputId === output.outputId);
  const expectedTrace = ctx.expected?.structured?.trace ?? [];
  const expectedAgg = expectedOutput ? findAgg(expectedOutput.value.traceId, expectedTrace) : undefined;
  const contributorCount = output.contributorIds.length;
  const actorName = (id: string) =>
    ctx.actors?.find(a => a.id === id)?.build?.character.identity.name
    ?? ctx.buildsByActorId.get(id)?.character.identity.name
    ?? id;

  if (contributorCount === 1 && aggData.states[0]?.ranking.length === 1) {
    const entry = aggData.states[0].ranking[0];
    const itemTraceId = realAgg.inner?.dependencies[0];
    const itemNodes = itemTraceId
      ? collectIndividualNodes(itemTraceId, traceById)
      : new Map<string, CalculationTraceNode>();
    const actorBuild = ctx.buildsByActorId.get(entry.contributorId) ?? ctx.defaultBuild;
    let expCritId: string | undefined;
    let expBranchTrace: readonly CalculationTraceNode[] = trace;
    if (expectedOutput?.aggregation?.states.length) {
      const idx = Math.max(0, expectedOutput.aggregation.states.findIndex(s => s.id.endsWith('=true')));
      const expItemTraceId = expectedAgg?.inner?.dependencies[idx];
      if (expItemTraceId) {
        expCritId = collectIndividualNodes(expItemTraceId, expectedAgg!.byId).get('critFactor')?.id;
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
      overrideRateTraceId: expectedAgg?.outer?.dependencies[1],
    });
    return {
      id: 'root:reaction-aggregate',
      label: damageFamilyLabel(output.family),
      kind: 'product',
      value: numeric(expectedOutput?.value ?? output.value),
      format: 'number',
      children: [
        { id: 'agg:weight', label: '排名权重', kind: 'leaf', tone: 'reaction', value: entry.weight, format: 'multiplier' },
        ...l1,
      ],
    };
  }

  const useExpectedAgg = Boolean(!ctx.guaranteedCrit && expectedOutput?.aggregation?.states.length);
  const rawStates = useExpectedAgg ? expectedOutput!.aggregation!.states : aggData.states;
  const sTrace = useExpectedAgg ? expectedTrace : trace;
  const sById = useExpectedAgg ? expectedAgg!.byId : traceById;
  const sDeps = useExpectedAgg ? traceReader(expectedTrace) : dependencies;
  const sInner = useExpectedAgg ? expectedAgg!.inner : realAgg.inner;
  const states: FormulaState[] = rawStates.map((state, sIdx) => ({
    id: state.id,
    label: state.id === 'fixed' ? '固定状态' : `分支 ${sIdx + 1}（${formatPercent(state.probability)}）`,
    probability: state.probability,
    value: state.value,
    ranking: state.ranking.map((entry, rIdx) => {
      const cIndex = output.contributorIds.indexOf(entry.contributorId);
      const itemTraceId = sInner && cIndex >= 0 ? sInner.dependencies[sIdx * contributorCount + cIndex] : undefined;
      return {
        id: `agg:s${sIdx}:rank${rIdx}:${entry.contributorId}`,
        label: actorName(entry.contributorId),
        kind: 'product',
        tone: 'reaction',
        value: entry.value,
        weight: entry.weight,
        format: 'number',
        operator: '+',
        children: buildReactionHitL1Factors({
          family: output.family,
          origin: 'individual',
          prefixId: `agg:s${sIdx}:c${entry.contributorId}`,
          rootNodes: itemTraceId ? collectIndividualNodes(itemTraceId, sById) : new Map(),
          stages: new Map(),
          trace: sTrace,
          traceById: sById,
          dependencies: sDeps,
          ctx,
          actorBuild: ctx.buildsByActorId.get(entry.contributorId) ?? ctx.defaultBuild,
          expectedTrace: expectedTrace.length ? expectedTrace : sTrace,
        }),
      };
    }),
  }));
  return {
    id: 'root:reaction-aggregate',
    label: damageFamilyLabel(output.family),
    kind: 'weighted-sum',
    tone: 'reaction',
    value: numeric(useExpectedAgg ? expectedOutput!.value : output.value),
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
  const emNode = rootNodes.get('em');
  const flatNode = rootNodes.get('flatBaseBonus');
  const charLevelNode = levelNode
    ? dependencies(levelNode.id, true).find(n => n.kind === 'attribute' && n.nodeId === 'attribute.level')
    : undefined;
  const charLevel = traceNumeric(charLevelNode);
  const emAttr = emNode
    ? dependencies(emNode.id, true).find(n => n.kind === 'attribute' && n.nodeId === 'attribute.elementalMastery')
    : undefined;
  const bonusEffects = collectDirectEffects(rootNodes.get('reactionBonus')?.id, traceById, { stopAtAttributes: false });
  const bonusItems = effectNodesToFormulaNodes(bonusEffects, traceById, {
    format: 'percent',
    panel: ctx.real.panel,
    build: actorBuild,
    buffs: ctx.buffs,
    buildsByActorId: ctx.buildsByActorId,
    idPrefix: 'trans:bonus',
  });
  const trunkChildren: FormulaNode[] = [
    {
      id: 'trans:level',
      label: '反应基础值',
      source: charLevel != null ? `${damageNumber(charLevel)} 级` : '角色等级',
      kind: 'leaf',
      value: traceNumeric(levelNode),
      format: 'number',
    },
    {
      id: 'trans:coeff',
      label: '剧变基础系数',
      kind: 'leaf',
      value: traceNumeric(rootNodes.get('reactionCoefficient')),
      format: 'multiplier',
      operator: '×',
    },
    {
      id: 'trans:factor',
      label: '剧变增伤倍率',
      kind: 'sum',
      tone: 'reaction',
      value: traceNumeric(rootNodes.get('factor')),
      format: 'multiplier',
      operator: '×',
      children: [
        { id: 'trans:factor:one', label: '基础', kind: 'leaf', value: 1, format: 'percent', operator: '+' },
        buildMasteryFractionNode(
          'trans:em',
          16,
          2000,
          traceNumeric(emNode),
          traceNumeric(rootNodes.get('emBonus')),
          emAttr,
          ctx,
          trace,
          actorBuild,
        ),
        ...bonusItems,
      ],
    },
  ];
  const coreChildren: FormulaNode[] = [
    {
      id: 'trans:trunk',
      label: '剧变主干伤害',
      kind: 'product',
      tone: 'base',
      value: traceNumeric(rootNodes.get('reactionBase')),
      format: 'number',
      operator: '+',
      children: trunkChildren,
    },
  ];
  const flatVal = traceNumeric(flatNode);
  if (flatVal != null && flatVal !== 0) {
    const flatEffects = collectDirectEffects(flatNode?.id, traceById, { stopAtAttributes: false });
    const flatItems = effectNodesToFormulaNodes(flatEffects, traceById, {
      format: 'number',
      panel: ctx.real.panel,
      build: actorBuild,
      buffs: ctx.buffs,
      buildsByActorId: ctx.buildsByActorId,
      idPrefix: 'trans:flat',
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
      value: traceNumeric(rootNodes.get('withFlat')),
      format: 'number',
      children: coreChildren.length > 1 ? coreChildren : trunkChildren,
    },
  ];
  const critStage = stages.get('crit');
  const critNode = rootNodes.get('critFactor');
  if (critStage || critNode) {
    const expCritStage = ctx.expected?.structured?.outputs
      .find(o => o.outputId === output.outputId)
      ?.stages.find(s => s.id === 'crit')?.value;
    factors.push(
      buildCritNode(
        critNode?.id ?? critStage?.traceId,
        expCritStage?.traceId,
        ctx.expected?.structured?.trace ?? trace,
        trace,
        'transformative',
        ctx,
        actorBuild,
      ),
    );
  }
  const resStage = stages.get('resistance');
  const resNode = rootNodes.get('resistanceFactor');
  if (resStage || resNode) {
    factors.push(
      buildResistanceNode(
        resNode?.id ?? resStage?.traceId,
        traceNumeric(resNode) ?? numeric(resStage),
        traceById,
        dependencies,
        ctx,
        actorBuild,
      ),
    );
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
