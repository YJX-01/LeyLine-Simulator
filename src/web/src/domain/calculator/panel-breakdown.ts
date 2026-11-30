import { computeBuildStaticBreakdown, grantedBuildEffects, grantedGleamEffects, grantedResonances } from '@leyline/engine';
import { definitionKey, type ArtifactItem, type AttributePanel, type Build, type CalculationTraceNode, type PanelStaticBreakdown, type StatKey } from '@leyline/schema';
import { accountStatLabels } from '../account/account-real';
import { buffDisplayName, buffFactNames, buffTargetLabel, type CalculatorBuff } from './buffs';
import { formatFormulaValue, type FormulaFormat, type FormulaNode } from '../shared/formula-tree';
import { realElementLabel, realStatLabels } from '../shared/workbench-labels';

export const artifactSlotLabels: Record<ArtifactItem['slot'], string> = {
  flower: '生之花',
  plume: '死之羽',
  sands: '时之沙',
  goblet: '空之杯',
  circlet: '理之冠',
};

const slotOrder: Record<ArtifactItem['slot'], number> = {
  flower: 0,
  plume: 1,
  sands: 2,
  goblet: 3,
  circlet: 4,
};

const builtinEffectNames: Record<string, { name: string; source: string }> = {
  'resonance.pyro': { name: '热诚之火', source: '元素共鸣' },
  'resonance.hydro': { name: '愈疗之水', source: '元素共鸣' },
  'resonance.cryo': { name: '粉碎之冰', source: '元素共鸣' },
  'resonance.dendro': { name: '蔓生之草', source: '元素共鸣' },
  'resonance.dendro.first': { name: '蔓生之草', source: '元素共鸣' },
  'resonance.dendro.second': { name: '蔓生之草', source: '元素共鸣' },
  'resonance.geo': { name: '坚定之岩', source: '元素共鸣' },
  'resonance.anemo': { name: '迅捷之风', source: '元素共鸣' },
  'resonance.electro': { name: '强能之雷', source: '元素共鸣' },
  'reaction.stellar-conduct.polar-field-bonus': { name: '极星辉域', source: '星超导' },
  'reaction.stellar-conduct.physical-resistance': { name: '极星辉域', source: '星超导' },
};

type EffectMeta = { name: string; source: string; target?: string };
const buildEffectCache = new WeakMap<Build, Map<string, EffectMeta>>();

function buildEffectIndex(build: Build): Map<string, EffectMeta> {
  const cached = buildEffectCache.get(build);
  if (cached) return cached;
  const map = new Map<string, EffectMeta>();
  const characterName = build.character.identity.name;
  for (const grant of grantedBuildEffects(build)) {
    const id = grant.effect.identity.id;
    const target = grant.effect.target.kind === 'attribute' ? grant.effect.target.attribute.id : grant.effect.target.port;
    const entityName = grant.entity.kind === 'character-definition' ? grant.entity.identity.name : grant.entity.name;
    const source = grant.set
      ? `${entityName} ${grant.set.pieces}件套`
      : grant.entity.kind === 'weapon-definition'
        ? entityName
        : characterName;
    const name = grant.passive?.name ?? grant.constellation?.name ?? grant.talent?.name ?? source;
    map.set(id, { name, source, target });
    if (grant.effect.buff) map.set(grant.effect.buff.id, { name, source, target });
  }
  const resonances = grantedResonances([{ id: 'owner', build }]);
  for (const grant of resonances?.grants ?? []) {
    map.set(grant.effect.identity.id, { name: grant.resonance ?? grant.effect.identity.id, source: '元素共鸣' });
  }
  const gleam = grantedGleamEffects([{ id: 'owner', build }]);
  for (const grants of gleam.values()) {
    for (const grant of grants) {
      map.set(grant.effect.identity.id, { name: grant.gleam ?? grant.effect.identity.id, source: '月兆' });
    }
  }
  buildEffectCache.set(build, map);
  return map;
}

export function traceNumeric(node?: CalculationTraceNode): number | null {
  return node?.state === 'known' && node.value?.kind === 'quantity' ? node.value.value : null;
}

