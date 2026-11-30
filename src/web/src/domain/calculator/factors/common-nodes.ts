import type { Build, CalculationTraceNode, DamageResult, StatKey } from '@leyline/schema';
import { formatCompactValue, formatPercent, type FormulaNode } from '../../shared/formula-tree';
import { buildStatBreakdown, collectDirectEffects, effectNodesToFormulaNodes, extractEffectFormulaChildren, traceNumeric } from '../panel-breakdown';
import { realElementLabel, realStatLabel } from '../../shared/workbench-labels';
import { findAttributeInBranch, findScalingTermsFromTrace, traceReader, type TraceDependencies, type TreeContext } from './types';

export function buildMasteryFractionNode(
  id: string,
  numeratorCoeff: number,
  denominatorConst: number,
  emValue: number | null,
  emBonus: number | null,
  emAttrNode: CalculationTraceNode | undefined,
  ctx: TreeContext,
  trace: readonly CalculationTraceNode[],
  actorBuild?: Build,
): FormulaNode {
  const emBreakdown = buildStatBreakdown({
    stat: 'elementalMastery',
    panel: ctx.real.panel,
    build: actorBuild,
    buffs: ctx.buffs,
    buildsByActorId: ctx.buildsByActorId,
    hitTrace: trace,
    hitTraceId: emAttrNode?.id,
    totalOverride: emValue,
  });
  return {
    id,
    label: '精通加成',
    kind: 'fraction',
    tone: 'mastery',
    value: emBonus,
    format: 'percent',
    operator: '+',
    numerator: [
      { id: `${id}:coeff`, label: '精通系数', kind: 'leaf', value: numeratorCoeff, format: 'number' },
      { ...emBreakdown, id: `${id}:num:em`, operator: '×' },
    ],
    denominator: [
      { ...emBreakdown, id: `${id}:den:em` },
      { id: `${id}:const`, label: '基础常数', kind: 'leaf', value: denominatorConst, format: 'integer', operator: '+' },
    ],
  };
}

export function buildResistanceNode(
  resTraceId: string | undefined,
  resValue: number | null,
  traceById: ReadonlyMap<string, CalculationTraceNode>,
  dependencies: TraceDependencies,
  ctx: TreeContext,
  actorBuild?: Build,
): FormulaNode {
  const resNodes = dependencies(resTraceId, true);
  const resInput = resNodes.find(node => node.nodeId === 'resistance');
  const resAttr = resNodes.find(node => node.kind === 'attribute' && node.nodeId.startsWith('target.resistance.'));
  const resistance = traceNumeric(resInput ?? resAttr);
  const element = resAttr?.nodeId.split('.')[2];
  const elementLabel = element ? realElementLabel(element) + '抗性' : '目标抗性';

  const resEffects = collectDirectEffects(resAttr?.id ?? resTraceId, traceById, { stopAtAttributes: false });
  const baseRead = resNodes.find(node => node.kind === 'read' && node.nodeId.startsWith('resistance.'));
  const baseVal = traceNumeric(baseRead);
  const resChildren: FormulaNode[] = [];
  if (baseVal != null) {
    resChildren.push({ id: 'res:base', label: '目标基础抗性', kind: 'leaf', value: baseVal, format: 'percent', operator: '+' });
  }
  for (const effectNode of resEffects) {
    const val = traceNumeric(effectNode);
    if (val === 0 || val == null) continue;
    const effectNodes = effectNodesToFormulaNodes([effectNode], traceById, {
      format: 'percent',
      operator: '+',
      panel: ctx.real.panel,
      build: actorBuild,
      buffs: ctx.buffs,
      buildsByActorId: ctx.buildsByActorId,
      idPrefix: 'res',
    });
    for (const item of effectNodes) {
      if (item.value != null && item.value < 0) {
        resChildren.push({ ...item, operator: '−', value: Math.abs(item.value) });
      } else {
        resChildren.push(item);
      }
    }
  }

  const targetResNode: FormulaNode = {
    id: 'res:target',
    label: elementLabel,
    kind: resChildren.length > 1 ? 'sum' : 'leaf',
    tone: 'resistance',
    value: resistance,
    format: 'percent',
    ...(resChildren.length > 1 ? { children: resChildren } : {}),
  };

  let badge: string | undefined;
  let children: FormulaNode[] | undefined;
  let numerator: FormulaNode[] | undefined;
  let denominator: FormulaNode[] | undefined;

  if (resistance != null && resistance < 0) {
    badge = '负抗区间';
    children = [
      { id: 'res:one', label: '基础', kind: 'leaf', value: 1, format: 'number' },
      { ...targetResNode, operator: '−' },
      { id: 'res:half', label: '负抗折半', kind: 'leaf', value: 2, format: 'integer', operator: '/' },
    ];
  } else if (resistance != null && resistance >= 0.75) {
    badge = '高抗区间';
    numerator = [{ id: 'res:one', label: '基础', kind: 'leaf', value: 1, format: 'number' }];
    denominator = [
      { id: 'res:den:one', label: '基础', kind: 'leaf', value: 1, format: 'number' },
      { id: 'res:den:four', label: '高抗系数', kind: 'leaf', value: 4, format: 'integer', operator: '+' },
      { ...targetResNode, operator: '×' },
    ];
  } else {
    children = [
      { id: 'res:one', label: '基础', kind: 'leaf', value: 1, format: 'number' },
      { ...targetResNode, operator: '−' },
    ];
  }

  return {
    id: 'resistance',
    label: '抗性区',
    kind: 'piecewise',
    tone: 'resistance',
    value: resValue,
    format: 'multiplier',
    operator: '×',
    badge,
    ...(numerator ? { numerator } : {}),
    ...(denominator ? { denominator } : {}),
    ...(children ? { children } : {}),
  };
}

