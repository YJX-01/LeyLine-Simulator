import {
  grantedBuildEffects,
  grantedGleamEffects,
  grantedResonances,
  type BuffEntity,
} from '@leyline/engine';
import type {
  ArtifactItem,
  AttributePanel,
  Build,
  CalculationBinding,
  CalculationTraceNode,
  EffectDefinition,
  Element,
  PanelStaticBreakdown,
  StatKey,
} from '@leyline/schema';
import type { FormulaFormat, FormulaNode } from '../../../shared/lib/formula-tree';
import { realElementLabel, realStatLabels } from '../../../shared/lib/workbench-labels';
import { buffFactNames, buffShortName, buffTargetLabel, type CalculatorBuff } from '../buffs';

type EffectMeta = { name: string; source: string; target?: string };
type BuiltinEffectMeta = {
  name: string;
  detailName?: string;
  source: string;
  category: CalculatorBuff['category'];
  tone: Exclude<Element, 'physical'> | 'neutral';
};

export type PanelBreakdownContext = {
  panel?: AttributePanel;
  build?: Build;
  buffs?: readonly CalculatorBuff[];
  buildsByActorId?: ReadonlyMap<string, Build>;
};

export type BuildStatBreakdownOptions = {
  stat: StatKey;
  panel?: AttributePanel;
  build?: Build;
  buffs?: readonly CalculatorBuff[];
  buildsByActorId?: ReadonlyMap<string, Build>;
  totalOverride?: number | null;
};

const artifactSlotLabels: Record<ArtifactItem['slot'], string> = {
  flower: '生之花',
  plume: '死之羽',
  sands: '时之沙',
  goblet: '空之杯',
  circlet: '理之冠',
};

export const slotOrder: Record<ArtifactItem['slot'], number> = {
  flower: 0,
  plume: 1,
  sands: 2,
  goblet: 3,
  circlet: 4,
};

const BUILTIN_EFFECT_META: Readonly<Record<string, BuiltinEffectMeta>> = {
  'resonance.pyro': { name: '热诚之火', source: '元素共鸣', category: 'resonance', tone: 'pyro' },
  'resonance.hydro': { name: '愈疗之水', source: '元素共鸣', category: 'resonance', tone: 'hydro' },
  'resonance.cryo': { name: '粉碎之冰', source: '元素共鸣', category: 'resonance', tone: 'cryo' },
  'resonance.dendro': { name: '蔓生之草', source: '元素共鸣', category: 'resonance', tone: 'dendro' },
  'resonance.dendro.first': {
    name: '蔓生之草',
    detailName: '蔓生之草（激化/绽放）',
    source: '元素共鸣',
    category: 'resonance',
    tone: 'dendro',
  },
  'resonance.dendro.second': {
    name: '蔓生之草',
    detailName: '蔓生之草（超激/超绽）',
    source: '元素共鸣',
    category: 'resonance',
    tone: 'dendro',
  },
  'resonance.geo': { name: '坚定之岩', source: '元素共鸣', category: 'resonance', tone: 'geo' },
  'resonance.geo.shield': { name: '坚定之岩', source: '元素共鸣', category: 'resonance', tone: 'geo' },
  'resonance.geo.damage': {
    name: '坚定之岩',
    detailName: '坚定之岩（护盾增伤）',
    source: '元素共鸣',
    category: 'resonance',
    tone: 'geo',
  },
  'resonance.geo.resistance': {
    name: '坚定之岩',
    detailName: '坚定之岩（减岩抗）',
    source: '元素共鸣',
    category: 'resonance',
    tone: 'geo',
  },
  'resonance.anemo': { name: '迅捷之风', source: '元素共鸣', category: 'resonance', tone: 'anemo' },
  'resonance.electro': { name: '强能之雷', source: '元素共鸣', category: 'resonance', tone: 'electro' },
  'resonance.protectiveCanopy': { name: '交织之护', source: '元素共鸣', category: 'resonance', tone: 'neutral' },
  'reaction.superconduct.physical-resistance': { name: '超导减物抗', source: '超导', category: 'scene', tone: 'cryo' },
  'reaction.stellar-conduct.polar-field': { name: '极星辉域', source: '星超导', category: 'scene', tone: 'cryo' },
  'reaction.stellar-conduct.polar-field-bonus': { name: '极星辉域', source: '星超导', category: 'scene', tone: 'cryo' },
  'reaction.stellar-conduct.polar-field-coefficient': { name: '极星辉域', source: '星超导', category: 'scene', tone: 'cryo' },
  'reaction.stellar-conduct.physical-resistance': { name: '极星辉域', source: '星超导', category: 'scene', tone: 'cryo' },
};

