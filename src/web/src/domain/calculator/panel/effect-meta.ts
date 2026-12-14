import { grantedBuildEffects, grantedGleamEffects, grantedResonances } from '@leyline/engine';
import type { ArtifactItem, Build, CalculationBinding, CalculationTraceNode, EffectDefinition } from '@leyline/schema';
import { buffFactNames, buffShortName, buffTargetLabel } from '../buffs/labels';
import type { BuffEntity, CalculatorBuff } from '../buffs/types';
import { realElementLabel, realStatLabels } from '../../shared/workbench-labels';

export const artifactSlotLabels: Record<ArtifactItem['slot'], string> = {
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
  'reaction.superconduct.physical-resistance': { name: '超导减物抗', source: '超导' },
  'reaction.stellar-conduct.polar-field': { name: '极星辉域', source: '星超导' },
  'reaction.stellar-conduct.polar-field-bonus': { name: '极星辉域', source: '星超导' },
  'reaction.stellar-conduct.polar-field-coefficient': { name: '极星辉域', source: '星超导' },
  'reaction.stellar-conduct.physical-resistance': { name: '极星辉域', source: '星超导' },
};

export type EffectMeta = { name: string; source: string; target?: string };

export interface TraceLabelContext {
  effectNode?: CalculationTraceNode;
  build?: Build;
  buildsByActorId?: ReadonlyMap<string, Build>;
  buffs?: readonly CalculatorBuff[];
}

interface BuildEffectCatalog {
  meta: Map<string, EffectMeta>;
  grants: Map<string, { entity: BuffEntity; effect: EffectDefinition }>;
  facts: Map<string, string>;
}

const buildEffectCache = new WeakMap<Build, BuildEffectCatalog>();

function cleanFactLabel(raw: string): string {
  return raw.replace(/（[^）]*）/g, '').trim();
}

function isTechnicalIdentifier(label: string): boolean {
  return /^[A-Za-z0-9_$.:-]+$/.test(label.trim());
}

const runtimeNodeLabels: Record<string, string> = {
  constellation: '命座等级',
  refinement: '武器精炼等级',
  level: '角色等级',
  ascension: '突破阶段',
  friendship: '好感等级',
  'team-count': '队伍人数',
  constant: '基础值',
};

function buildEffectCatalog(build: Build): BuildEffectCatalog {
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
    const target = grant.effect.target.kind === 'attribute' ? grant.effect.target.attribute.id : grant.effect.target.port;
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
  const resonances = grantedResonances([{ id: 'owner', build }]);
  for (const grant of resonances?.grants ?? []) {
    meta.set(grant.effect.identity.id, { name: grant.resonance ?? grant.effect.identity.id, source: '元素共鸣' });
    grants.set(grant.effect.identity.id, { entity: grant.entity, effect: grant.effect });
  }
  const gleam = grantedGleamEffects([{ id: 'owner', build }]);
  for (const list of gleam.values()) {
    for (const grant of list) {
      meta.set(grant.effect.identity.id, { name: grant.gleam ?? grant.effect.identity.id, source: '月兆' });
      grants.set(grant.effect.identity.id, { entity: grant.entity, effect: grant.effect });
    }
  }
  const catalog: BuildEffectCatalog = { meta, grants, facts };
  buildEffectCache.set(build, catalog);
  return catalog;
}

function buildEffectIndex(build: Build): Map<string, EffectMeta> {
  return buildEffectCatalog(build).meta;
}

/** Extract a finite quantity numeric value from a calculation trace node when known. */
export function traceNumeric(node?: CalculationTraceNode): number | null {
  return node?.state === 'known' && node.value?.kind === 'quantity' ? node.value.value : null;
}

/** Resolve human-readable effect name, source entity, and target stat metadata for a trace node. */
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
    const name = buffShortName(byModifier);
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

function attributeLabel(rawId: string): string {
  const raw = rawId.replace(/^attribute\./, '');
  if (raw.startsWith('target.resistance.')) return realElementLabel(raw.split('.')[2]) + '抗性';
  if (raw === 'whiteAttack') return '基础攻击力';
  if (raw === 'whiteHp') return '基础生命值';
  if (raw === 'whiteDefense') return '基础防御力';
  return realStatLabels[raw] ?? buffTargetLabel(raw);
}

function unitFallbackLabel(node: CalculationTraceNode): string {
  const unit = node.value?.kind === 'quantity' ? node.value.unit : undefined;
  if (!unit) return '计算基数';
  if (unit === 'count') return '计入层数';
  if (unit === 'scalar') return '换算基数';
  if (unit === 'energy') return '元素能量';
  if (unit === 'milliseconds') return '持续时间';
  if (unit === 'stamina') return '体力值';
  const stat = realStatLabels[unit];
  if (stat) return stat;
  const target = buffTargetLabel(unit);
  return isTechnicalIdentifier(target) ? '计算基数' : target;
}

function lookupFactLabel(key: string, context?: TraceLabelContext): string | undefined {
  const ownerBuild = (context?.effectNode?.context?.actorId
    ? context.buildsByActorId?.get(context.effectNode.context.actorId)
    : undefined) ?? context?.build;
  if (ownerBuild) {
    const label = buildEffectCatalog(ownerBuild).facts.get(key);
    if (label) return label;
  }
  if (context?.buffs) {
    for (const buff of context.buffs) {
      const field = buff.fields.find(entry => entry.key === key && entry.label);
      if (field?.label) return cleanFactLabel(field.label);
    }
  }
  if (context?.buildsByActorId) {
    for (const b of context.buildsByActorId.values()) {
      const label = buildEffectCatalog(b).facts.get(key);
      if (label) return label;
    }
  }
  if (Object.hasOwn(buffFactNames, key)) return cleanFactLabel(buffFactNames[key]);
  return undefined;
}