export function resolveEffectMeta(
  node: CalculationTraceNode,
  buffs?: readonly CalculatorBuff[],
  build?: Build,
  buildsByActorId?: ReadonlyMap<string, Build>,
): EffectMeta {
  const instanceId = node.context?.effectInstanceId;
  const byInstance = instanceId ? buffs?.find(buff => buff.id === instanceId) : undefined;
  const byModifier = byInstance ?? buffs?.find(buff =>
    buff.modifiers.some(modifier => modifier.id === node.nodeId)
    && (!node.context?.actorId || buff.ownerId === node.context.actorId),
  );
  if (byModifier) {
    const modifier = byModifier.modifiers.find(entry => entry.id === node.nodeId);
    const target = modifier?.target;
    const name = buffDisplayName(byModifier);
    return { name, source: byModifier.source, target };
  }
  const ownerBuild = (node.context?.actorId ? buildsByActorId?.get(node.context.actorId) : undefined) ?? build;
  if (ownerBuild) {
    const hit = buildEffectIndex(ownerBuild).get(node.definition.id) ?? buildEffectIndex(ownerBuild).get(node.nodeId);
    if (hit) return hit;
  }
  const builtin = builtinEffectNames[node.definition.id] ?? builtinEffectNames[node.nodeId];
  if (builtin) return builtin;
  return { name: node.definition.id, source: node.context?.actorId ?? '' };
}

function traceNodeStatLabel(node: CalculationTraceNode, traceById: ReadonlyMap<string, CalculationTraceNode>): string {
  if (node.kind === 'attribute') {
    const raw = node.nodeId.replace(/^attribute\./, '');
    if (raw.startsWith('target.resistance.')) return realElementLabel(raw.split('.')[2]) + '抗性';
    if (raw === 'whiteAttack') return '基础攻击力';
    if (raw === 'whiteHp') return '基础生命值';
    if (raw === 'whiteDefense') return '基础防御力';
    return realStatLabels[raw] ?? buffTargetLabel(raw);
  }
  if (node.kind === 'read') {
    const dep = node.dependencies.length === 1 ? traceById.get(node.dependencies[0]) : undefined;
    if (dep?.kind === 'attribute') return traceNodeStatLabel(dep, traceById);
    return buffFactNames[node.nodeId] ?? realStatLabels[node.nodeId] ?? node.nodeId;
  }
  return node.nodeId;
}

