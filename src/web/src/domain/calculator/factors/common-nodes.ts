import {
  definitionKey,
  type Build,
  type CalculationTraceNode,
  type DamageRequest,
  type DamageResult,
  type EvaluatedValue,
  type Project,
  type StatKey,
} from '@leyline/schema';
import {
  damageNumber,
  formatCompactValue,
  formatPercent,
  type FormulaFormat,
  type FormulaNode,
  type FormulaTone,
} from '../../shared/formula-tree';
import { realElementLabel, realStatLabel } from '../../shared/workbench-labels';
import {
  buffShortName,
  buffTargetLabel,
  inputNames,
  nullSourceInstanceId,
  type CalculatorBuff,
} from '../buffs';
import {
  buildStatBreakdown,
  collectDirectEffects,
  effectNodesToFormulaNodes,
  extractEffectFormulaChildren,
  traceNumeric,
  type PanelBreakdownContext,
} from '../panel';

export function calculatorSupportText(message: string) {
  return message
    .replace(/(?:尚|仍)?待(?:核实|核验|确认)/g, '尚无验证结论')
    .replaceAll('需补充条件', '缺少计算所需的输入');
}

export const critNames = {
  noncritical: '非暴击',
  critical: '暴击',
  expected: '期望',
};

export const reactionNames = {
  none: '无反应',
  vaporize: '蒸发',
  melt: '融化',
  aggravate: '超激化',
  spread: '蔓激化',
};

export const numeric = (entry?: EvaluatedValue | CalculationTraceNode) =>
  entry?.state === 'known' && entry.value?.kind === 'quantity' ? entry.value.value : null;

export type TraceDependencies = (start?: string, stopAtEffects?: boolean) => CalculationTraceNode[];

export type TreeContext = {
  real: DamageResult;
  expected?: DamageResult;
  damage: DamageRequest;
  buffs: readonly CalculatorBuff[];
  guaranteedCrit: boolean;
  buildsByActorId: Map<string, Build>;
  defaultBuild?: Build;
  actors?: Project['candidate']['actors'];
};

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

export const panelContext = (
  ctx: TreeContext,
  build?: Build,
  panel = ctx.real.panel,
): PanelBreakdownContext => ({
  panel,
  build,
  buffs: ctx.buffs,
  buildsByActorId: ctx.buildsByActorId,
});

export function effectChildren(
  rootId: string | undefined,
  traceById: ReadonlyMap<string, CalculationTraceNode>,
  idPrefix: string,
  format: FormulaFormat,
  ctx: TreeContext,
  actorBuild?: Build,
  operator: '+' | '×' = '+',
  stopAtAttributes = false,
): FormulaNode[] {
  const effects = collectDirectEffects(rootId, traceById, { stopAtAttributes });
  return effectNodesToFormulaNodes(effects, traceById, idPrefix, format, panelContext(ctx, actorBuild), operator);
}

export function extractDefNodeMap(
  nodes: readonly CalculationTraceNode[],
  defId: string,
): Map<string, CalculationTraceNode> {
  const def = nodes.find(n => n.definition.id === defId)?.definition;
  const key = def ? definitionKey(def) : undefined;
  const map = new Map<string, CalculationTraceNode>();
  if (key) {
    for (const n of nodes) {
      if (definitionKey(n.definition) === key && !map.has(n.nodeId)) {
        map.set(n.nodeId, n);
      }
    }
  }
  return map;
}

export function leafNode(
  id: string,
  label: string,
  value: number | null,
  format: FormulaFormat,
  operator?: '+' | '−' | '×' | '/',
  tone?: FormulaTone,
  source?: string,
): FormulaNode {
  return {
    id,
    label,
    kind: 'leaf',
    value,
    format,
    ...(operator ? { operator } : {}),
    ...(tone ? { tone } : {}),
    ...(source ? { source } : {}),
  };
}

