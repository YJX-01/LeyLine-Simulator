import { collectFormulaNodes } from '@leyline/engine';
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
  type FormulaTone,
} from '../../../shared/lib/formula-tree';
import { damageFamilyLabel } from '../../../shared/lib/workbench-labels';
import { traceNumeric } from '../panel';
import {
  buildAuthorityNode,
  buildCritNode,
  buildMasteryFractionNode,
  buildMultiplierSumNode,
  buildResistanceNode,
  buildScalingChildren,
  effectChildren,
  leafNode,
  numeric,
  traceReader,
  type TraceDependencies,
  type TreeContext,
} from './common-nodes';

function buildFlatFeatherNode(
  id: string,
  label: string,
  flatNode: CalculationTraceNode | undefined,
  traceById: ReadonlyMap<string, CalculationTraceNode>,
  ctx: TreeContext,
  actorBuild?: Build,
): FormulaNode | undefined {
  const flatVal = traceNumeric(flatNode);
  if (flatVal == null || flatVal === 0) return undefined;
  const flatItems = effectChildren(flatNode?.id, traceById, id, 'number', ctx, actorBuild);
  return {
    id,
    label,
    kind: flatItems.length ? 'sum' : 'leaf',
    tone: 'flat',
    value: flatVal,
    format: 'number',
    operator: '+',
    ...(flatItems.length ? { children: flatItems } : {}),
  };
}

function buildLevelNode(
  prefixId: string,
  rootNodes: Map<string, CalculationTraceNode>,
  dependencies: TraceDependencies,
): FormulaNode {
  const levelNode = rootNodes.get('levelMultiplier');
  const charLevelNode = levelNode
    ? dependencies(levelNode.id, true).find(n => n.kind === 'attribute' && n.nodeId === 'attribute.level')
    : undefined;
  const charLevel = traceNumeric(charLevelNode);
  return leafNode(
    `${prefixId}:level`,
    '反应基础值',
    traceNumeric(levelNode),
    'number',
    undefined,
    undefined,
    charLevel != null ? `${damageNumber(charLevel)} 级` : '角色等级',
  );
}