export function extractEffectFormulaChildren(
  effectNode: CalculationTraceNode,
  traceById: ReadonlyMap<string, CalculationTraceNode>,
  options: {
    format?: FormulaFormat;
    panel?: AttributePanel;
    build?: Build;
    buffs?: readonly CalculatorBuff[];
    buildsByActorId?: ReadonlyMap<string, Build>;
    visitedStats?: ReadonlySet<string>;
  } = {},
): { children: FormulaNode[]; badge?: string } {
  const rootDep = effectNode.dependencies[0] ? traceById.get(effectNode.dependencies[0]) : undefined;
  if (!rootDep) return { children: [] };
  const targetDefKey = definitionKey(rootDep.definition);
  if (targetDefKey === definitionKey(effectNode.definition)) return { children: [] };

  const subgraph: CalculationTraceNode[] = [];
  const seen = new Set<string>();
  const stack = [rootDep.id];
  while (stack.length) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const current = traceById.get(id);
    if (!current || definitionKey(current.definition) !== targetDefKey) continue;
    subgraph.push(current);
    for (const depId of current.dependencies) stack.push(depId);
  }
  const byNodeId = new Map<string, CalculationTraceNode>();
  for (const item of subgraph) if (!byNodeId.has(item.nodeId)) byNodeId.set(item.nodeId, item);

  const outputFormat = options.format ?? (rootDep.value?.kind === 'quantity' && rootDep.value.unit === 'scalar' ? 'percent' : 'number');
  const visitedStats = options.visitedStats ?? new Set<string>();

  const makeBasisNode = (readNode: CalculationTraceNode | undefined, idSuffix: string): FormulaNode | undefined => {
    if (!readNode) return undefined;
    const val = traceNumeric(readNode);
    const depAttr = readNode.dependencies.map(id => traceById.get(id)).find(n => n?.kind === 'attribute');
    const label = traceNodeStatLabel(depAttr ?? readNode, traceById);
    const rawKey = depAttr?.nodeId.replace(/^attribute\./, '');
    const whiteMap: Record<string, 'hp' | 'attack' | 'defense'> = { whiteHp: 'hp', whiteAttack: 'attack', whiteDefense: 'defense' };
    if (depAttr && rawKey && whiteMap[rawKey] && !visitedStats.has(rawKey) && (options.build || options.panel?.staticBreakdown)) {
      const nextVisited = new Set(visitedStats);
      nextVisited.add(rawKey);
      const statTree = buildStatBreakdown({
        stat: whiteMap[rawKey],
        panel: options.panel,
        build: options.build,
        buffs: options.buffs,
        buildsByActorId: options.buildsByActorId,
        hitTrace: [...traceById.values()],
        hitTraceId: depAttr.id,
        totalOverride: val,
        visitedStats: nextVisited,
      });
      const whiteNode = statTree.children?.find(c => c.id.endsWith(':white'))
        ?? statTree.children?.[0]?.children?.find(c => c.id.endsWith(':white'));
      if (whiteNode) return { ...whiteNode, id: `${effectNode.id}:${idSuffix}`, label };
    }
    const statKey = rawKey && Object.hasOwn(accountStatLabels, rawKey) ? rawKey as StatKey : undefined;
    const canDrillStat = Boolean(
      statKey
      && !visitedStats.has(statKey)
      && (options.build || options.panel?.staticBreakdown),
    );
    if (canDrillStat && depAttr && statKey) {
      const nextVisited = new Set(visitedStats);
      nextVisited.add(statKey);
      const breakdown = buildStatBreakdown({
        stat: statKey,
        panel: options.panel,
        build: options.build,
        buffs: options.buffs,
        buildsByActorId: options.buildsByActorId,
        hitTrace: [...traceById.values()],
        hitTraceId: depAttr.id,
        totalOverride: val,
        visitedStats: nextVisited,
      });
      return {
        ...breakdown,
        id: `${effectNode.id}:${idSuffix}`,
        label,
      };
    }
    return {
      id: `${effectNode.id}:${idSuffix}`,
      label,
      kind: 'leaf',
      value: val,
      format: readNode.value?.kind === 'quantity' && readNode.value.unit === 'scalar' ? 'percent' : 'number',
    };
  };

  // Detect stat-product: basis * rate
  if (byNodeId.has('basis') && byNodeId.has('rate') && byNodeId.has('$product')) {
    const basisNode = makeBasisNode(byNodeId.get('basis'), 'basis');
    const rateNode = byNodeId.get('rate');
    const rateVal = traceNumeric(rateNode);
    if (basisNode && rateVal != null) {
      const rateFormat: FormulaFormat = rateNode?.value?.kind === 'quantity' && rateNode.value.unit === 'scalar' ? 'percent' : 'number';
      return {
        children: [
          basisNode,
          { id: `${effectNode.id}:rate`, label: '转化倍率', kind: 'leaf', value: rateVal, format: rateFormat, operator: '×' },
        ],
      };
    }
  }

  // Detect linear-bonus / bounded-stat-bonus: input excess * rate + offset (capped)
  if (byNodeId.has('$rate') || byNodeId.has('$rate0')) {
    const inputNode = byNodeId.get('basis') ?? byNodeId.get('input') ?? subgraph.find(n => n.kind === 'read' && n.nodeId !== 'cap' && n.nodeId !== 'rate');
    const thresholdVal = traceNumeric(byNodeId.get('$threshold'));
    const rateVal = traceNumeric(byNodeId.get('$rate') ?? byNodeId.get('$rate0'));
    const offsetVal = traceNumeric(byNodeId.get('$offset'));
    const capVal = traceNumeric(byNodeId.get('$cap') ?? byNodeId.get('$cap0') ?? byNodeId.get('$dynamicCap'));
    const scaledVal = traceNumeric(byNodeId.get('$scaled') ?? byNodeId.get('$uncapped0'));
    const basisNode = makeBasisNode(inputNode, 'input');
    const hasThreshold = thresholdVal != null && thresholdVal !== 0;
    const needsParens = Boolean(basisNode && hasThreshold && rateVal != null);
    const children: FormulaNode[] = [];
    if (offsetVal != null && offsetVal !== 0 && outputFormat === 'multiplier') {
      children.push({ id: `${effectNode.id}:offset`, label: '基础', kind: 'leaf', value: offsetVal, format: 'number' });
    }
    if (basisNode) {
      children.push({
        ...basisNode,
        ...(children.length > 0 ? { operator: '+' as const } : {}),
        ...(needsParens ? { openParen: true } : {}),
      });
    }
    if (hasThreshold) {
      children.push({
        id: `${effectNode.id}:threshold`,
        label: '起算阈值',
        kind: 'leaf',
        value: thresholdVal,
        format: basisNode?.format ?? 'number',
        operator: '−',
        ...(needsParens ? { closeParen: true } : {}),
      });
    }
    if (rateVal != null) {
      const isScalarRatio = outputFormat === 'percent' || outputFormat === 'multiplier';
      const isPerHundred = rateVal > 0 && rateVal < 0.01 && isScalarRatio;
      children.push({
        id: `${effectNode.id}:rate`,
        label: isPerHundred ? '每点转化比例' : '系数',
        kind: 'leaf',
        value: rateVal,
        format: isScalarRatio ? 'percent' : 'number',
        operator: '×',
      });
    }
    if (offsetVal != null && offsetVal !== 0 && outputFormat !== 'multiplier') {
      children.push({ id: `${effectNode.id}:offset`, label: '基础保底', kind: 'leaf', value: offsetVal, format: outputFormat, operator: '+' });
    }
    const capped = capVal != null && scaledVal != null && (scaledVal + (offsetVal ?? 0)) > capVal + 1e-9;
    const badge = capped ? `已达上限 ${formatFormulaValue(capVal, outputFormat)}` : capVal != null ? `上限 ${formatFormulaValue(capVal, outputFormat)}` : undefined;
    if (children.length) {
      return {
        children,
        badge,
      };
    }
  }

  // Detect capped-conversion: max(0, basis - threshold) / per * rate, capped
  if (byNodeId.has('$units') && byNodeId.has('$divisor')) {
    const basisNode = makeBasisNode(byNodeId.get('basis'), 'basis');
    const thresholdVal = traceNumeric(byNodeId.get('$threshold'));
    const divisorVal = traceNumeric(byNodeId.get('$divisor'));
    const rateVal = traceNumeric(byNodeId.get('rate'));
    const capVal = traceNumeric(byNodeId.get('cap'));
    const scaledVal = traceNumeric(byNodeId.get('$scaled'));
    const hasThreshold = thresholdVal != null && thresholdVal !== 0;
    const needsParens = Boolean(basisNode && hasThreshold && ((divisorVal != null && divisorVal !== 1) || rateVal != null));
    const children: FormulaNode[] = [];
    if (basisNode) children.push({ ...basisNode, ...(needsParens ? { openParen: true } : {}) });
    if (hasThreshold) {
      children.push({
        id: `${effectNode.id}:threshold`,
        label: '起算阈值',
        kind: 'leaf',
        value: thresholdVal,
        format: basisNode?.format ?? 'number',
        operator: '−',
        ...(needsParens ? { closeParen: true } : {}),
      });
    }
    if (divisorVal != null && divisorVal !== 1) {
      children.push({ id: `${effectNode.id}:divisor`, label: '计入步长', kind: 'leaf', value: divisorVal, format: basisNode?.format ?? 'number', operator: '/' });
    }
    if (rateVal != null) {
      children.push({ id: `${effectNode.id}:rate`, label: '每档增益', kind: 'leaf', value: rateVal, format: outputFormat, operator: '×' });
    }
    const capped = capVal != null && scaledVal != null && scaledVal > capVal + 1e-9;
    return {
      children,
      badge: capped ? `已达上限 ${formatFormulaValue(capVal, outputFormat)}` : capVal != null ? `上限 ${formatFormulaValue(capVal, outputFormat)}` : undefined,
    };
  }

  // Detect attribute-conversion: attribute * rate (+ optional conditional)
  if (byNodeId.has('attribute') && byNodeId.has('rate') && byNodeId.has('$base')) {
    const basisNode = makeBasisNode(byNodeId.get('attribute'), 'attribute');
    const rateVal = traceNumeric(byNodeId.get('rate'));
    const bonusVal = traceNumeric(byNodeId.get('$bonus'));
    const children: FormulaNode[] = [];
    if (basisNode) children.push(basisNode);
    if (rateVal != null) children.push({ id: `${effectNode.id}:rate`, label: '转化倍率', kind: 'leaf', value: rateVal, format: 'percent', operator: '×' });
    if (bonusVal != null && bonusVal !== 0) children.push({ id: `${effectNode.id}:conditional`, label: '额外转化加成', kind: 'leaf', value: bonusVal, format: outputFormat, operator: '+' });
    return { children };
  }

  // Detect count-coefficient lookup
  if (byNodeId.has('$coefficient') && byNodeId.has('count')) {
    const countNode = byNodeId.get('count')!;
    const countVal = traceNumeric(countNode);
    const label = traceNodeStatLabel(countNode, traceById);
    return {
      children: [{ id: `${effectNode.id}:count`, label, kind: 'leaf', value: countVal, format: 'integer' }],
    };
  }

  return { children: [] };
}