function resolveKnownKeyLabel(key: string, context?: TraceLabelContext): string | undefined {
  if (key.startsWith('attribute.') || key.startsWith('target.resistance.')) {
    const label = attributeLabel(key);
    if (!isTechnicalIdentifier(label)) return label;
  }
  const fact = lookupFactLabel(key, context);
  if (fact) return fact;
  if (Object.hasOwn(realStatLabels, key)) return realStatLabels[key];
  if (Object.hasOwn(runtimeNodeLabels, key)) return runtimeNodeLabels[key];
  return undefined;
}

function describeBindingLabel(
  binding: CalculationBinding,
  entity: BuffEntity | undefined,
  context?: TraceLabelContext,
): string | undefined {
  if (binding.kind === 'attribute' || binding.kind === 'enemy') return attributeLabel(binding.key.id);
  if (binding.kind === 'team-attribute') {
    return '队伍' + (binding.aggregate === 'max' ? '最高' : '总') + attributeLabel(binding.key.id);
  }
  if (binding.kind === 'fact') {
    const fromEntity = entity?.metadata.facts?.[binding.key]?.label;
    return (fromEntity ? cleanFactLabel(fromEntity) : undefined) ?? lookupFactLabel(binding.key, context);
  }
  if (binding.kind === 'team-count') {
    if (binding.elements === 'owner') return (binding.match === 'include' ? '同元素' : '异元素') + '队员人数';
    return (binding.match === 'exclude' ? '非' : '')
      + binding.elements.map(realElementLabel).join('、')
      + (binding.distinctElements ? '元素种数' : '元素队员人数');
  }
  if (binding.kind === 'team-region') {
    return (binding.match === 'exclude' ? '非' : '') + binding.region + '队员人数';
  }
  if (binding.kind === 'actor-state') return runtimeNodeLabels[binding.property];
  if (binding.kind === 'refinement-parameter') return '精炼基准值';
  if (binding.kind === 'talent-parameter') return '技能参数';
  if (binding.kind === 'formula') {
    const labels: string[] = [];
    for (const input of Object.values(binding.inputs)) {
      if (input.kind === 'constant') continue;
      const subLabel = describeBindingLabel(input, entity, context);
      if (subLabel && !labels.includes(subLabel)) labels.push(subLabel);
    }
    if (labels.length === 1) {
      if (binding.output === 'excess') return `${labels[0]}超出部分`;
      if (binding.output === 'factor') return `${labels[0]}换算系数`;
      return labels[0];
    }
    if (binding.output === 'factor') return '换算系数';
    if (binding.output === 'excess') return '超出部分';
  }
  return undefined;
}

function resolveEffectInputBinding(
  context: TraceLabelContext | undefined,
  paramKey: string,
): { binding: CalculationBinding; entity: BuffEntity } | undefined {
  const effectNode = context?.effectNode;
  if (!effectNode) return undefined;
  const candidateBuilds: Build[] = [];
  const ownerBuild = (effectNode.context?.actorId
    ? context?.buildsByActorId?.get(effectNode.context.actorId)
    : undefined) ?? context?.build;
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
  context: TraceLabelContext | undefined,
  visited: Set<string>,
): string | undefined {
  if (visited.has(node.id)) return undefined;
  visited.add(node.id);
  if (node.kind === 'attribute') return attributeLabel(node.nodeId);
  if (node.kind === 'capture') {
    const dep = node.dependencies[0] ? traceById.get(node.dependencies[0]) : undefined;
    return dep ? resolveTraceLabel(dep, traceById, context, visited) : undefined;
  }
  if (node.kind === 'read') {
    const dep = node.dependencies.length === 1 ? traceById.get(node.dependencies[0]) : undefined;
    if (dep?.kind === 'attribute' || dep?.kind === 'capture') {
      const fromAttr = resolveTraceLabel(dep, traceById, context, visited);
      if (fromAttr) return fromAttr;
    }
    const bound = resolveEffectInputBinding(context, node.nodeId);
    if (bound) {
      const fromBinding = describeBindingLabel(bound.binding, bound.entity, context);
      if (fromBinding) return fromBinding;
    }
    if (dep) {
      const fromDep = resolveTraceLabel(dep, traceById, context, visited);
      if (fromDep) return fromDep;
    }
    return resolveKnownKeyLabel(node.nodeId, context);
  }
  const direct = resolveKnownKeyLabel(node.nodeId, context);
  if (direct) return direct;
  if (node.dependencies.length > 0) {
    const found: string[] = [];
    for (const depId of node.dependencies) {
      const dep = traceById.get(depId);
      if (!dep || dep.kind === 'effect') continue;
      if (dep.nodeId.startsWith('$') && dep.dependencies.length === 0) continue;
      const label = resolveTraceLabel(dep, traceById, context, visited);
      if (label && !isTechnicalIdentifier(label) && !found.includes(label)) found.push(label);
    }
    if (found.length === 1) return found[0];
  }
  return undefined;
}

/** Format the stat or fact display label associated with an attribute or fact read node. */
export function traceNodeStatLabel(
  node: CalculationTraceNode,
  traceById: ReadonlyMap<string, CalculationTraceNode>,
  context?: TraceLabelContext,
): string {
  const resolved = resolveTraceLabel(node, traceById, context, new Set());
  if (resolved && !isTechnicalIdentifier(resolved)) return resolved;
  return unitFallbackLabel(node);
}