const RUNTIME_NODE_LABELS: Record<string, string> = {
  constellation: '命座等级',
  refinement: '武器精炼等级',
  level: '角色等级',
  ascension: '突破阶段',
  friendship: '好感等级',
  'team-count': '队伍人数',
  constant: '基础值',
};

const UNIT_FALLBACK_LABELS: Record<string, string> = {
  count: '计入层数',
  scalar: '换算基数',
  energy: '元素能量',
  milliseconds: '持续时间',
  stamina: '体力值',
};

const buildEffectCache = new WeakMap<Build, {
  meta: Map<string, EffectMeta>;
  grants: Map<string, { entity: BuffEntity; effect: EffectDefinition }>;
  facts: Map<string, string>;
}>();

const cleanFactLabel = (raw: string) => raw.replace(/（[^）]*）/g, '').trim();
const isTechnicalIdentifier = (label: string) => /^[A-Za-z0-9_$.:-]+$/.test(label.trim());

export function resolveBuiltinEffectMeta(id: string): BuiltinEffectMeta | undefined {
  return Object.hasOwn(BUILTIN_EFFECT_META, id) ? BUILTIN_EFFECT_META[id] : undefined;
}

function buildEffectCatalog(build: Build) {
  const cached = buildEffectCache.get(build);
  if (cached) return cached;
  const meta = new Map<string, EffectMeta>();
  const grants = new Map<string, { entity: BuffEntity; effect: EffectDefinition }>();
  const facts = new Map<string, string>();
  for (const entity of [build.character, build.weapon, ...build.sets]) {
    if (!entity?.metadata.facts) continue;
    for (const [key, decl] of Object.entries(entity.metadata.facts)) {
      if (decl.label && !facts.has(key)) facts.set(key, cleanFactLabel(decl.label));
    }
  }
  const characterName = build.character.identity.name;
  for (const grant of grantedBuildEffects(build)) {
    const id = grant.effect.identity.id;
    const target = grant.effect.target.kind === 'attribute'
      ? grant.effect.target.attribute.id
      : grant.effect.target.port;
    const entityName = grant.entity.kind === 'character-definition' ? grant.entity.identity.name : grant.entity.name;
    const source = grant.set
      ? `${entityName} ${grant.set.pieces}件套`
      : grant.entity.kind === 'weapon-definition'
        ? entityName
        : characterName;
    const alias = grant.entity.metadata.calculator?.buffs?.[grant.effect.buff?.id ?? id]?.alias;
    const name = alias ?? grant.passive?.name ?? grant.constellation?.name ?? grant.talent?.name ?? source;
    meta.set(id, { name, source, target });
    grants.set(id, { entity: grant.entity, effect: grant.effect });
    if (grant.effect.buff) {
      meta.set(grant.effect.buff.id, { name, source, target });
      if (!grants.has(grant.effect.buff.id)) grants.set(grant.effect.buff.id, { entity: grant.entity, effect: grant.effect });
    }
  }
  for (const grant of grantedResonances([{ id: 'owner', build }])?.grants ?? []) {
    meta.set(grant.effect.identity.id, { name: grant.resonance ?? grant.effect.identity.id, source: '元素共鸣' });
    grants.set(grant.effect.identity.id, { entity: grant.entity, effect: grant.effect });
  }
  for (const list of grantedGleamEffects([{ id: 'owner', build }]).values()) {
    for (const grant of list) {
      meta.set(grant.effect.identity.id, { name: grant.gleam ?? grant.effect.identity.id, source: '月兆' });
      grants.set(grant.effect.identity.id, { entity: grant.entity, effect: grant.effect });
    }
  }
  const catalog = { meta, grants, facts };
  buildEffectCache.set(build, catalog);
  return catalog;
}