export function buildDefenseNode(
  defTraceId: string | undefined,
  defValue: number | null,
  traceById: ReadonlyMap<string, CalculationTraceNode>,
  dependencies: TraceDependencies,
  ctx: TreeContext,
  actorBuild?: Build,
): FormulaNode {
  const defNodes = dependencies(defTraceId, true);
  const charLevel = traceNumeric(defNodes.find(node => node.nodeId === 'characterLevel'));
  const enemyLevel = traceNumeric(defNodes.find(node => node.nodeId === 'enemyLevel'));
  const reductionNode = defNodes.find(node => node.nodeId === 'reduction');
  const cappedReductionNode = defNodes.find(node => node.nodeId === 'cappedDefenseReduction');
  const ignoreNode = defNodes.find(node => node.nodeId === 'ignore');
  const cappedIgnoreNode = defNodes.find(node => node.nodeId === 'cappedDefenseIgnore');

  const rawReduction = traceNumeric(reductionNode);
  const effReduction = traceNumeric(cappedReductionNode) ?? rawReduction;
  const rawIgnore = traceNumeric(ignoreNode);
  const effIgnore = traceNumeric(cappedIgnoreNode) ?? rawIgnore;

  const redAttr = defNodes.find(node => node.kind === 'attribute' && node.nodeId === 'target.defenseReduction');
  const redEffects = collectDirectEffects(redAttr?.id ?? reductionNode?.id, traceById, { stopAtAttributes: false });
  const redBaseVal = traceNumeric(defNodes.find(node => node.kind === 'read' && node.nodeId === 'defenseReduction'));
  const redChildren: FormulaNode[] = [];
  if (redBaseVal) redChildren.push({ id: 'def:red:base', label: '怪物减防设置', kind: 'leaf', value: redBaseVal, format: 'percent', operator: '+' });
  redChildren.push(...effectNodesToFormulaNodes(redEffects, traceById, {
    format: 'percent', panel: ctx.real.panel, build: actorBuild, buffs: ctx.buffs, buildsByActorId: ctx.buildsByActorId, idPrefix: 'def:red',
  }));

  const ignAttr = defNodes.find(node => node.kind === 'attribute' && node.nodeId === 'attribute.defenseIgnore');
  const ignEffects = collectDirectEffects(ignAttr?.id ?? ignoreNode?.id, traceById, { stopAtAttributes: false });
  const ignBaseVal = traceNumeric(defNodes.find(node => node.kind === 'read' && node.nodeId === 'defenseIgnore'));
  const ignChildren: FormulaNode[] = [];
  if (ignBaseVal) ignChildren.push({ id: 'def:ign:base', label: '基础无视防御', kind: 'leaf', value: ignBaseVal, format: 'percent', operator: '+' });
  ignChildren.push(...effectNodesToFormulaNodes(ignEffects, traceById, {
    format: 'percent', panel: ctx.real.panel, build: actorBuild, buffs: ctx.buffs, buildsByActorId: ctx.buildsByActorId, idPrefix: 'def:ign',
  }));

  const charTerm = charLevel != null ? charLevel + 100 : null;
  const enemyTerm = enemyLevel != null ? enemyLevel + 100 : null;

  const numerator: FormulaNode[] = [
    {
      id: 'def:num:own',
      label: '角色等级 + 100',
      kind: 'sum',
      tone: 'white',
      value: charTerm,
      format: 'integer',
      children: [
        { id: 'def:charLevel', label: '角色等级', kind: 'leaf', value: charLevel, format: 'integer' },
        { id: 'def:num:const', label: '基础常数', kind: 'leaf', value: 100, format: 'integer', operator: '+' },
      ],
    },
  ];

  const denominator: FormulaNode[] = [
    {
      id: 'def:den:own',
      label: '角色等级 + 100',
      kind: 'sum',
      tone: 'white',
      value: charTerm,
      format: 'integer',
      children: [
        { id: 'def:den:charLevel', label: '角色等级', kind: 'leaf', value: charLevel, format: 'integer' },
        { id: 'def:den:ownConst', label: '基础常数', kind: 'leaf', value: 100, format: 'integer', operator: '+' },
      ],
    },
    {
      id: 'def:den:enemy',
      label: '目标等级 + 100',
      kind: 'sum',
      tone: 'flat',
      value: enemyTerm,
      format: 'integer',
      operator: '+',
      children: [
        { id: 'def:enemyLevel', label: '目标等级', kind: 'leaf', value: enemyLevel, format: 'integer' },
        { id: 'def:den:enemyConst', label: '基础常数', kind: 'leaf', value: 100, format: 'integer', operator: '+' },
      ],
    },
  ];

  if (effReduction != null && (effReduction !== 0 || redChildren.length)) {
    denominator.push({
      id: 'def:reduction',
      label: '减防系数',
      kind: 'sum',
      tone: 'defense',
      value: 1 - effReduction,
      format: 'multiplier',
      operator: '×',
      badge: rawReduction != null && rawReduction > effReduction + 1e-9 ? `减防合计 ${formatPercent(rawReduction)}，上限 90%` : undefined,
      children: [
        { id: 'def:red:one', label: '基础', kind: 'leaf', value: 1, format: 'percent' },
        ...redChildren.map(c => ({ ...c, operator: '−' as const })),
      ],
    });
  }

  if (effIgnore != null && (effIgnore !== 0 || ignChildren.length)) {
    denominator.push({
      id: 'def:ignore',
      label: '无视防御系数',
      kind: 'sum',
      tone: 'defense',
      value: 1 - effIgnore,
      format: 'multiplier',
      operator: '×',
      badge: rawIgnore != null && rawIgnore > effIgnore + 1e-9 ? `无视防御合计 ${formatPercent(rawIgnore)}，上限 100%` : undefined,
      children: [
        { id: 'def:ign:one', label: '基础', kind: 'leaf', value: 1, format: 'percent' },
        ...ignChildren.map(c => ({ ...c, operator: '−' as const })),
      ],
    });
  }

  const badgeParts: string[] = [];
  if (rawReduction != null && effReduction != null && rawReduction > effReduction + 1e-9) badgeParts.push('减防上限 90%');
  if (rawIgnore != null && effIgnore != null && rawIgnore > effIgnore + 1e-9) badgeParts.push('无视防御上限 100%');

  return {
    id: 'defense',
    label: '防御区',
    kind: 'fraction',
    tone: 'defense',
    value: defValue,
    format: 'multiplier',
    operator: '×',
    badge: badgeParts.length ? badgeParts.join('、') : undefined,
    numerator,
    denominator,
  };
}

