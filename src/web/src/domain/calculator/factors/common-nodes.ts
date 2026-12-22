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
  if (!matches.length) return undefined;
  if (matches.length === 1 || expectedValue == null) return matches[0];
  const matched = matches.find(node => {
    const value = traceNumeric(node);
    return value != null && Math.abs(value - expectedValue) < 1e-6;
  });
  return matched ?? matches[0];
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
  return [{
    stat: attr.nodeId.slice('attribute.'.length) as DamageResult['scaling'][number]['stat'],
    parameter: ratio?.nodeId ?? 'ratio',
    attribute: traceNumeric(attr),
    multiplier: traceNumeric(ratio),
    contribution: traceNumeric(contrib) ?? traceNumeric(traceById.get(searchId ?? '')),
  }];
}

function buffRow(
  source: CalculatorBuff | undefined,
  modifierId: string,
  value: number | null,
  unit?: string,
): [string, string] | undefined {
  const modifier = source?.modifiers.find(entry => entry.id === modifierId);
  if (!source || !modifier) return;
  const label = buffShortName(source);
  const sourcePrefix = source.source === label ? label : source.source + ' / ' + label;
  const name = sourcePrefix + ' ' + buffTargetLabel(modifier.target);
  const target = modifier.target.replace(/^attribute\./, '');
  const isMultiplier = target.endsWith('baseMultiplier')
    || target.endsWith('elevationFactor')
    || target === 'lohenWillGainMultiplier'
    || target === 'incomingPoiseDamageMultiplier';
  if (target === 'aimChargeInstant' && value === 1) return [name, '本次免蓄力'];
  if (target === 'aimChargeTimeReductionPerEnergy' && value != null) {
    return [name, damageNumber(value / 1000) + ' 秒/点'];
  }
  if (target === 'confirmedSkillCooldownResetMs' && value != null) {
    return [name, damageNumber(value / 1000) + ' 秒（重置后 0 秒）'];
  }
  if (target === 'confirmedSkillChargesRestored' && value != null) {
    return [name, damageNumber(value) + ' 次'];
  }
  if (unit === 'milliseconds' && value != null) {
    return [name, damageNumber(value / 1000) + ' 秒'];
  }
  let formatted: string;
  if (isMultiplier && value != null) {
    formatted = '× ' + damageNumber(value);
  } else if (unit === 'scalar' && !['actorEndureDelta', 'lohenWillLimit'].includes(target)) {
    formatted = formatPercent(value);
  } else {
    formatted = damageNumber(value);
  }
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
    return {
      id: 'crit',
      label: '暴击区',
      kind: 'leaf',
      tone: 'crit',
      value: expValue ?? 1,
      format: 'multiplier',
      operator: '×',
    };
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

  const buildCritSubNode = (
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
      const children = effectNodesToFormulaNodes(directEffects, activeTraceById, {
        format: 'percent',
        panel: activePanel,
        build: actorBuild,
        buffs: ctx.buffs,
        buildsByActorId: ctx.buildsByActorId,
        idPrefix: id,
      });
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
    const statNode = buildStatBreakdown({
      stat,
      panel: activePanel,
      build: actorBuild,
      buffs: ctx.buffs,
      buildsByActorId: ctx.buildsByActorId,
      hitTrace: activeTrace,
      hitTraceId: attr?.id,
      totalOverride: totalVal,
    });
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
  const rateNode: FormulaNode = ctx.guaranteedCrit
    ? {
      id: 'crit:rate',
      label: '本击必定暴击',
      kind: 'leaf',
      value: 1,
      format: 'percent',
      operator: '+',
    }
    : buildCritSubNode(rateAttr, 'critRate', 'crit:rate', '暴击率', rate, rawRate, '+', rateBadge);
  const damageNode = buildCritSubNode(
    damageAttr,
    'critDamage',
    'crit:damage',
    '暴击伤害',
    critDamage,
    critDamage,
    '×',
  );

  if (!expNode && evaluatedMode === 'critical' && !ctx.guaranteedCrit) {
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
  const baseVal = traceNumeric(resNodes.find(node => node.kind === 'read' && node.nodeId.startsWith('resistance.')));
  const resChildren: FormulaNode[] = baseVal != null
    ? [{ id: 'res:base', label: '目标基础抗性', kind: 'leaf', value: baseVal, format: 'percent', operator: '+' }]
    : [];
  for (const effectNode of collectDirectEffects(resAttr?.id ?? resTraceId, traceById, { stopAtAttributes: false })) {
    const val = traceNumeric(effectNode);
    if (val === 0 || val == null) continue;
    const effectFormulaNodes = effectNodesToFormulaNodes([effectNode], traceById, {
      format: 'percent',
      operator: '+',
      panel: ctx.real.panel,
      build: actorBuild,
      buffs: ctx.buffs,
      buildsByActorId: ctx.buildsByActorId,
      idPrefix: 'res',
    });
    for (const item of effectFormulaNodes) {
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
      numerator: [
        { id: 'res:one', label: '基础', kind: 'leaf', value: 1, format: 'number' },
      ],
      denominator: [
        { id: 'res:den:one', label: '基础', kind: 'leaf', value: 1, format: 'number' },
        { id: 'res:den:four', label: '高抗系数', kind: 'leaf', value: 4, format: 'integer', operator: '+' },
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
        { id: 'res:one', label: '基础', kind: 'leaf', value: 1, format: 'number' },
        { ...targetResNode, operator: '−' },
        { id: 'res:half', label: '负抗折半', kind: 'leaf', value: 2, format: 'integer', operator: '/' },
      ]
      : [
        { id: 'res:one', label: '基础', kind: 'leaf', value: 1, format: 'number' },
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

  const collectDefItems = (
    attrId: string,
    readId: string,
    baseLabel: string,
    fallbackId: string | undefined,
    idPrefix: string,
  ): FormulaNode[] => {
    const attr = defNodes.find(n => n.kind === 'attribute' && n.nodeId === attrId);
    const baseVal = traceNumeric(defNodes.find(n => n.kind === 'read' && n.nodeId === readId));
    const directEffects = collectDirectEffects(attr?.id ?? fallbackId, traceById, { stopAtAttributes: false });
    return [
      ...(baseVal
        ? [{
          id: `${idPrefix}:base`,
          label: baseLabel,
          kind: 'leaf' as const,
          value: baseVal,
          format: 'percent' as const,
          operator: '+' as const,
        }]
        : []),
      ...effectNodesToFormulaNodes(directEffects, traceById, {
        format: 'percent',
        panel: ctx.real.panel,
        build: actorBuild,
        buffs: ctx.buffs,
        buildsByActorId: ctx.buildsByActorId,
        idPrefix,
      }),
    ];
  };

  const redChildren = collectDefItems(
    'target.defenseReduction',
    'defenseReduction',
    '怪物减防设置',
    reductionNode?.id,
    'def:red',
  );
  const ignChildren = collectDefItems(
    'attribute.defenseIgnore',
    'defenseIgnore',
    '基础无视防御',
    ignoreNode?.id,
    'def:ign',
  );

  const charTerm = charLevel != null ? charLevel + 100 : null;
  const enemyTerm = enemyLevel != null ? enemyLevel + 100 : null;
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
  if (effRed != null && (effRed !== 0 || redChildren.length)) {
    denominator.push({
      id: 'def:reduction',
      label: '减防系数',
      kind: 'sum',
      tone: 'defense',
      value: 1 - effRed,
      format: 'multiplier',
      operator: '×',
      badge: rawRed != null && rawRed > effRed + 1e-9 ? `减防合计 ${formatPercent(rawRed)}，上限 90%` : undefined,
      children: [
        { id: 'def:red:one', label: '基础', kind: 'leaf', value: 1, format: 'percent' },
        ...redChildren.map(c => ({ ...c, operator: '−' as const })),
      ],
    });
  }
  if (effIgn != null && (effIgn !== 0 || ignChildren.length)) {
    denominator.push({
      id: 'def:ignore',
      label: '无视防御系数',
      kind: 'sum',
      tone: 'defense',
      value: 1 - effIgn,
      format: 'multiplier',
      operator: '×',
      badge: rawIgn != null && rawIgn > effIgn + 1e-9 ? `无视防御合计 ${formatPercent(rawIgn)}，上限 100%` : undefined,
      children: [
        { id: 'def:ign:one', label: '基础', kind: 'leaf', value: 1, format: 'percent' },
        ...ignChildren.map(c => ({ ...c, operator: '−' as const })),
      ],
    });
  }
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
          {
            id: `scaling:ratio:${index}:unit`,
            label: '单层倍率',
            kind: 'leaf',
            value: term.multiplier,
            format: 'percent',
          },
          {
            id: `scaling:ratio:${index}:count`,
            label: countLabel!,
            kind: 'leaf',
            value: term.count.value,
            format: 'number',
            operator: '×',
          },
        ],
      };
    }
    return {
      id: `scaling:ratio:${index}`,
      label: resolvedLabel,
      kind: 'leaf',
      tone: 'percent',
      value: term.multiplier,
      format: 'percent',
      operator: op,
    };
  };

  const statNode = (stat: StatKey, attrVal: number | null, id: string): FormulaNode => ({
    ...buildStatBreakdown({
      stat,
      panel: ctx.real.panel,
      build: actorBuild,
      buffs: ctx.buffs,
      buildsByActorId: ctx.buildsByActorId,
      hitTrace: trace,
      hitTraceId: findAttributeInBranch(branchNodes, 'attribute.' + stat, attrVal)?.id,
      totalOverride: attrVal,
    }),
    id,
  });

  if (terms.length === 1) {
    return [
      statNode(terms[0].stat as StatKey, terms[0].attribute, 'scaling:attr:0'),
      buildRatioNode(terms[0], 0, '×', `${realStatLabel(terms[0].stat as StatKey)}倍率`),
    ];
  }
  const firstStat = terms[0].stat;
  const firstAttr = terms[0].attribute;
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
  for (const attrId of attrIds) {
    if (!attrId) continue;
    const attrNode = traceById.get(attrId);
    const val = traceNumeric(attrNode);
    if (val != null) total *= val;
    const directEffects = collectDirectEffects(attrId, traceById, { stopAtAttributes: false });
    if (directEffects.length) {
      children.push(
        ...effectNodesToFormulaNodes(directEffects, traceById, {
          format: 'multiplier',
          operator: '×',
          panel: ctx.real.panel,
          build: actorBuild,
          buffs: ctx.buffs,
          buildsByActorId: ctx.buildsByActorId,
          idPrefix: id,
        }),
      );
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