export function buildMultiplierSumNode(
  id: string,
  label: string,
  value: number | null,
  items: FormulaNode[],
  tone: FormulaTone,
  oneFormat: FormulaFormat = 'number',
): FormulaNode {
  return {
    id,
    label,
    kind: items.length ? 'sum' : 'leaf',
    tone,
    value,
    format: 'multiplier',
    operator: '×',
    ...(items.length ? { children: [leafNode(`${id}:one`, '基础', 1, oneFormat, '+'), ...items] } : {}),
  };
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
    const pending = [start];
    const visited = new Set<string>();
    const collected: CalculationTraceNode[] = [];
    while (pending.length) {
      const id = pending.pop()!;
      if (visited.has(id)) continue;
      visited.add(id);
      const node = trace.get(id);
      if (!node) continue;
      collected.push(node);
      if (!stopAtEffects || node.kind !== 'effect') {
        pending.push(...node.dependencies);
      }
    }
    cache.set(start, collected);
    return collected;
  };
}

export function findAttributeInBranch(
  nodes: readonly CalculationTraceNode[],
  attrId: string,
  expectedValue?: number | null,
): CalculationTraceNode | undefined {
  const matches = nodes.filter(node => node.kind === 'attribute' && node.nodeId === attrId);
  if (matches.length <= 1 || expectedValue == null) return matches[0];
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
  const startNodes = dependencies(skillBaseId, true);
  const productNode = startNodes.find(node => node.definition.id === 'product.damage');
  const basisCall = productNode
    ? startNodes.find(
      node => node.nodeId === 'basis' && definitionKey(node.definition) === definitionKey(productNode.definition),
    )
    : undefined;
  const searchId = basisCall?.dependencies[0] ?? traceById.get(skillBaseId)?.id;
  const branchNodes = dependencies(searchId, true);
  const attr = branchNodes.find(node => node.kind === 'attribute' && node.nodeId.startsWith('attribute.'));
  if (!attr) return [];
  const ratio = branchNodes.find(node => node.nodeId === 'ratio' && node.kind === 'read');
  const contrib = branchNodes.find(node => node.nodeId === '$term0.scaled' || node.nodeId === '$term0.value');
  return [
    {
      stat: attr.nodeId.slice('attribute.'.length) as DamageResult['scaling'][number]['stat'],
      parameter: ratio?.nodeId ?? 'ratio',
      attribute: traceNumeric(attr),
      multiplier: traceNumeric(ratio),
      contribution: traceNumeric(contrib) ?? traceNumeric(traceById.get(searchId ?? '')),
    },
  ];
}

const MULTIPLIER_TARGETS = new Set(['lohenWillGainMultiplier', 'incomingPoiseDamageMultiplier']);
const SPECIAL_ROW_FORMATS: Record<string, (value: number) => string | undefined> = {
  aimChargeInstant: v => (v === 1 ? '本次免蓄力' : undefined),
  aimChargeTimeReductionPerEnergy: v => `${damageNumber(v / 1000)} 秒/点`,
  confirmedSkillCooldownResetMs: v => `${damageNumber(v / 1000)} 秒（重置后 0 秒）`,
  confirmedSkillChargesRestored: v => `${damageNumber(v)} 次`,
};

function buffRow(
  source: CalculatorBuff | undefined,
  modifierId: string,
  value: number | null,
  unit?: string,
): [string, string] | undefined {
  const modifier = source?.modifiers.find(entry => entry.id === modifierId);
  if (!source || !modifier) return;
  const label = buffShortName(source);
  const sourcePrefix = source.source === label ? label : `${source.source} / ${label}`;
  const name = `${sourcePrefix} ${buffTargetLabel(modifier.target)}`;
  const target = modifier.target.replace(/^attribute\./, '');
  if (value != null) {
    const special = SPECIAL_ROW_FORMATS[target]?.(value);
    if (special) return [name, special];
    if (unit === 'milliseconds') return [name, `${damageNumber(value / 1000)} 秒`];
    if (
      target.endsWith('baseMultiplier')
      || target.endsWith('elevationFactor')
      || MULTIPLIER_TARGETS.has(target)
    ) {
      return [name, `× ${damageNumber(value)}`];
    }
  }
  const formatted = unit === 'scalar' && !['actorEndureDelta', 'lohenWillLimit'].includes(target)
    ? formatPercent(value)
    : damageNumber(value);
  return [name, formatted];
}