/** Collect direct effect nodes feeding an attribute node without crossing nested effect or child attribute boundaries. */
export function collectDirectEffects(
  rootId: string | undefined,
  traceById: ReadonlyMap<string, CalculationTraceNode>,
  options: { stopAtAttributes?: boolean } = {},
): CalculationTraceNode[] {
  if (!rootId) return [];
  const stopAtAttributes = options.stopAtAttributes ?? true;
  const collected: CalculationTraceNode[] = [];
  const seenNodes = new Set<string>();
  const seenEffects = new Set<string>();

  function visit(id: string, isRoot: boolean) {
    if (seenNodes.has(id)) return;
    seenNodes.add(id);
    const node = traceById.get(id);
    if (!node) return;
    if (!isRoot && stopAtAttributes && node.kind === 'attribute') return;
    if (node.kind === 'effect') {
      const key = `${node.context?.effectInstanceId ?? node.definition.id}:${node.nodeId}`;
      if (!seenEffects.has(key)) {
        seenEffects.add(key);
        collected.push(node);
      }
      return;
    }
    // For max-stacking wrapper nodes, only walk the winning branch so unchosen alternatives are not double-listed.
    if (node.kind === 'node' && node.dependencies.length > 1 && node.dependencies.every(depId => traceById.get(depId)?.kind === 'effect')) {
      const target = traceNumeric(node);
      const winner = node.dependencies.find(depId => traceNumeric(traceById.get(depId)) === target) ?? node.dependencies[0];
      visit(winner, false);
      return;
    }
    for (const depId of node.dependencies) visit(depId, false);
  }

  visit(rootId, true);
  return collected;
}

