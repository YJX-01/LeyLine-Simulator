import { grantedBuildEffects, grantedGleamEffects, grantedResonances } from '@leyline/engine';
import type { ArtifactItem, Build, CalculationTraceNode } from '@leyline/schema';
import { buffFactNames, buffShortName, buffTargetLabel } from '../buffs/labels';
import type { CalculatorBuff } from '../buffs/types';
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
    const alias = grant.entity.metadata.calculator?.buffs?.[grant.effect.buff?.id ?? id]?.alias;
    const name = alias ?? grant.passive?.name ?? grant.constellation?.name ?? grant.talent?.name ?? source;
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

/** Format the stat or fact display label associated with an attribute or fact read node. */
export function traceNodeStatLabel(node: CalculationTraceNode, traceById: ReadonlyMap<string, CalculationTraceNode>): string {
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
