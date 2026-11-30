import { definitionKey, type Build, type CalculationTraceNode, type DamageRequest, type DamageResult, type EvaluatedValue, type Project, type StatKey } from '@leyline/schema';
import { buffDisplayName, buffTargetLabel, type CalculatorBuff } from './calculator-buffs';
import { damageNumber, formatCompactValue, formatPercent, type FormulaNode, type FormulaState, type FormulaTone } from './formula-tree';
import { buildStatBreakdown, collectDirectEffects, effectNodesToFormulaNodes, extractEffectFormulaChildren, traceNumeric } from './panel-breakdown';
import { damageFamilyLabel, realElementLabel, realStatLabel } from './workbench-labels';

export { damageNumber };

/** Current-format files can carry support notes written by earlier catalog revisions. */
export function calculatorSupportText(message: string) {
  return message.replace(/(?:尚|仍)?待(?:核实|核验|确认)/g, '尚无验证结论').replaceAll('需补充条件', '缺少计算所需的输入');
}
export const critNames = { noncritical: '非暴击', critical: '暴击', expected: '期望' };
export const reactionNames = { none: '无反应', vaporize: '蒸发', melt: '融化', aggravate: '超激化', spread: '蔓激化' };

const numeric = (entry?: EvaluatedValue | CalculationTraceNode) =>
  entry?.state === 'known' && entry.value?.kind === 'quantity' ? entry.value.value : null;

type Row = [string, string];

function buffRow(source: CalculatorBuff | undefined, modifierId: string, value: number | null, unit?: string): Row | undefined {
  const modifier = source?.modifiers.find(entry => entry.id === modifierId);
  if (!source || !modifier) return;
  const label = buffDisplayName(source);
  const name = (source.source === label ? label : source.source + ' / ' + label) + ' ' + buffTargetLabel(modifier.target);
  const target = modifier.target.replace(/^attribute\./, '');
  const isMultiplier = target.endsWith('baseMultiplier') || target.endsWith('elevationFactor')
    || target === 'lohenWillGainMultiplier' || target === 'incomingPoiseDamageMultiplier';
  if (target === 'aimChargeInstant' && value === 1) return [name, '本次免蓄力'];
  if (target === 'aimChargeTimeReductionPerEnergy' && value != null) return [name, damageNumber(value / 1000) + ' 秒/点'];
  if (target === 'confirmedSkillCooldownResetMs' && value != null) return [name, damageNumber(value / 1000) + ' 秒（重置后 0 秒）'];
  if (target === 'confirmedSkillChargesRestored' && value != null) return [name, damageNumber(value) + ' 次'];
  if (unit === 'milliseconds' && value != null) return [name, damageNumber(value / 1000) + ' 秒'];
  const formatted = isMultiplier && value != null ? '× ' + damageNumber(value)
    : unit === 'scalar' && !['actorEndureDelta', 'lohenWillLimit'].includes(target) ? formatPercent(value) : damageNumber(value);
  return [name, formatted];
}

export function calculatorBuffReadouts(real: DamageResult | undefined, buffs: readonly CalculatorBuff[]) {
  const sources = new Map(buffs.map(buff => [buff.id, buff]));
  const bySource = new Map<string, Row[]>();
  for (const entry of real?.panel.effectValues ?? []) {
    const row = buffRow(sources.get(entry.instanceId), entry.modifierId, entry.value, entry.unit);
    if (!row) continue;
    const rows = bySource.get(entry.instanceId);
    if (rows) rows.push(row);
    else bySource.set(entry.instanceId, [row]);
  }
  return bySource;
}

export function calculatorBuffValues(real: DamageResult, buffs: readonly CalculatorBuff[]): Row[] {
  return [...calculatorBuffReadouts(real, buffs).values()].flat();
}

function traceReader(nodes: readonly CalculationTraceNode[]) {
  const trace = new Map(nodes.map(node => [node.id, node]));
  const branches = new Map<string, CalculationTraceNode[]>();
  const directBranches = new Map<string, CalculationTraceNode[]>();
  return function dependencies(start?: string, stopAtEffects = false) {
    if (!start) return [];
    const cache = stopAtEffects ? directBranches : branches;
    const cached = cache.get(start);
    if (cached) return cached;
    const pending = [start], visited = new Set<string>(), collected: CalculationTraceNode[] = [];
    while (pending.length) {
      const id = pending.pop()!;
      if (visited.has(id)) continue;
      visited.add(id);
      const node = trace.get(id);
      if (!node) continue;
      collected.push(node);
      if (!stopAtEffects || node.kind !== 'effect') pending.push(...node.dependencies);
    }
    cache.set(start, collected);
    return collected;
  };
}