function findChildAttribute(
  rootId: string | undefined,
  attributeNodeId: string,
  traceById: ReadonlyMap<string, CalculationTraceNode>,
): CalculationTraceNode | undefined {
  if (!rootId) return undefined;
  const seen = new Set<string>();
  const pending = [rootId];
  while (pending.length) {
    const id = pending.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const node = traceById.get(id);
    if (!node) continue;
    if (node.kind === 'attribute' && node.nodeId === attributeNodeId) return node;
    if (node.kind === 'effect') continue;
    if (id !== rootId && node.kind === 'attribute') continue;
    pending.push(...node.dependencies);
  }
  return undefined;
}

export function effectNodesToFormulaNodes(
  effects: readonly CalculationTraceNode[],
  traceById: ReadonlyMap<string, CalculationTraceNode>,
  options: {
    format: FormulaFormat;
    operator?: '×' | '+';
    panel?: AttributePanel;
    build?: Build;
    buffs?: readonly CalculatorBuff[];
    buildsByActorId?: ReadonlyMap<string, Build>;
    visitedStats?: ReadonlySet<string>;
    idPrefix: string;
  },
): FormulaNode[] {
  const operator = options.operator ?? '+';
  const rows: FormulaNode[] = [];
  for (const node of effects) {
    const val = traceNumeric(node);
    if (val === 0) continue;
    if (operator === '×' && val === 1) continue;
    const meta = resolveEffectMeta(node, options.buffs, options.build, options.buildsByActorId);
    const sub = extractEffectFormulaChildren(node, traceById, {
      format: options.format,
      panel: options.panel,
      build: options.build,
      buffs: options.buffs,
      buildsByActorId: options.buildsByActorId,
      visitedStats: options.visitedStats,
    });
    rows.push({
      id: `${options.idPrefix}:${node.id}`,
      label: meta.name,
      source: meta.source && meta.source !== meta.name ? meta.source : undefined,
      kind: sub.children.length ? 'product' : 'leaf',
      tone: 'buff',
      value: val,
      format: options.format,
      operator,
      ...(sub.badge ? { badge: sub.badge } : {}),
      ...(sub.children.length ? { children: sub.children } : {}),
    });
  }
  return rows;
}