export function calculatorBuffReadouts(real: DamageResult | undefined, buffs: readonly CalculatorBuff[]) {
  const sources = new Map(buffs.map(buff => [buff.id, buff]));
  const bySource = new Map<string, [string, string][]>();
  for (const entry of real?.panel.effectValues ?? []) {
    const exact = sources.get(entry.instanceId);
    const fallbackKey = exact ? undefined : nullSourceInstanceId(entry.instanceId);
    const candidate = fallbackKey ? sources.get(fallbackKey) : undefined;
    const source = exact ?? (candidate?.checked ? candidate : undefined);
    const row = buffRow(source, entry.modifierId, entry.value, entry.unit);
    if (!source || !row) continue;
    const rows = bySource.get(source.id);
    if (rows) {
      rows.push(row);
    } else {
      bySource.set(source.id, [row]);
    }
  }
  return bySource;
}

export function calculatorBuffValues(real: DamageResult, buffs: readonly CalculatorBuff[]): [string, string][] {
  return [...calculatorBuffReadouts(real, buffs).values()].flat();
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
  const activeDeps = expNode ? expectedDeps : realDeps;
  const activeTrace = expNode ? expectedTrace : realTrace;
  const activeTraceById = expNode ? expectedTraceById : realTraceById;
  const activePanel = expNode && ctx.expected ? ctx.expected.panel : ctx.real.panel;
  const activeCtx = panelContext(ctx, actorBuild, activePanel);

  const nodes = activeDeps(expNode ? expectedCritTraceId : realCritTraceId, true);
  const modeNode = !expNode ? nodes.find(node => node.nodeId === 'mode' && node.value?.kind === 'enum') : undefined;
  const evaluatedMode = modeNode?.value?.kind === 'enum' ? modeNode.value.value : undefined;
  const rateInput = nodes.find(node => node.nodeId === 'critRate');
  const damageInput = nodes.find(node => node.nodeId === 'critDamage');
  const realDamageInput = damageInput ?? realDeps(realCritTraceId, true).find(node => node.nodeId === 'critDamage');
  const overrideClampedNode = overrideRateTraceId ? expectedTraceById.get(overrideRateTraceId) : undefined;
  const overrideRawNode = overrideClampedNode?.dependencies[0]
    ? expectedTraceById.get(overrideClampedNode.dependencies[0])
    : undefined;
  let expValue = traceNumeric(expNode ?? realNode);

  if (
    (family === 'transformative' && !rateInput && !damageInput && !overrideClampedNode && expValue === 1)
    || (!expNode && !ctx.guaranteedCrit && evaluatedMode === 'noncritical')
  ) {
    return leafNode('crit', '暴击区', expValue ?? 1, 'multiplier', '×', 'crit');
  }

  const rawRate = traceNumeric(rateInput) ?? traceNumeric(overrideRawNode);
  const clampedRateNode = nodes.find(n => n.nodeId === 'clampedRate') ?? rateInput;
  const rate = ctx.guaranteedCrit
    ? 1
    : (traceNumeric(clampedRateNode) ?? traceNumeric(overrideClampedNode));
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

  const buildSub = (
    attr: CalculationTraceNode | undefined,
    stat: 'critRate' | 'critDamage',
    id: string,
    label: string,
    val: number | null,
    totalVal: number | null,
    op: '+' | '×',
    badge?: string,
  ): FormulaNode => {
    if (attr?.nodeId.startsWith('attribute.reaction.')) {
      const directEffects = collectDirectEffects(attr.id, activeTraceById, { stopAtAttributes: false });
      const children = effectNodesToFormulaNodes(directEffects, activeTraceById, id, 'percent', activeCtx);
      return {
        id,
        label,
        kind: children.length ? 'sum' : 'leaf',
        tone: 'stat',
        value: val,
        format: 'percent',
        operator: op,
        ...(badge ? { badge } : {}),
        ...(children.length ? { children } : {}),
      };
    }
    const statNode = buildStatBreakdown({ stat, ...activeCtx, totalOverride: totalVal }, activeTrace, attr?.id);
    return {
      ...statNode,
      id,
      label,
      ...(stat === 'critRate' ? { value: val } : {}),
      operator: op,
      ...(badge ? { badge } : {}),
    };
  };

  const rateBadge = rawRate != null && rate != null && rawRate !== rate
    ? `合计 ${formatPercent(rawRate)}，按 ${formatPercent(rate)} 计算`
    : undefined;
  const rateNode = ctx.guaranteedCrit
    ? leafNode('crit:rate', '本击必定暴击', 1, 'percent', '+')
    : buildSub(rateAttr, 'critRate', 'crit:rate', '暴击率', rate, rawRate, '+', rateBadge);
  const damageNode = buildSub(damageAttr, 'critDamage', 'crit:damage', '暴击伤害', critDamage, critDamage, '×');
  const children = !expNode && evaluatedMode === 'critical' && !ctx.guaranteedCrit
    ? [leafNode('crit:one', '基础', 1, 'number'), { ...damageNode, operator: '+' as const }]
    : [leafNode('crit:one', '基础', 1, 'number'), rateNode, damageNode];
  return {
    id: 'crit',
    label: '暴击区',
    kind: 'sum',
    tone: 'crit',
    value: expValue,
    format: 'multiplier',
    operator: '×',
    children,
  };
}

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
  const emBreakdown = buildStatBreakdown(
    { stat: 'elementalMastery', ...panelContext(ctx, actorBuild), totalOverride: emValue },
    trace,
    emAttrNode?.id,
  );
  return {
    id,
    label: '精通加成',
    kind: 'fraction',
    tone: 'mastery',
    value: emBonus,
    format: 'percent',
    operator: '+',
    numerator: [
      leafNode(`${id}:coeff`, '精通系数', numeratorCoeff, 'number'),
      { ...emBreakdown, id: `${id}:num:em`, operator: '×' },
    ],
    denominator: [
      { ...emBreakdown, id: `${id}:den:em` },
      leafNode(`${id}:const`, '基础常数', denominatorConst, 'integer', '+'),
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
  const baseVal = traceNumeric(resNodes.find(node => node.kind === 'read' && node.nodeId.startsWith('resistance.')));
  const resChildren: FormulaNode[] = baseVal != null
    ? [leafNode('res:base', '目标基础抗性', baseVal, 'percent', '+')]
    : [];
  const pCtx = panelContext(ctx, actorBuild);
  for (const effectNode of collectDirectEffects(resAttr?.id ?? resTraceId, traceById, { stopAtAttributes: false })) {
    const val = traceNumeric(effectNode);
    if (val === 0 || val == null) continue;
    for (const item of effectNodesToFormulaNodes([effectNode], traceById, 'res', 'percent', pCtx, '+')) {
      resChildren.push(
        item.value != null && item.value < 0
          ? { ...item, operator: '−', value: Math.abs(item.value) }
          : item,
      );
    }
  }
  const targetResNode: FormulaNode = {
    id: 'res:target',
    label: element ? realElementLabel(element) + '抗性' : '目标抗性',
    kind: resChildren.length > 1 ? 'sum' : 'leaf',
    tone: 'resistance',
    value: resistance,
    format: 'percent',
    ...(resChildren.length > 1 ? { children: resChildren } : {}),
  };
  if (resistance != null && resistance >= 0.75) {
    return {
      id: 'resistance',
      label: '抗性区',
      kind: 'piecewise',
      tone: 'resistance',
      value: resValue,
      format: 'multiplier',
      operator: '×',
      numerator: [leafNode('res:one', '基础', 1, 'number')],
      denominator: [
        leafNode('res:den:one', '基础', 1, 'number'),
        leafNode('res:den:four', '高抗系数', 4, 'integer', '+'),
        { ...targetResNode, operator: '×' },
      ],
    };
  }
  return {
    id: 'resistance',
    label: '抗性区',
    kind: 'piecewise',
    tone: 'resistance',
    value: resValue,
    format: 'multiplier',
    operator: '×',
    children: resistance != null && resistance < 0
      ? [
        leafNode('res:one', '基础', 1, 'number'),
        { ...targetResNode, operator: '−' },
        leafNode('res:half', '负抗折半', 2, 'integer', '/'),
      ]
      : [
        leafNode('res:one', '基础', 1, 'number'),
        { ...targetResNode, operator: '−' },
      ],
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
  const charLevel = traceNumeric(defNodes.find(n => n.nodeId === 'characterLevel'));
  const enemyLevel = traceNumeric(defNodes.find(n => n.nodeId === 'enemyLevel'));
  const reductionNode = defNodes.find(n => n.nodeId === 'reduction');
  const ignoreNode = defNodes.find(n => n.nodeId === 'ignore');
  const rawRed = traceNumeric(reductionNode);
  const effRed = traceNumeric(defNodes.find(n => n.nodeId === 'cappedDefenseReduction')) ?? rawRed;
  const rawIgn = traceNumeric(ignoreNode);
  const effIgn = traceNumeric(defNodes.find(n => n.nodeId === 'cappedDefenseIgnore')) ?? rawIgn;

  const levelSum = (
    id: string,
    label: string,
    levelId: string,
    levelLabel: string,
    constId: string,
    level: number | null,
    tone: FormulaTone,
    operator?: '+',
  ): FormulaNode => ({
    id,
    label,
    kind: 'sum',
    tone,
    value: level != null ? level + 100 : null,
    format: 'integer',
    ...(operator ? { operator } : {}),
    children: [
      leafNode(levelId, levelLabel, level, 'integer'),
      leafNode(constId, '基础常数', 100, 'integer', '+'),
    ],
  });

  const factorNode = (
    id: string,
    label: string,
    attrId: string,
    readId: string,
    baseLabel: string,
    fallbackId: string | undefined,
    raw: number | null,
    eff: number | null,
    capText: string,
  ): FormulaNode | undefined => {
    const attr = defNodes.find(n => n.kind === 'attribute' && n.nodeId === attrId);
    const baseVal = traceNumeric(defNodes.find(n => n.kind === 'read' && n.nodeId === readId));
    const items = [
      ...(baseVal ? [leafNode(`${id}:base`, baseLabel, baseVal, 'percent', '+')] : []),
      ...effectChildren(attr?.id ?? fallbackId, traceById, id, 'percent', ctx, actorBuild),
    ];
    if (eff == null || (eff === 0 && !items.length)) return undefined;
    return {
      id,
      label,
      kind: 'sum',
      tone: 'defense',
      value: 1 - eff,
      format: 'multiplier',
      operator: '×',
      badge: raw != null && raw > eff + 1e-9
        ? `${label.replace('系数', '')}合计 ${formatPercent(raw)}，上限 ${capText}`
        : undefined,
      children: [
        leafNode(`${id}:one`, '基础', 1, 'percent'),
        ...items.map(c => ({ ...c, operator: '−' as const })),
      ],
    };
  };

  const denominator: FormulaNode[] = [
    levelSum('def:den:own', '角色等级 + 100', 'def:den:charLevel', '角色等级', 'def:den:ownConst', charLevel, 'white'),
    levelSum(
      'def:den:enemy',
      '目标等级 + 100',
      'def:enemyLevel',
      '目标等级',
      'def:den:enemyConst',
      enemyLevel,
      'flat',
      '+',
    ),
  ];
  const redNode = factorNode(
    'def:red',
    '减防系数',
    'target.defenseReduction',
    'defenseReduction',
    '怪物减防设置',
    reductionNode?.id,
    rawRed,
    effRed,
    '90%',
  );
  const ignNode = factorNode(
    'def:ign',
    '无视防御系数',
    'attribute.defenseIgnore',
    'defenseIgnore',
    '基础无视防御',
    ignoreNode?.id,
    rawIgn,
    effIgn,
    '100%',
  );
  if (redNode) denominator.push({ ...redNode, id: 'def:reduction' });
  if (ignNode) denominator.push({ ...ignNode, id: 'def:ignore' });
  const badgeParts = [
    rawRed != null && effRed != null && rawRed > effRed + 1e-9 ? '减防上限 90%' : '',
    rawIgn != null && effIgn != null && rawIgn > effIgn + 1e-9 ? '无视防御上限 100%' : '',
  ].filter(Boolean);
  return {
    id: 'defense',
    label: '防御区',
    kind: 'fraction',
    tone: 'defense',
    value: defValue,
    format: 'multiplier',
    operator: '×',
    badge: badgeParts.length ? badgeParts.join('、') : undefined,
    numerator: [
      levelSum('def:num:own', '角色等级 + 100', 'def:charLevel', '角色等级', 'def:num:const', charLevel, 'white'),
    ],
    denominator,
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
  const terms = effectiveTerms.length
    ? effectiveTerms
    : findScalingTermsFromTrace(skillBaseId, traceById, dependencies).filter(t => t.contribution !== 0);
  if (!terms.length) return [];
  const branchNodes = dependencies(skillBaseId, true);

  const buildRatioNode = (
    term: DamageResult['scaling'][number],
    index: number,
    op: '×' | '+',
    label?: string,
  ): FormulaNode => {
    const countLabel = term.count ? (inputNames[term.count.input] ?? '计入数量') : undefined;
    const resolvedLabel = label ?? (term.count ? `${countLabel}加成倍率` : `${realStatLabel(term.stat as StatKey)}倍率`);
    if (term.count) {
      const ratioValue = term.count.value != null && term.multiplier != null
        ? term.multiplier * term.count.value
        : term.multiplier;
      return {
        id: `scaling:ratio:${index}`,
        label: resolvedLabel,
        kind: 'product',
        tone: 'percent',
        value: ratioValue,
        format: 'percent',
        operator: op,
        children: [
          leafNode(`scaling:ratio:${index}:unit`, '单层倍率', term.multiplier, 'percent'),
          leafNode(`scaling:ratio:${index}:count`, countLabel!, term.count.value, 'number', '×'),
        ],
      };
    }
    return leafNode(`scaling:ratio:${index}`, resolvedLabel, term.multiplier, 'percent', op, 'percent');
  };

  const statNode = (stat: StatKey, attrVal: number | null, id: string): FormulaNode => ({
    ...buildStatBreakdown(
      { stat, ...panelContext(ctx, actorBuild), totalOverride: attrVal },
      trace,
      findAttributeInBranch(branchNodes, 'attribute.' + stat, attrVal)?.id,
    ),
    id,
  });

  if (terms.length === 1) {
    return [
      statNode(terms[0].stat as StatKey, terms[0].attribute, 'scaling:attr:0'),
      buildRatioNode(terms[0], 0, '×', `${realStatLabel(terms[0].stat as StatKey)}倍率`),
    ];
  }
  const { stat: firstStat, attribute: firstAttr } = terms[0];
  const allSameStat = terms.every(
    t => t.stat === firstStat
      && (
        (t.attribute === null && firstAttr === null)
        || (t.attribute !== null && firstAttr !== null && Math.abs(t.attribute - firstAttr) <= 1e-6)
      ),
  );
  if (allSameStat) {
    const ratioChildren = terms.map((term, i) => {
      const countName = term.count ? inputNames[term.count.input] : undefined;
      const ratioLabel = term.count
        ? (countName && countName.length <= 4 ? `${countName}倍率` : '附加倍率')
        : (i === 0 ? '基础倍率' : '附加倍率');
      return buildRatioNode(term, i, '+', ratioLabel);
    });
    const combinedRatioValue = ratioChildren.every(n => n.value !== null)
      ? ratioChildren.reduce((s, n) => s + (n.value ?? 0), 0)
      : null;
    return [
      statNode(firstStat as StatKey, firstAttr, 'scaling:attr:0'),
      {
        id: 'scaling:ratio:combined',
        label: `${realStatLabel(firstStat as StatKey)}倍率`,
        kind: 'sum',
        tone: 'percent',
        value: combinedRatioValue,
        format: 'percent',
        operator: '×',
        children: ratioChildren,
      },
    ];
  }
  return terms.map((term, i) => ({
    id: `scaling:term:${i}`,
    label: `${realStatLabel(term.stat)}倍率段`,
    source: term.count
      ? `${formatCompactValue(term.multiplier, 'percent')} × ${formatCompactValue(term.count.value, 'number')}`
      : formatCompactValue(term.multiplier, 'percent'),
    kind: 'product',
    tone: 'percent',
    value: term.contribution,
    format: 'number',
    operator: '+',
    children: [
      statNode(term.stat as StatKey, term.attribute, `scaling:attr:${i}`),
      buildRatioNode(term, i, '×', `${realStatLabel(term.stat as StatKey)}倍率`),
    ],
  }));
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
  const pCtx = panelContext(ctx, actorBuild);
  for (const attrId of attrIds) {
    if (!attrId) continue;
    const attrNode = traceById.get(attrId);
    const val = traceNumeric(attrNode);
    if (val != null) total *= val;
    const direct = effectChildren(attrId, traceById, id, 'multiplier', ctx, actorBuild, '×');
    if (direct.length) {
      children.push(...direct);
    } else if (attrNode && attrNode.kind !== 'attribute' && attrNode.dependencies.length > 0) {
      const sub = extractEffectFormulaChildren(attrNode, traceById, pCtx, 'multiplier');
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
