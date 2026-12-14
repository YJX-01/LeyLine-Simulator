import type { Build, CalculationTraceNode } from '@leyline/schema';
import { formatPercent, type FormulaNode } from '../../shared/formula-tree';
import { buildStatBreakdown, collectDirectEffects, effectNodesToFormulaNodes, traceNumeric } from '../panel';
import { traceReader, type TreeContext } from './types';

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
  const modeNode = !expNode ? nodes.find(node => node.nodeId === 'mode' && node.value?.kind === 'enum') : undefined;
  const evaluatedMode = modeNode?.value?.kind === 'enum' ? modeNode.value.value : undefined;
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

  if (!expNode && !ctx.guaranteedCrit && evaluatedMode === 'noncritical') {
    return {
      id: 'crit',
      label: '暴击区',
      kind: 'leaf',
      tone: 'crit',
      value: expValue ?? 1,
      format: 'multiplier',
      operator: '×',
      badge: '未暴击',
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

  if (!expNode && evaluatedMode === 'critical' && !ctx.guaranteedCrit) {
    return {
      id: 'crit',
      label: '暴击区',
      kind: 'sum',
      tone: 'crit',
      value: expValue,
      format: 'multiplier',
      operator: '×',
      badge: '暴击',
      children: [
        { id: 'crit:one', label: '基础', kind: 'leaf', value: 1, format: 'number' },
        { ...damageNode, operator: '+' },
      ],
    };
  }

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