function buildArtifactGroupNode(
  artifacts: PanelStaticBreakdown['artifacts'],
  stat: StatKey,
  format: FormulaFormat,
  idPrefix: string,
): FormulaNode | undefined {
  const matching = artifacts
    .filter(piece => piece.stat === stat && piece.value !== 0)
    .sort((a, b) => slotOrder[a.slot] - slotOrder[b.slot] || (a.kind === 'main' ? -1 : 1));
  if (!matching.length) return undefined;
  const total = matching.reduce((sum, piece) => sum + piece.value, 0);
  const children: FormulaNode[] = matching.map((piece, index) => ({
    id: `${idPrefix}:${piece.slot}:${piece.kind}:${index}`,
    label: artifactSlotLabels[piece.slot],
    source: piece.kind === 'main' ? '主词条' : '副词条',
    kind: 'leaf',
    value: piece.value,
    format,
    operator: '+',
  }));
  return {
    id: `${idPrefix}:artifacts`,
    label: '圣遗物',
    source: `${matching.length} 个来源`,
    kind: 'sum',
    tone: 'artifact',
    value: total,
    format,
    operator: '+',
    children,
  };
}

export interface BuildStatBreakdownOptions {
  stat: StatKey;
  panel?: AttributePanel;
  build?: Build;
  buffs?: readonly CalculatorBuff[];
  buildsByActorId?: ReadonlyMap<string, Build>;
  hitTrace?: readonly CalculationTraceNode[];
  hitTraceId?: string;
  totalOverride?: number | null;
  visitedStats?: ReadonlySet<string>;
}