interface TreeContext {
  real: DamageResult;
  expected?: DamageResult;
  damage: DamageRequest;
  buffs: readonly CalculatorBuff[];
  guaranteedCrit: boolean;
  buildsByActorId: Map<string, Build>;
  defaultBuild?: Build;
  actors?: Project['candidate']['actors'];
}

function findAttributeInBranch(nodes: readonly CalculationTraceNode[], attrId: string, expectedValue?: number | null): CalculationTraceNode | undefined {
  const matches = nodes.filter(node => node.kind === 'attribute' && node.nodeId === attrId);
  if (!matches.length) return undefined;
  if (matches.length === 1 || expectedValue == null) return matches[0];
  return matches.find(node => {
    const value = traceNumeric(node);
    return value != null && Math.abs(value - expectedValue) < 1e-6;
  }) ?? matches[0];
}

function findScalingTermsFromTrace(
  skillBaseId: string | undefined,
  traceById: ReadonlyMap<string, CalculationTraceNode>,
  dependencies: (start?: string, stopAtEffects?: boolean) => CalculationTraceNode[],
): DamageResult['scaling'] {
  if (!skillBaseId) return [];
  const startNode = traceById.get(skillBaseId);
  const startNodes = dependencies(skillBaseId, true);
  // Handle product.damage wrapping scaled-damage (e.g. Nefer)
  const productNode = startNodes.find(node => node.definition.id === 'product.damage');
  const basisCall = productNode ? startNodes.find(node => node.nodeId === 'basis' && definitionKey(node.definition) === definitionKey(productNode.definition)) : undefined;
  const searchId = basisCall?.dependencies[0] ?? startNode?.id;
  const branchNodes = dependencies(searchId, true);
  const attr = branchNodes.find(node => node.kind === 'attribute' && node.nodeId.startsWith('attribute.'));
  const ratio = branchNodes.find(node => node.nodeId === 'ratio' && node.kind === 'read');
  const contrib = branchNodes.find(node => node.nodeId === '$term0.scaled' || node.nodeId === '$term0.value');
  if (!attr) return [];
  const stat = attr.nodeId.slice('attribute.'.length) as DamageResult['scaling'][number]['stat'];
  return [{
    stat,
    parameter: ratio?.nodeId ?? 'ratio',
    attribute: traceNumeric(attr),
    multiplier: traceNumeric(ratio),
    contribution: traceNumeric(contrib) ?? traceNumeric(traceById.get(searchId ?? '')),
  }];
}