export function traceNumeric(node?: CalculationTraceNode): number | null {
  return node?.state === 'known' && node.value?.kind === 'quantity' ? node.value.value : null;
}

export function resolveEffectMeta(node: CalculationTraceNode, context?: PanelBreakdownContext): EffectMeta {
  const { buffs, build, buildsByActorId } = context ?? {};
  const instanceId = node.context?.effectInstanceId;
  const byModifier = (instanceId ? buffs?.find(b => b.id === instanceId) : undefined)
    ?? buffs?.find(b => b.modifiers.some(m => m.id === node.nodeId) && (!node.context?.actorId || b.ownerId === node.context.actorId));
  if (byModifier) {
    return {
      name: buffShortName(byModifier),
      source: byModifier.source,
      target: byModifier.modifiers.find(e => e.id === node.nodeId)?.target,
    };
  }
  const ownerBuild = (node.context?.actorId ? buildsByActorId?.get(node.context.actorId) : undefined) ?? build;
  if (ownerBuild) {
    const catalog = buildEffectCatalog(ownerBuild);
    const hit = catalog.meta.get(node.definition.id) ?? catalog.meta.get(node.nodeId);
    if (hit) return hit;
  }
  const builtin = resolveBuiltinEffectMeta(node.definition.id) ?? resolveBuiltinEffectMeta(node.nodeId);
  return builtin
    ? { name: builtin.name, source: builtin.source }
    : { name: node.definition.id, source: node.context?.actorId ?? '' };
}

function attributeLabel(rawId: string): string {
  const raw = rawId.replace(/^attribute\./, '');
  if (raw.startsWith('target.resistance.')) return realElementLabel(raw.split('.')[2]) + '抗性';
  if (raw === 'whiteAttack') return '基础攻击力';
  if (raw === 'whiteHp') return '基础生命值';
  if (raw === 'whiteDefense') return '基础防御力';
  return realStatLabels[raw] ?? buffTargetLabel(raw);
}

function lookupFactLabel(key: string, context?: PanelBreakdownContext, effectNode?: CalculationTraceNode): string | undefined {
  const ownerBuild = (effectNode?.context?.actorId
    ? context?.buildsByActorId?.get(effectNode.context.actorId)
    : undefined) ?? context?.build;
  if (ownerBuild) {
    const label = buildEffectCatalog(ownerBuild).facts.get(key);
    if (label) return label;
  }
  for (const buff of context?.buffs ?? []) {
    const field = buff.controls.fields.find(entry => entry.key === key && entry.label);
    if (field?.label) return cleanFactLabel(field.label);
  }
  for (const b of context?.buildsByActorId?.values() ?? []) {
    const label = buildEffectCatalog(b).facts.get(key);
    if (label) return label;
  }
  return Object.hasOwn(buffFactNames, key) ? cleanFactLabel(buffFactNames[key]) : undefined;
}

function resolveKnownKeyLabel(key: string, context?: PanelBreakdownContext, effectNode?: CalculationTraceNode): string | undefined {
  if (key.startsWith('attribute.') || key.startsWith('target.resistance.')) {
    const label = attributeLabel(key);
    if (!isTechnicalIdentifier(label)) return label;
  }
  return lookupFactLabel(key, context, effectNode)
    ?? (Object.hasOwn(realStatLabels, key) ? realStatLabels[key] : undefined)
    ?? (Object.hasOwn(RUNTIME_NODE_LABELS, key) ? RUNTIME_NODE_LABELS[key] : undefined);
}