export function buildStatBreakdown(options: BuildStatBreakdownOptions): FormulaNode {
  const { stat, panel, build, buffs, buildsByActorId, hitTrace, hitTraceId, totalOverride } = options;
  const staticData = panel?.staticBreakdown ?? (build ? computeBuildStaticBreakdown(build) : undefined);
  const activeTrace = hitTraceId ? (hitTrace ?? panel?.panelTrace?.trace ?? []) : (panel?.panelTrace?.trace ?? []);
  const traceById = new Map(activeTrace.map(node => [node.id, node]));
  const rootTraceId = hitTraceId ?? panel?.panelTrace?.outputs[stat];
  const rootNode = rootTraceId ? traceById.get(rootTraceId) : undefined;
  const total = totalOverride ?? traceNumeric(rootNode) ?? panel?.stats[stat] ?? null;
  const visitedStats = options.visitedStats ?? new Set<string>([stat]);
  const statLabel = realStatLabels[stat] ?? stat;

  if (stat === 'hp' || stat === 'attack' || stat === 'defense') {
    const percentKey = (stat + 'Percent') as StatKey;
    const whiteAttrId = 'attribute.white' + stat[0].toUpperCase() + stat.slice(1);
    const percentAttrId = 'attribute.' + percentKey;
    const flatAttrId = 'attribute.flat' + stat[0].toUpperCase() + stat.slice(1);

    const isWhiteOnlyRoot = rootNode?.nodeId === whiteAttrId;
    const whiteNode = isWhiteOnlyRoot ? rootNode : findChildAttribute(rootTraceId, whiteAttrId, traceById);
    const percentNode = isWhiteOnlyRoot ? undefined : findChildAttribute(rootTraceId, percentAttrId, traceById);
    const flatNode = isWhiteOnlyRoot ? undefined : findChildAttribute(rootTraceId, flatAttrId, traceById);

    const directEffects = isWhiteOnlyRoot ? [] : collectDirectEffects(rootTraceId, traceById, { stopAtAttributes: true });
    const whiteEffects = collectDirectEffects(whiteNode?.id, traceById);
    const percentEffects = collectDirectEffects(percentNode?.id, traceById);
    const flatEffects = collectDirectEffects(flatNode?.id, traceById);

    const whiteChildren: FormulaNode[] = [];
    if (staticData) {
      const whiteData = staticData.white[stat];
      const charBase = whiteData.characterBase ?? 0;
      const charPromo = whiteData.promotion ?? 0;
      const charTotal = charBase + charPromo;
      if (charTotal !== 0) {
        const charSubChildren: FormulaNode[] = [];
        if (charBase) {
          charSubChildren.push({ id: `${stat}:white:char-base`, label: '角色等级基础', kind: 'leaf', value: charBase, format: 'number', operator: '+' });
        }
        if (charPromo) {
          charSubChildren.push({ id: `${stat}:white:char-promo`, label: '角色突破', kind: 'leaf', value: charPromo, format: 'number', operator: '+' });
        }
        whiteChildren.push({
          id: `${stat}:white:char`,
          label: '角色基础',
          kind: charSubChildren.length > 1 ? 'sum' : 'leaf',
          tone: 'base',
          value: charTotal,
          format: 'number',
          operator: '+',
          ...(charSubChildren.length > 1 ? { children: charSubChildren } : {}),
        });
      }
      if (stat === 'attack') {
        const atkWhite = whiteData as PanelStaticBreakdown['white']['attack'];
        const weapBase = atkWhite.weaponBase ?? 0;
        const weapPromo = atkWhite.weaponPromotion ?? 0;
        const weapTotal = weapBase + weapPromo;
        if (weapTotal !== 0) {
          const weapSubChildren: FormulaNode[] = [];
          if (weapBase) {
            weapSubChildren.push({
              id: `${stat}:white:weapon-base`,
              label: '武器等级基础',
              kind: 'leaf',
              value: weapBase,
              format: 'number',
              operator: '+',
            });
          }
          if (weapPromo) {
            weapSubChildren.push({
              id: `${stat}:white:weapon-promo`,
              label: '武器突破',
              kind: 'leaf',
              value: weapPromo,
              format: 'number',
              operator: '+',
            });
          }
          whiteChildren.push({
            id: `${stat}:white:weapon`,
            label: '武器基础',
            source: build?.weapon?.name,
            kind: weapSubChildren.length > 1 ? 'sum' : 'leaf',
            tone: 'authority',
            value: weapTotal,
            format: 'number',
            operator: '+',
            ...(weapSubChildren.length > 1 ? { children: weapSubChildren } : {}),
          });
        }
      }
    }
    whiteChildren.push(...effectNodesToFormulaNodes(whiteEffects, traceById, {
      format: 'number', panel, build, buffs, buildsByActorId, visitedStats, idPrefix: `${stat}:white`,
    }));
    const whiteStaticSum = whiteChildren.reduce((sum, node) => sum + (node.value ?? 0), 0);
    const whiteTotal = traceNumeric(whiteNode) ?? (whiteChildren.length ? whiteStaticSum : null);
    const resolvedWhiteChildren = whiteChildren.length === 1 && whiteChildren[0].children?.length
      ? whiteChildren[0].children
      : whiteChildren;

    const percentChildren: FormulaNode[] = [
      { id: `${stat}:percent:base`, label: '基础', kind: 'leaf', value: 1, format: 'percent', operator: '+' },
    ];
    if (staticData?.specialized?.stat === percentKey && staticData.specialized.value) {
      percentChildren.push({ id: `${stat}:percent:spec`, label: '角色突破', kind: 'leaf', value: staticData.specialized.value, format: 'percent', operator: '+' });
    }
    if (staticData?.weaponSubstat?.stat === percentKey && staticData.weaponSubstat.value) {
      percentChildren.push({
        id: `${stat}:percent:weapon`,
        label: '武器副属性',
        source: staticData.weaponSubstat.name,
        kind: 'leaf',
        value: staticData.weaponSubstat.value,
        format: 'percent',
        operator: '+',
      });
    }
    if (staticData) {
      const artifactPercent = buildArtifactGroupNode(staticData.artifacts, percentKey, 'percent', `${stat}:percent`);
      if (artifactPercent) percentChildren.push(artifactPercent);
    }
    percentChildren.push(...effectNodesToFormulaNodes(percentEffects, traceById, {
      format: 'percent', panel, build, buffs, buildsByActorId, visitedStats, idPrefix: `${stat}:percent`,
    }));
    const percentRaw = traceNumeric(percentNode) ?? percentChildren.slice(1).reduce((sum, node) => sum + (node.value ?? 0), 0);
    const percentFactor = 1 + percentRaw;

    const flatChildren: FormulaNode[] = [];
    if (staticData) {
      const artifactFlat = buildArtifactGroupNode(staticData.artifacts, stat, 'number', `${stat}:flat`);
      if (artifactFlat) flatChildren.push(artifactFlat);
    }
    flatChildren.push(
      ...effectNodesToFormulaNodes(flatEffects, traceById, {
        format: 'number', panel, build, buffs, buildsByActorId, visitedStats, idPrefix: `${stat}:flat`,
      }),
      ...effectNodesToFormulaNodes(directEffects, traceById, {
        format: 'number', panel, build, buffs, buildsByActorId, visitedStats, idPrefix: `${stat}:direct`,
      }),
    );
    const directSum = directEffects.reduce((sum, node) => sum + (traceNumeric(node) ?? 0), 0);
    const flatBase = traceNumeric(flatNode) ?? (staticData ? staticData.artifacts.filter(p => p.stat === stat).reduce((s, p) => s + p.value, 0) : 0);
    const flatTotal = flatBase + directSum;

    const scaledValue = whiteTotal != null ? whiteTotal * percentFactor : null;
    const expectedTotal = scaledValue != null ? scaledValue + flatTotal : total;
    if (total != null && expectedTotal != null && Math.abs(total - expectedTotal) > 1e-4) {
      flatChildren.push({ id: `${stat}:delta`, label: '其他加成', kind: 'leaf', value: total - expectedTotal, format: 'number', operator: '+' });
    }
    const finalFlat = total != null && scaledValue != null ? total - scaledValue : flatTotal;

    const whiteFormulaNode: FormulaNode = {
      id: `${stat}:white`,
      label: '基础白值',
      kind: 'sum',
      tone: 'white',
      value: whiteTotal,
      format: 'number',
      children: resolvedWhiteChildren,
    };
    const percentFormulaNode: FormulaNode = {
      id: `${stat}:percent-factor`,
      label: '百分比加成',
      kind: 'sum',
      tone: 'percent',
      value: percentFactor,
      format: 'multiplier',
      operator: '×',
      children: percentChildren,
    };
    const flatFormulaNode: FormulaNode = {
      id: `${stat}:flat`,
      label: '固定值加成',
      kind: 'sum',
      tone: 'flat',
      value: finalFlat,
      format: 'number',
      operator: '+',
      children: flatChildren,
    };

    const hasFlat = Math.abs(finalFlat) > 1e-6 || flatChildren.length > 0;
    const rootChildren = hasFlat
      ? [whiteFormulaNode, percentFormulaNode, flatFormulaNode]
      : [whiteFormulaNode, percentFormulaNode];

    return {
      id: `stat:${stat}`,
      label: statLabel,
      statKey: stat,
      kind: hasFlat ? 'sum' : 'product',
      tone: 'stat',
      value: total,
      format: 'number',
      children: rootChildren,
    };
  }

  // Flat-additive stats (EM, CR, CD, ER, Elemental/Physical Bonus, Healing Bonus)
  const format: FormulaFormat = stat === 'elementalMastery' ? 'number' : 'percent';
  const children: FormulaNode[] = [];
  if (staticData) {
    const baseVal = stat === 'critRate' ? staticData.characterBase.critRate
      : stat === 'critDamage' ? staticData.characterBase.critDamage
        : stat === 'energyRecharge' ? staticData.characterBase.energyRecharge
          : stat === 'elementalMastery' ? staticData.characterBase.elementalMastery
            : 0;
    if (baseVal) {
      children.push({ id: `${stat}:base`, label: '角色基础', kind: 'leaf', value: baseVal, format, operator: '+' });
    }
    if (staticData.specialized?.stat === stat && staticData.specialized.value) {
      children.push({ id: `${stat}:spec`, label: '角色突破', kind: 'leaf', value: staticData.specialized.value, format, operator: '+' });
    }
    if (staticData.weaponSubstat?.stat === stat && staticData.weaponSubstat.value) {
      children.push({
        id: `${stat}:weapon`,
        label: '武器副属性',
        source: staticData.weaponSubstat.name,
        kind: 'leaf',
        value: staticData.weaponSubstat.value,
        format,
        operator: '+',
      });
    }
    const artifactGroup = buildArtifactGroupNode(staticData.artifacts, stat, format, stat);
    if (artifactGroup) children.push(artifactGroup);
  }
  const effects = collectDirectEffects(rootTraceId, traceById);
  children.push(...effectNodesToFormulaNodes(effects, traceById, {
    format, panel, build, buffs, buildsByActorId, visitedStats, idPrefix: stat,
  }));
  const sum = children.reduce((acc, child) => acc + (child.value ?? 0), 0);
  if (total != null && Math.abs(total - sum) > 1e-6) {
    children.push({ id: `${stat}:other`, label: children.length ? '其他加成' : '面板值', kind: 'leaf', value: total - sum, format, operator: '+' });
  }
  return {
    id: `stat:${stat}`,
    label: statLabel,
    statKey: stat,
    kind: 'sum',
    tone: 'stat',
    value: total,
    format,
    children,
  };
}