function buildMasteryFractionNode(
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

function buildResistanceNode(
  resTraceId: string | undefined,
  resValue: number | null,
  traceById: ReadonlyMap<string, CalculationTraceNode>,
  dependencies: (start?: string, stopAtEffects?: boolean) => CalculationTraceNode[],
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

function buildDefenseNode(
  defTraceId: string | undefined,
  defValue: number | null,
  traceById: ReadonlyMap<string, CalculationTraceNode>,
  dependencies: (start?: string, stopAtEffects?: boolean) => CalculationTraceNode[],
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

function buildCritNode(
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

function buildScalingChildren(
  skillBaseId: string | undefined,
  scalingTerms: DamageResult['scaling'],
  trace: readonly CalculationTraceNode[],
  traceById: ReadonlyMap<string, CalculationTraceNode>,
  dependencies: (start?: string, stopAtEffects?: boolean) => CalculationTraceNode[],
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

function buildAuthorityNode(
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

function buildOrdinaryTree(
  output: NonNullable<DamageResult['structured']>['outputs'][number],
  stages: Map<string, EvaluatedValue>,
  rootNodes: Map<string, CalculationTraceNode>,
  trace: readonly CalculationTraceNode[],
  traceById: ReadonlyMap<string, CalculationTraceNode>,
  dependencies: (start?: string, stopAtEffects?: boolean) => CalculationTraceNode[],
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

function buildReactionHitL1Factors(options: {
  family: string;
  origin: 'direct' | 'individual';
  prefixId: string;
  rootNodes: Map<string, CalculationTraceNode>;
  stages: Map<string, EvaluatedValue>;
  trace: readonly CalculationTraceNode[];
  traceById: ReadonlyMap<string, CalculationTraceNode>;
  dependencies: (start?: string, stopAtEffects?: boolean) => CalculationTraceNode[];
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

function buildBoundAggregateTree(
  output: NonNullable<DamageResult['structured']>['outputs'][number],
  trace: readonly CalculationTraceNode[],
  traceById: ReadonlyMap<string, CalculationTraceNode>,
  dependencies: (start?: string, stopAtEffects?: boolean) => CalculationTraceNode[],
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
    sourceDeps: (start?: string, stopAtEffects?: boolean) => CalculationTraceNode[],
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

function buildTransformativeTree(
  output: NonNullable<DamageResult['structured']>['outputs'][number],
  stages: Map<string, EvaluatedValue>,
  rootNodes: Map<string, CalculationTraceNode>,
  trace: readonly CalculationTraceNode[],
  traceById: ReadonlyMap<string, CalculationTraceNode>,
  dependencies: (start?: string, stopAtEffects?: boolean) => CalculationTraceNode[],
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

export interface BuildDamageFormulaTreeOptions {
  real: DamageResult;
  expected?: DamageResult;
  damage: DamageRequest;
  buffs: readonly CalculatorBuff[];
  guaranteedCrit?: boolean;
  build?: Build;
  actors?: Project['candidate']['actors'];
}

export function buildDamageFormulaTree(options: BuildDamageFormulaTreeOptions): FormulaNode | null {
  const { real, expected, damage, buffs, guaranteedCrit = false, build, actors } = options;
  const result = real.structured;
  const output = (damage.hit.hitId
    ? result?.outputs.find(entry => entry.outputId === damage.hit.hitId)
    : result?.outputs[0]) ?? (result?.outputs.length === 1 ? result.outputs[0] : undefined);
  if (!result || !output) return null;

  const buildsByActorId = new Map<string, Build>();
  for (const actor of actors ?? []) if (actor.build) buildsByActorId.set(actor.id, actor.build);
  if (build && output.actorId && !buildsByActorId.has(output.actorId)) buildsByActorId.set(output.actorId, build);
  const actorBuild = (output.actorId ? buildsByActorId.get(output.actorId) : undefined) ?? build;

  const ctx: TreeContext = { real, expected, damage, buffs, guaranteedCrit, buildsByActorId, defaultBuild: build, actors };
  const trace = result.trace;
  const traceById = new Map(trace.map(node => [node.id, node]));
  const dependencies = traceReader(trace);
  const stages = new Map(output.stages.map(stage => [stage.id, stage.value]));
  const rootKey = definitionKey(output.computation.definition);
  const rootNodes = new Map<string, CalculationTraceNode>();
  for (const node of trace) if (definitionKey(node.definition) === rootKey) rootNodes.set(node.nodeId, node);

  const withExpectedRoot = (tree: FormulaNode | null): FormulaNode | null => {
    if (!tree || ctx.guaranteedCrit) return tree;
    const expectedOutput = (damage.hit.hitId
      ? expected?.structured?.outputs.find(entry => entry.outputId === damage.hit.hitId)
      : expected?.structured?.outputs[0]) ?? (expected?.structured?.outputs.length === 1 ? expected.structured.outputs[0] : undefined);
    const expRootVal = numeric(expectedOutput?.value);
    if (expRootVal != null && (tree.value == null || Math.abs(expRootVal - tree.value) > 1e-6)) {
      return {
        ...tree,
        value: expRootVal,
      };
    }
    return tree;
  };

  if (output.computation.kind === 'bound-aggregate') {
    return withExpectedRoot(buildBoundAggregateTree(output, trace, traceById, dependencies, ctx));
  }
  if (output.family === 'transformative') {
    return withExpectedRoot(buildTransformativeTree(output, stages, rootNodes, trace, traceById, dependencies, ctx, actorBuild));
  }
  if (stages.has('skill-base')) {
    return withExpectedRoot(buildOrdinaryTree(output, stages, rootNodes, trace, traceById, dependencies, ctx, actorBuild));
  }
  if (stages.has('reaction-base')) {
    const factors = buildReactionHitL1Factors({
      family: output.family,
      origin: 'direct',
      prefixId: 'direct',
      rootNodes,
      stages,
      trace,
      traceById,
      dependencies,
      ctx,
      actorBuild,
      outputId: output.outputId,
    });
    return withExpectedRoot({
      id: `root:${output.family}`,
      label: damageFamilyLabel(output.family),
      kind: 'product',
      value: numeric(output.value),
      format: 'number',
      children: factors,
    });
  }
  if (output.family === 'resistance-only') {
    const basisNode = rootNodes.get('basis');
    const rateNode = rootNodes.get('rate');
    const scaling = buildScalingChildren(basisNode?.id, real.scaling, trace, traceById, dependencies, ctx, actorBuild);
    const isMultiTerm = scaling.length > 0 && scaling.every(c => c.id.startsWith('scaling:term:'));
    return withExpectedRoot({
      id: 'root:resistance-only',
      label: '抗性伤害',
      kind: 'product',
      value: numeric(output.value),
      format: 'number',
      children: [
        {
          id: 'res-only:base',
          label: '基础伤害',
          kind: isMultiTerm ? 'sum' : 'product',
          tone: 'base',
          value: traceNumeric(basisNode),
          format: 'number',
          children: scaling,
        },
        buildResistanceNode(rateNode?.id, traceNumeric(rateNode), traceById, dependencies, ctx, actorBuild),
      ],
    });
  }
  return null;
}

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