export function buildCritNode(
  realCritTraceId: string | undefined,
  expectedCritTraceId: string | undefined,
  expectedTrace: readonly CalculationTraceNode[],
  realTrace: readonly CalculationTraceNode[],
  family: string,
  ctx: TreeContext,
  actorBuild?: Build,
  overrideRateTraceId?: string,
): FormulaNode {
  const realTraceById = new Map(realTrace.map(n => [n.id, n]));
  const expectedTraceById = new Map(expectedTrace.map(n => [n.id, n]));
  const expectedDeps = traceReader(expectedTrace);
  const realDeps = traceReader(realTrace);

  const expNode = expectedCritTraceId ? expectedTraceById.get(expectedCritTraceId) : undefined;
  const realNode = realCritTraceId ? realTraceById.get(realCritTraceId) : undefined;
  const activeId = expNode ? expectedCritTraceId : realCritTraceId;
  const activeDeps = expNode ? expectedDeps : realDeps;
  const activeTrace = expNode ? expectedTrace : realTrace;
  const activeTraceById = expNode ? expectedTraceById : realTraceById;
  const activePanel = expNode && ctx.expected ? ctx.expected.panel : ctx.real.panel;

  const nodes = activeDeps(activeId, true);
  const rateInput = nodes.find(node => node.nodeId === 'critRate');
  const damageInput = nodes.find(node => node.nodeId === 'critDamage');
  const realCritNodes = realDeps(realCritTraceId, true);
  const realDamageInput = damageInput ?? realCritNodes.find(node => node.nodeId === 'critDamage');
  const overrideClampedNode = overrideRateTraceId ? expectedTraceById.get(overrideRateTraceId) : undefined;
  const overrideRawNode = overrideClampedNode?.dependencies[0] ? expectedTraceById.get(overrideClampedNode.dependencies[0]) : undefined;
  const overrideRate = traceNumeric(overrideClampedNode);
  const overrideRawRate = traceNumeric(overrideRawNode);

  let expValue = traceNumeric(expNode ?? realNode);
  const fixed = family === 'transformative' && !rateInput && !damageInput && !overrideClampedNode && expValue === 1;

  if (fixed) {
    return {
      id: 'crit',
      label: '暴击区',
      kind: 'leaf',
      tone: 'crit',
      value: expValue,
      format: 'multiplier',
      operator: '×',
      badge: '无法暴击',
    };
  }

  const rawRate = traceNumeric(rateInput) ?? overrideRawRate;
  const rate = ctx.guaranteedCrit ? 1 : (traceNumeric(nodes.find(node => node.nodeId === 'clampedRate') ?? rateInput) ?? overrideRate);
  const critDamage = traceNumeric(realDamageInput);
  if (overrideClampedNode && rate != null && critDamage != null && !ctx.guaranteedCrit) {
    expValue = 1 + rate * critDamage;
  }

  const rateAttr = rateInput
    ? activeDeps(rateInput.id, true).find(n => n.kind === 'attribute' && n.nodeId.endsWith('critRate'))
    : overrideRawNode
      ? expectedDeps(overrideRawNode.id, true).find(n => n.kind === 'attribute' && n.nodeId.endsWith('critRate'))
      : undefined;
  const damageAttr = (damageInput ? activeDeps(damageInput.id, true) : realDeps(realDamageInput?.id, true))
    .find(n => n.kind === 'attribute' && n.nodeId.endsWith('critDamage'));

  const rateNode: FormulaNode = ctx.guaranteedCrit
    ? {
        id: 'crit:rate',
        label: '本击必定暴击',
        kind: 'leaf',
        value: 1,
        format: 'percent',
        operator: '+',
      }
    : (() => {
        const isTransformativeCrit = rateAttr?.nodeId.startsWith('attribute.reaction.');
        if (isTransformativeCrit && rateAttr) {
          const effects = collectDirectEffects(rateAttr.id, activeTraceById, { stopAtAttributes: false });
          const effectChildren = effectNodesToFormulaNodes(effects, activeTraceById, {
            format: 'percent', panel: activePanel, build: actorBuild, buffs: ctx.buffs, buildsByActorId: ctx.buildsByActorId, idPrefix: 'crit:rate',
          });
          return {
            id: 'crit:rate',
            label: '暴击率',
            kind: effectChildren.length ? 'sum' : 'leaf',
            tone: 'stat',
            value: rate,
            format: 'percent',
            operator: '+',
            badge: rawRate != null && rate != null && rawRate !== rate ? `合计 ${formatPercent(rawRate)}，按 ${formatPercent(rate)} 计算` : undefined,
            ...(effectChildren.length ? { children: effectChildren } : {}),
          };
        }
        const stat = buildStatBreakdown({
          stat: 'critRate',
          panel: activePanel,
          build: actorBuild,
          buffs: ctx.buffs,
          buildsByActorId: ctx.buildsByActorId,
          hitTrace: activeTrace,
          hitTraceId: rateAttr?.id,
          totalOverride: rawRate,
        });
        return {
          ...stat,
          id: 'crit:rate',
          label: '暴击率',
          value: rate,
          operator: '+',
          badge: rawRate != null && rate != null && rawRate !== rate ? `合计 ${formatPercent(rawRate)}，按 ${formatPercent(rate)} 计算` : undefined,
        };
      })();

  const damageNode: FormulaNode = (() => {
    const isTransformativeCrit = damageAttr?.nodeId.startsWith('attribute.reaction.');
    if (isTransformativeCrit && damageAttr) {
      const effects = collectDirectEffects(damageAttr.id, activeTraceById, { stopAtAttributes: false });
      const effectChildren = effectNodesToFormulaNodes(effects, activeTraceById, {
        format: 'percent', panel: activePanel, build: actorBuild, buffs: ctx.buffs, buildsByActorId: ctx.buildsByActorId, idPrefix: 'crit:dmg',
      });
      return {
        id: 'crit:damage',
        label: '暴击伤害',
        kind: effectChildren.length ? 'sum' : 'leaf',
        tone: 'stat',
        value: critDamage,
        format: 'percent',
        operator: '×',
        ...(effectChildren.length ? { children: effectChildren } : {}),
      };
    }
    const stat = buildStatBreakdown({
      stat: 'critDamage',
      panel: activePanel,
      build: actorBuild,
      buffs: ctx.buffs,
      buildsByActorId: ctx.buildsByActorId,
      hitTrace: activeTrace,
      hitTraceId: damageAttr?.id,
      totalOverride: critDamage,
    });
    return {
      ...stat,
      id: 'crit:damage',
      label: '暴击伤害',
      operator: '×',
    };
  })();

  return {
    id: 'crit',
    label: '暴击区',
    kind: 'sum',
    tone: 'crit',
    value: expValue,
    format: 'multiplier',
    operator: '×',
    children: [
      { id: 'crit:one', label: '基础', kind: 'leaf', value: 1, format: 'number' },
      rateNode,
      damageNode,
    ],
  };
}