function buildReactionCoeffNode(
  prefixId: string,
  coeffLabel: string,
  rootNodes: Map<string, CalculationTraceNode>,
  traceById: ReadonlyMap<string, CalculationTraceNode>,
  ctx: TreeContext,
  actorBuild?: Build,
  tone?: FormulaTone,
): FormulaNode {
  const baseCoeffVal = traceNumeric(rootNodes.get('reactionCoefficient'));
  const coeffBonusNode = rootNodes.get('reactionCoefficientBonus');
  const coeffBonusVal = traceNumeric(coeffBonusNode);
  const effectiveCoeffVal = traceNumeric(rootNodes.get('effectiveCoefficient'));
  if (coeffBonusVal != null && Math.abs(coeffBonusVal) > 1e-9 && effectiveCoeffVal != null) {
    return {
      id: `${prefixId}:coeff`,
      label: coeffLabel,
      kind: 'product',
      value: effectiveCoeffVal,
      format: 'multiplier',
      operator: '×',
      ...(tone ? { tone } : {}),
      children: [
        leafNode(`${prefixId}:coeff:base`, '基础系数', baseCoeffVal, 'multiplier'),
        buildMultiplierSumNode(
          `${prefixId}:coeff:factor`,
          '系数加成',
          traceNumeric(rootNodes.get('coefficientFactor')) ?? 1 + coeffBonusVal,
          effectChildren(coeffBonusNode?.id, traceById, `${prefixId}:coeff:bonus`, 'percent', ctx, actorBuild),
          'percent',
        ),
      ],
    };
  }
  return leafNode(`${prefixId}:coeff`, coeffLabel, baseCoeffVal, 'multiplier', '×', tone);
}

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
    const baseBonusItems = effectChildren(
      rootNodes.get('baseDamageBonus')?.id,
      traceById,
      `${prefixId}:bdb`,
      'number',
      ctx,
      actorBuild,
    );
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

  if (family === 'stellar-conduct') {
    const coeffNode = rootNodes.get('reactionCoefficient');
    const coeffVal = traceNumeric(coeffNode);
    const attachNode = dependencies(coeffNode?.id, false)
      .find(n => n.nodeId === 'stellarAttachments' || n.nodeId === 'count');
    const attachVal = traceNumeric(attachNode);
    const radianceNode = trace.find(n => n.nodeId === 'radiance' && n.state === 'known' && n.value?.kind === 'enum');
    const notConduct = radianceNode?.value?.kind === 'enum' && radianceNode.value.value !== 'stellar-conduct';
    let coeffChildren: FormulaNode[] | undefined;
    if (!notConduct && attachVal != null && attachVal > 0) {
      coeffChildren = attachVal <= 12
        ? [
          leafNode(`${prefixId}:coeff:step`, '每层系数', 0.05, 'number'),
          leafNode(`${prefixId}:attach`, '极星辉域层数', attachVal, 'integer', '×'),
          leafNode(`${prefixId}:coeff:base`, '基础系数', 1.4, 'number', '+'),
        ]
        : [leafNode(`${prefixId}:attach`, '极星辉域层数', attachVal, 'integer')];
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
    trunkChildren.push(
      buildReactionCoeffNode(prefixId, `${title}基础系数`, rootNodes, traceById, ctx, actorBuild, 'mastery'),
    );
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
  const scaledDeps = scaledNode ? dependencies(scaledNode.dependencies[0], true) : [];
  const topProduct = scaledDeps.find(n => n.definition.id === 'product.damage');
  const topDefKey = topProduct ? definitionKey(topProduct.definition) : undefined;
  const productBasis = topDefKey
    ? scaledDeps.find(n => n.nodeId === 'basis' && definitionKey(n.definition) === topDefKey)
    : undefined;
  const productRate = topDefKey
    ? scaledDeps.find(n => n.nodeId === 'rate' && definitionKey(n.definition) === topDefKey)
    : undefined;
  const baseDamageBonusVal = traceNumeric(rootNodes.get('baseDamageBonus'));
  const hasBaseDamageBonus = baseDamageBonusVal != null && Math.abs(baseDamageBonusVal) > 1e-9;

  const trunkChildren: FormulaNode[] = origin === 'direct'
    ? buildDirectReactionBaseChildren(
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
    )
    : [
      buildLevelNode(prefixId, rootNodes, dependencies),
      buildReactionCoeffNode(prefixId, `${title}基础系数`, rootNodes, traceById, ctx, actorBuild),
    ];

  const baseBonusItems = effectChildren(
    rootNodes.get('reactionBaseBonus')?.id,
    traceById,
    `${prefixId}:base-bonus`,
    'percent',
    ctx,
    actorBuild,
  );
  trunkChildren.push(
    buildMultiplierSumNode(
      `${prefixId}:base-factor`,
      `${title}基础增伤`,
      traceNumeric(rootNodes.get('baseFactor')),
      baseBonusItems,
      'percent',
    ),
  );

  const emNode = rootNodes.get('em');
  const emAttr = emNode
    ? dependencies(emNode.id, true).find(n => n.kind === 'attribute' && n.nodeId === 'attribute.elementalMastery')
    : undefined;
  const rxBonusItems = effectChildren(
    rootNodes.get('reactionBonus')?.id,
    traceById,
    `${prefixId}:rx-bonus`,
    'percent',
    ctx,
    actorBuild,
  );
  trunkChildren.push({
    id: `${prefixId}:reaction-bonus`,
    label: `${title}增伤`,
    kind: 'sum',
    tone: 'bonus',
    value: traceNumeric(rootNodes.get('reactionFactor')),
    format: 'multiplier',
    operator: '×',
    children: [
      leafNode(`${prefixId}:rx-bonus:one`, '基础', 1, 'number', '+'),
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
      ...rxBonusItems,
    ],
  });

  if (origin === 'direct' && !hasBaseDamageBonus) {
    const authTargets = [
      (isStellar ? productRate?.dependencies[0] : undefined) ?? productRate?.id,
      rootNodes.get('baseMultiplier')?.id,
    ];
    const authNode = buildAuthorityNode(
      `${prefixId}:authority`,
      `${title}大权区`,
      authTargets,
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
  const flatNode = buildFlatFeatherNode(
    `${prefixId}:flat`,
    `${origin === 'direct' ? '直伤' : '反应'}${title}羽毛区`,
    rootNodes.get('flatBaseBonus'),
    traceById,
    ctx,
    actorBuild,
  );
  if (flatNode) coreChildren.push(flatNode);

  const expCritFromOutput = options.outputId
    ? ctx.expected?.structured?.outputs
      .find(o => o.outputId === options.outputId)
      ?.stages.find(s => s.id === 'crit')?.value.traceId
    : undefined;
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
      options.expectedCritTraceId ?? expCritFromOutput ?? stages.get('crit')?.traceId,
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
    const elevItems = effectChildren(elevInput?.id ?? elevNode?.id, traceById, `${prefixId}:elev`, 'percent', ctx, actorBuild);
    factors.push(buildMultiplierSumNode(`${prefixId}:elevation`, `${title}擢升区`, elevVal, elevItems, 'elevation'));
  }
  return factors;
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
    let expCritId: string | undefined;
    let expBranchTrace: readonly CalculationTraceNode[] = trace;
    if (expectedOutput?.aggregation?.states.length) {
      const idx = Math.max(0, expectedOutput.aggregation.states.findIndex(s => s.id.endsWith('=true')));
      const expItemTraceId = expectedAgg?.inner?.dependencies[idx];
      if (expItemTraceId) {
        expCritId = collectFormulaNodes(expItemTraceId, expectedAgg!.byId).get('critFactor')?.id;
        expBranchTrace = expectedTrace;
      }
    }
    const l1 = buildReactionHitL1Factors({
      family: output.family,
      origin: 'individual',
      prefixId: `agg:single:${entry.contributorId}`,
      rootNodes: collectFormulaNodes(itemTraceId, traceById),
      stages: new Map(),
      trace,
      traceById,
      dependencies,
      ctx,
      actorBuild: ctx.buildsByActorId.get(entry.contributorId) ?? ctx.defaultBuild,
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
      children: [leafNode('agg:weight', '排名权重', entry.weight, 'multiplier', undefined, 'reaction'), ...l1],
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
          rootNodes: collectFormulaNodes(itemTraceId, sById),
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
  const emNode = rootNodes.get('em');
  const emAttr = emNode
    ? dependencies(emNode.id, true).find(n => n.kind === 'attribute' && n.nodeId === 'attribute.elementalMastery')
    : undefined;
  const bonusItems = effectChildren(rootNodes.get('reactionBonus')?.id, traceById, 'trans:bonus', 'percent', ctx, actorBuild);
  const trunkChildren: FormulaNode[] = [
    buildLevelNode('trans', rootNodes, dependencies),
    leafNode('trans:coeff', '剧变基础系数', traceNumeric(rootNodes.get('reactionCoefficient')), 'multiplier', '×'),
    {
      id: 'trans:factor',
      label: '剧变增伤倍率',
      kind: 'sum',
      tone: 'reaction',
      value: traceNumeric(rootNodes.get('factor')),
      format: 'multiplier',
      operator: '×',
      children: [
        leafNode('trans:factor:one', '基础', 1, 'percent', '+'),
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
  const flatNode = buildFlatFeatherNode(
    'trans:flat',
    '剧变羽毛区',
    rootNodes.get('flatBaseBonus'),
    traceById,
    ctx,
    actorBuild,
  );
  if (flatNode) coreChildren.push(flatNode);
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
    const expCritId = ctx.expected?.structured?.outputs
      .find(o => o.outputId === output.outputId)
      ?.stages.find(s => s.id === 'crit')?.value.traceId;
    factors.push(
      buildCritNode(
        critNode?.id ?? critStage?.traceId,
        expCritId,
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