function describeBindingLabel(
  binding: CalculationBinding,
  entity: BuffEntity | undefined,
  context?: PanelBreakdownContext,
  effectNode?: CalculationTraceNode,
): string | undefined {
  switch (binding.kind) {
    case 'attribute':
    case 'enemy':
      return attributeLabel(binding.key.id);
    case 'team-attribute':
      return '队伍' + (binding.aggregate === 'max' ? '最高' : '总') + attributeLabel(binding.key.id);
    case 'fact': {
      const declared = entity?.metadata.facts?.[binding.key]?.label;
      return (declared ? cleanFactLabel(declared) : undefined) ?? lookupFactLabel(binding.key, context, effectNode);
    }
    case 'team-count': {
      if (binding.elements === 'owner') return (binding.match === 'include' ? '同元素' : '异元素') + '队员人数';
      const prefix = binding.match === 'exclude' ? '非' : '';
      return prefix + binding.elements.map(realElementLabel).join('、') + (binding.distinctElements ? '元素种数' : '元素队员人数');
    }
    case 'team-region':
      return (binding.match === 'exclude' ? '非' : '') + binding.region + '队员人数';
    case 'actor-state':
      return RUNTIME_NODE_LABELS[binding.property];
    case 'refinement-parameter':
      return '精炼基准值';
    case 'talent-parameter':
      return '技能参数';
    case 'formula': {
      const labels = [...new Set(
        Object.values(binding.inputs)
          .filter(i => i.kind !== 'constant')
          .map(i => describeBindingLabel(i, entity, context, effectNode))
          .filter((l): l is string => Boolean(l)),
      )];
      const suffix = binding.output === 'excess' ? '超出部分' : binding.output === 'factor' ? '换算系数' : '';
      return labels.length === 1 ? `${labels[0]}${suffix}` : (suffix || undefined);
    }
    default:
      return undefined;
  }
}

function resolveEffectInputBinding(
  context: PanelBreakdownContext | undefined,
  effectNode: CalculationTraceNode | undefined,
  paramKey: string,
): { binding: CalculationBinding; entity: BuffEntity } | undefined {
  if (!effectNode) return undefined;
  const candidateBuilds: Build[] = [];
  const ownerBuild = (effectNode.context?.actorId ? context?.buildsByActorId?.get(effectNode.context.actorId) : undefined) ?? context?.build;
  if (ownerBuild) candidateBuilds.push(ownerBuild);
  for (const b of context?.buildsByActorId?.values() ?? []) {
    if (!candidateBuilds.includes(b)) candidateBuilds.push(b);
  }
  for (const candidate of candidateBuilds) {
    const grants = buildEffectCatalog(candidate).grants;
    const hit = grants.get(effectNode.definition.id) ?? grants.get(effectNode.nodeId);
    if (hit?.effect.value.kind === 'formula' && Object.hasOwn(hit.effect.value.inputs, paramKey)) {
      return { binding: hit.effect.value.inputs[paramKey], entity: hit.entity };
    }
  }
  return undefined;
}

function resolveTraceLabel(
  node: CalculationTraceNode,
  traceById: ReadonlyMap<string, CalculationTraceNode>,
  context: PanelBreakdownContext | undefined,
  effectNode: CalculationTraceNode | undefined,
  visited: Set<string>,
): string | undefined {
  if (visited.has(node.id)) return undefined;
  visited.add(node.id);
  if (node.kind === 'attribute') return attributeLabel(node.nodeId);
  if (node.kind === 'capture') {
    const dep = node.dependencies[0] ? traceById.get(node.dependencies[0]) : undefined;
    return dep ? resolveTraceLabel(dep, traceById, context, effectNode, visited) : undefined;
  }
  if (node.kind === 'read') {
    const dep = node.dependencies.length === 1 ? traceById.get(node.dependencies[0]) : undefined;
    if (dep?.kind === 'attribute' || dep?.kind === 'capture') {
      const fromAttr = resolveTraceLabel(dep, traceById, context, effectNode, visited);
      if (fromAttr) return fromAttr;
    }
    const bound = resolveEffectInputBinding(context, effectNode, node.nodeId);
    if (bound) {
      const fromBinding = describeBindingLabel(bound.binding, bound.entity, context, effectNode);
      if (fromBinding) return fromBinding;
    }
    if (dep) {
      const fromDep = resolveTraceLabel(dep, traceById, context, effectNode, visited);
      if (fromDep) return fromDep;
    }
    return resolveKnownKeyLabel(node.nodeId, context, effectNode);
  }
  const direct = resolveKnownKeyLabel(node.nodeId, context, effectNode);
  if (direct) return direct;
  const found: string[] = [];
  for (const depId of node.dependencies) {
    const dep = traceById.get(depId);
    if (!dep || dep.kind === 'effect' || (dep.nodeId.startsWith('$') && dep.dependencies.length === 0)) continue;
    const label = resolveTraceLabel(dep, traceById, context, effectNode, visited);
    if (label && !isTechnicalIdentifier(label) && !found.includes(label)) found.push(label);
  }
  return found.length === 1 ? found[0] : undefined;
}