export function buildScalingChildren(
  skillBaseId: string | undefined,
  scalingTerms: DamageResult['scaling'],
  trace: readonly CalculationTraceNode[],
  traceById: ReadonlyMap<string, CalculationTraceNode>,
  dependencies: TraceDependencies,
  ctx: TreeContext,
  actorBuild?: Build,
): FormulaNode[] {
  const effectiveTerms = scalingTerms.filter(term => term.contribution !== 0);
  const terms = effectiveTerms.length ? effectiveTerms
    : findScalingTermsFromTrace(skillBaseId, traceById, dependencies).filter(term => term.contribution !== 0);
  const branchNodes = dependencies(skillBaseId, true);

  const termToNodes = (term: DamageResult['scaling'][number], index: number): [FormulaNode, FormulaNode] => {
    const stat = term.stat as StatKey;
    const attrNode = findAttributeInBranch(branchNodes, 'attribute.' + stat, term.attribute);
    const statBreakdown = buildStatBreakdown({
      stat,
      panel: ctx.real.panel,
      build: actorBuild,
      buffs: ctx.buffs,
      buildsByActorId: ctx.buildsByActorId,
      hitTrace: trace,
      hitTraceId: attrNode?.id,
      totalOverride: term.attribute,
    });
    const ratioWithCount = term.count?.value != null && term.multiplier != null
      ? term.multiplier * term.count.value
      : term.multiplier;
    const ratioNode: FormulaNode = term.count
      ? {
          id: `scaling:ratio:${index}`,
          label: `${realStatLabel(stat)}倍率`,
          kind: 'product',
          tone: 'percent',
          value: ratioWithCount,
          format: 'percent',
          operator: '×',
          children: [
            { id: `scaling:ratio:${index}:unit`, label: '单次倍率', kind: 'leaf', value: term.multiplier, format: 'percent' },
            { id: `scaling:ratio:${index}:count`, label: '计入数量', kind: 'leaf', value: term.count.value, format: 'number', operator: '×' },
          ],
        }
      : {
          id: `scaling:ratio:${index}`,
          label: `${realStatLabel(stat)}倍率`,
          kind: 'leaf',
          tone: 'percent',
          value: term.multiplier,
          format: 'percent',
          operator: '×',
        };
    return [{ ...statBreakdown, id: `scaling:attr:${index}` }, ratioNode];
  };

  if (!terms.length) return [];
  if (terms.length === 1) {
    return termToNodes(terms[0], 0);
  }
  return terms.map((term, index) => {
    const [attr, ratio] = termToNodes(term, index);
    return {
      id: `scaling:term:${index}`,
      label: `${realStatLabel(term.stat)}缩放`,
      source: term.count
        ? `${formatCompactValue(term.multiplier, 'percent')} × ${formatCompactValue(term.count.value, 'number')}`
        : formatCompactValue(term.multiplier, 'percent'),
      kind: 'product',
      tone: 'percent',
      value: term.contribution,
      format: 'number',
      operator: '+',
      children: [attr, ratio],
    };
  });
}

export function buildAuthorityNode(
  id: string,
  label: string,
  attrIds: (string | undefined)[],
  traceById: ReadonlyMap<string, CalculationTraceNode>,
  ctx: TreeContext,
  actorBuild?: Build,
  options?: { alwaysShow?: boolean; fallbackLabel?: string },
): FormulaNode | undefined {
  const children: FormulaNode[] = [];
  let total = 1;
  for (const attrId of attrIds) {
    if (!attrId) continue;
    const attrNode = traceById.get(attrId);
    const val = traceNumeric(attrNode);
    if (val != null) total *= val;
    const directEffects = collectDirectEffects(attrId, traceById, { stopAtAttributes: false });
    if (directEffects.length) {
      children.push(...effectNodesToFormulaNodes(directEffects, traceById, {
        format: 'multiplier',
        operator: '×',
        panel: ctx.real.panel,
        build: actorBuild,
        buffs: ctx.buffs,
        buildsByActorId: ctx.buildsByActorId,
        idPrefix: id,
      }));
    } else if (attrNode && attrNode.kind !== 'attribute' && attrNode.dependencies.length > 0) {
      const sub = extractEffectFormulaChildren(attrNode, traceById, {
        format: 'multiplier',
        panel: ctx.real.panel,
        build: actorBuild,
        buffs: ctx.buffs,
        buildsByActorId: ctx.buildsByActorId,
      });
      if (sub.children.length > 0 && val != null && Math.abs(val - 1) > 1e-9) {
        children.push({
          id: `${id}:${attrNode.id}`,
          label: options?.fallbackLabel ?? '大权倍率',
          kind: 'product',
          tone: 'buff',
          value: val,
          format: 'multiplier',
          operator: '×',
          ...(sub.badge ? { badge: sub.badge } : {}),
          children: sub.children,
        });
      }
    }
  }
  if (!options?.alwaysShow && Math.abs(total - 1) <= 1e-9 && !children.length) return undefined;
  return {
    id,
    label,
    kind: children.length ? 'product' : 'leaf',
    tone: 'authority',
    value: total,
    format: 'multiplier',
    operator: '×',
    ...(children.length ? { children } : {}),
  };
}