export function traceNodeStatLabel(
  node: CalculationTraceNode,
  traceById: ReadonlyMap<string, CalculationTraceNode>,
  context?: PanelBreakdownContext,
  effectNode?: CalculationTraceNode,
): string {
  const resolved = resolveTraceLabel(node, traceById, context, effectNode, new Set());
  if (resolved && !isTechnicalIdentifier(resolved)) return resolved;
  const unit = node.value?.kind === 'quantity' ? node.value.unit : undefined;
  if (!unit) return '计算基数';
  if (UNIT_FALLBACK_LABELS[unit]) return UNIT_FALLBACK_LABELS[unit];
  const target = realStatLabels[unit] ?? buffTargetLabel(unit);
  return isTechnicalIdentifier(target) ? '计算基数' : target;
}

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
  const visit = (id: string, isRoot: boolean) => {
    if (seenNodes.has(id)) return;
    seenNodes.add(id);
    const node = traceById.get(id);
    if (!node || (!isRoot && stopAtAttributes && node.kind === 'attribute')) return;
    if (node.kind === 'effect') {
      const key = `${node.context?.effectInstanceId ?? node.definition.id}:${node.nodeId}`;
      if (!seenEffects.has(key)) {
        seenEffects.add(key);
        collected.push(node);
      }
      return;
    }
    if (node.kind === 'node' && node.dependencies.length > 1 && node.dependencies.every(d => traceById.get(d)?.kind === 'effect')) {
      const target = traceNumeric(node);
      const winningDep = node.dependencies.find(d => traceNumeric(traceById.get(d)) === target) ?? node.dependencies[0];
      visit(winningDep, false);
      return;
    }
    for (const depId of node.dependencies) visit(depId, false);
  };
  visit(rootId, true);
  return collected;
}

export function findChildAttribute(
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
    if (node.kind === 'effect' || (id !== rootId && node.kind === 'attribute')) continue;
    pending.push(...node.dependencies);
  }
  return undefined;
}

export function buildArtifactGroupNode(
  artifacts: PanelStaticBreakdown['artifacts'],
  stat: StatKey,
  format: FormulaFormat,
  idPrefix: string,
): FormulaNode | undefined {
  const matching = artifacts
    .filter(p => p.stat === stat && p.value !== 0)
    .sort((a, b) => slotOrder[a.slot] - slotOrder[b.slot] || (a.kind === 'main' ? -1 : 1));
  if (!matching.length) return undefined;
  const resolvedFormat: FormulaFormat = format === 'number' ? 'raw' : format;
  return {
    id: `${idPrefix}:artifacts`,
    label: '圣遗物',
    source: `${matching.length} 个来源`,
    kind: 'sum',
    tone: 'artifact',
    value: matching.reduce((sum, piece) => sum + piece.value, 0),
    format: resolvedFormat,
    operator: '+',
    children: matching.map((piece, index) => ({
      id: `${idPrefix}:${piece.slot}:${piece.kind}:${index}`,
      label: artifactSlotLabels[piece.slot],
      source: piece.kind === 'main' ? '主词条' : '副词条',
      kind: 'leaf',
      value: piece.value,
      format: resolvedFormat,
      operator: '+',
    })),
  };
}
