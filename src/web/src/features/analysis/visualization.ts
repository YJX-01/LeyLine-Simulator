import {
  grantedBuildEffects,
  grantedGleamEffects,
  grantedResonances,
  parseEffectInstanceId,
  runDamageAnalysisWorkflow,
  type EffectAttributionTarget,
  type TraceEffectGroup,
} from '@leyline/engine';
import {
  definitionKey,
  type Build,
  type CalculationTraceNode,
  type DamageCalculatorDocument,
  type EffectDefinition,
  type Project,
} from '@leyline/schema';
import {
  buffDisplayName,
  buffOriginTone,
  type CalculatorBuff,
  type CardTone,
} from '../../domain/calculator';
import type {
  VisualizationAnalysisResult,
  VisualizationOptions,
  VisualizationTargetInput,
} from '../../domain/analysis/types';

type BuildGrant = ReturnType<typeof grantedBuildEffects>[number];

const BUILTIN_EFFECT_META: Readonly<Record<string, { label: string; source: string; category: CalculatorBuff['category']; tone: CardTone }>> = {
  'resonance.pyro': { label: '热诚之火', source: '元素共鸣', category: 'resonance', tone: 'pyro' },
  'resonance.hydro': { label: '愈疗之水', source: '元素共鸣', category: 'resonance', tone: 'hydro' },
  'resonance.cryo': { label: '粉碎之冰', source: '元素共鸣', category: 'resonance', tone: 'cryo' },
  'resonance.dendro': { label: '蔓生之草', source: '元素共鸣', category: 'resonance', tone: 'dendro' },
  'resonance.dendro.first': { label: '蔓生之草', source: '元素共鸣', category: 'resonance', tone: 'dendro' },
  'resonance.dendro.second': { label: '蔓生之草', source: '元素共鸣', category: 'resonance', tone: 'dendro' },
  'resonance.geo': { label: '坚定之岩', source: '元素共鸣', category: 'resonance', tone: 'geo' },
  'resonance.anemo': { label: '迅捷之风', source: '元素共鸣', category: 'resonance', tone: 'anemo' },
  'resonance.electro': { label: '强能之雷', source: '元素共鸣', category: 'resonance', tone: 'electro' },
  'reaction.superconduct.physical-resistance': { label: '超导减物抗', source: '超导', category: 'scene', tone: 'cryo' },
  'reaction.stellar-conduct.polar-field': { label: '极星辉域', source: '星超导', category: 'scene', tone: 'cryo' },
  'reaction.stellar-conduct.polar-field-bonus': { label: '极星辉域', source: '星超导', category: 'scene', tone: 'cryo' },
  'reaction.stellar-conduct.polar-field-coefficient': { label: '极星辉域', source: '星超导', category: 'scene', tone: 'cryo' },
  'reaction.stellar-conduct.physical-resistance': { label: '极星辉域', source: '星超导', category: 'scene', tone: 'cryo' },
};

const TALENT_ORIGIN_TAGS: Readonly<Record<Build['character']['talents'][number]['category'], string>> = {
  normal: '普攻',
  skill: '战技',
  burst: '爆发',
};

function resonanceElement(effectId: string): string | undefined {
  return /^resonance\.(pyro|hydro|cryo|dendro|geo|anemo|electro)\b/.exec(effectId)?.[1];
}

function resolveGrantAttributionMeta(
  grant: BuildGrant,
  characterName: string,
  nodeEffectId: string,
): Omit<EffectAttributionTarget, 'id' | 'instanceIds'> {
  const { entity, effect, resonance, gleam, scene, passive, constellation, talent, set } = grant;
  const buffKey = effect.buff?.id ?? effect.identity.id;
  const card = scene || resonance || gleam
    ? undefined
    : entity.metadata.calculator?.buffs?.[buffKey] ?? entity.metadata.calculator?.buffs?.[nodeEffectId];
  const effectName = (effect as EffectDefinition & { name?: string }).name;
  const source = scene ? '场景效果' : resonance ? '元素共鸣' : characterName;
  const name = scene?.name
    ?? resonance
    ?? gleam
    ?? passive?.name
    ?? constellation?.name
    ?? talent?.name
    ?? (entity.kind === 'character-definition' ? source : `${entity.name}${set ? ` ${set.pieces}件套` : ''}`);
  const category: CalculatorBuff['category'] = scene
    ? 'scene'
    : resonance
      ? 'resonance'
      : gleam
        ? 'gleam'
        : entity.kind === 'weapon-definition'
          ? 'weapon'
          : entity.kind === 'artifact-set-definition'
            ? 'artifact'
            : 'character';
  const originTag = scene
    ? '场景'
    : resonance
      ? '共鸣'
      : gleam
        ? '满辉'
        : entity.kind === 'weapon-definition'
          ? '武器'
          : entity.kind === 'artifact-set-definition' || set
            ? '圣遗物'
            : constellation
              ? '命座'
              : passive
                ? '天赋'
                : talent
                  ? TALENT_ORIGIN_TAGS[talent.category]
                  : undefined;
  const resElement = resonance ? resonanceElement(buffKey) : undefined;
  const icon: CalculatorBuff['icon'] | undefined = resElement ? { kind: 'elements', id: resElement } : undefined;
  return {
    label: buffDisplayName({ name, alias: card?.alias ?? effectName }),
    source,
    category,
    tone: buffOriginTone({ category, originTag, icon }),
  };
}

function buildGrantMetadataIndexes(project: Project) {
  const buildGrantIndex = new Map<string, Map<string, BuildGrant>>();
  for (const actor of project.candidate.actors) {
    if (!actor.build) continue;
    const map = new Map<string, BuildGrant>();
    for (const grant of grantedBuildEffects(actor.build)) {
      map.set(definitionKey(grant.effect.identity), grant);
      if (grant.effect.buff && !map.has(definitionKey(grant.effect.buff))) {
        map.set(definitionKey(grant.effect.buff), grant);
      }
    }
    buildGrantIndex.set(actor.id, map);
  }

  const resonanceGrants = new Map<string, BuildGrant>();
  const partyResonances = grantedResonances(project.candidate.actors);
  for (const grant of partyResonances?.grants ?? []) {
    resonanceGrants.set(definitionKey(grant.effect.identity), grant);
    if (grant.effect.buff && !resonanceGrants.has(definitionKey(grant.effect.buff))) {
      resonanceGrants.set(definitionKey(grant.effect.buff), grant);
    }
  }

  const gleamGrants = new Map<string, Map<string, BuildGrant>>();
  for (const [actorId, grants] of grantedGleamEffects(project.candidate.actors)) {
    const map = new Map<string, BuildGrant>();
    for (const grant of grants) {
      map.set(definitionKey(grant.effect.identity), grant);
      if (grant.effect.buff && !map.has(definitionKey(grant.effect.buff))) {
        map.set(definitionKey(grant.effect.buff), grant);
      }
    }
    gleamGrants.set(actorId, map);
  }

  return { buildGrantIndex, resonanceGrants, gleamGrants };
}

function resolveTraceEffectMeta(
  node: CalculationTraceNode,
  instanceId: string,
  project: Project,
  buildGrantIndex: ReadonlyMap<string, Map<string, BuildGrant>>,
  resonanceGrants: ReadonlyMap<string, BuildGrant>,
  gleamGrants: ReadonlyMap<string, Map<string, BuildGrant>>,
): Omit<EffectAttributionTarget, 'id' | 'instanceIds'> {
  const parsed = parseEffectInstanceId(instanceId);
  const ownerId = node.context?.actorId ?? parsed.ownerId;
  const actor = ownerId ? project.candidate.actors.find(entry => entry.id === ownerId) : undefined;
  const build = actor?.build;
  const characterName = build?.character.identity.name ?? actor?.name ?? '';
  const defKey = definitionKey(node.definition);
  const buffRefKey = parsed.buffId
    ? definitionKey({ namespace: parsed.namespace ?? node.definition.namespace, id: parsed.buffId })
    : undefined;

  if (ownerId) {
    const actorGrants = buildGrantIndex.get(ownerId);
    const matchedGrant = actorGrants?.get(defKey) ?? (buffRefKey ? actorGrants?.get(buffRefKey) : undefined);
    if (matchedGrant) return resolveGrantAttributionMeta(matchedGrant, characterName, node.definition.id);
    const actorGleams = gleamGrants.get(ownerId);
    const matchedGleam = actorGleams?.get(defKey) ?? (buffRefKey ? actorGleams?.get(buffRefKey) : undefined);
    if (matchedGleam) return resolveGrantAttributionMeta(matchedGleam, characterName, node.definition.id);
  }

  const matchedResonance = resonanceGrants.get(defKey) ?? (buffRefKey ? resonanceGrants.get(buffRefKey) : undefined);
  if (matchedResonance) return resolveGrantAttributionMeta(matchedResonance, characterName, node.definition.id);

  if (build) {
    const entities = [build.character, ...(build.weapon ? [build.weapon] : []), ...build.sets];
    for (const entity of entities) {
      const effect = entity.calculation.bundle.effects.find(entry =>
        definitionKey(entry.identity) === defKey
        || (entry.buff && definitionKey(entry.buff) === defKey)
        || (buffRefKey !== undefined && (definitionKey(entry.identity) === buffRefKey || (entry.buff && definitionKey(entry.buff) === buffRefKey))),
      );
      if (effect) return resolveGrantAttributionMeta({ entity, effect }, characterName, node.definition.id);
      const card = entity.metadata.calculator?.buffs?.[node.definition.id]
        ?? (parsed.buffId ? entity.metadata.calculator?.buffs?.[parsed.buffId] : undefined);
      if (card) {
        const entityName = entity.kind === 'character-definition' ? characterName : entity.name;
        const category: CalculatorBuff['category'] = entity.kind === 'weapon-definition'
          ? 'weapon'
          : entity.kind === 'artifact-set-definition'
            ? 'artifact'
            : 'character';
        return {
          label: buffDisplayName({ name: entityName, alias: card.alias }),
          source: characterName || entityName,
          category,
          tone: buffOriginTone({ category }),
        };
      }
    }
  }

  for (const scene of project.sceneEffects ?? []) {
    const matchedBuff = scene.definition.buffs.find(buff =>
      buff.id === node.definition.id
      || node.definition.id.startsWith(`${buff.id}.`)
      || (parsed.buffId !== undefined && buff.id === parsed.buffId),
    );
    if (matchedBuff || scene.definition.id === node.definition.id || scene.definition.id === parsed.buffId) {
      return {
        label: scene.definition.name,
        source: '场景效果',
        category: 'scene',
        tone: buffOriginTone({ category: 'scene' }),
      };
    }
  }

  const builtin = BUILTIN_EFFECT_META[node.definition.id] ?? (parsed.buffId ? BUILTIN_EFFECT_META[parsed.buffId] : undefined);
  if (builtin) return { ...builtin };

  return {
    label: parsed.buffId ?? node.definition.id,
    source: characterName,
    category: 'character',
    tone: 'neutral',
  };
}

function resolveAttributionTargets(
  prepared: Project,
  groups: readonly TraceEffectGroup[],
): EffectAttributionTarget[] {
  if (!groups.length) return [];
  const { buildGrantIndex, resonanceGrants, gleamGrants } = buildGrantMetadataIndexes(prepared);
  return groups.map(group => ({
    id: group.id,
    ...resolveTraceEffectMeta(group.sampleNode, group.sampleInstanceId, prepared, buildGrantIndex, resonanceGrants, gleamGrants),
    instanceIds: group.instanceIds,
  }));
}

function isDamageCalculatorDocument(
  input: DamageCalculatorDocument | VisualizationTargetInput,
): input is DamageCalculatorDocument {
  return 'kind' in input && input.kind === 'damage-calculator';
}

/** Run the complete visualization suite (marginals, attributions, multiplier diff, crit balance) for static or dynamic targets. */
export function runVisualizationAnalysis(
  input: DamageCalculatorDocument | VisualizationTargetInput,
  options: VisualizationOptions,
): VisualizationAnalysisResult {
  let target: VisualizationTargetInput;
  if (isDamageCalculatorDocument(input)) {
    if (!input.recordId) throw new Error('缺少待分析的伤害记录。');
    target = {
      source: 'calculator',
      project: input.project,
      recordIds: [input.recordId],
      actorId: input.actorId,
      ...(input.baseline ? { baseline: input.baseline } : {}),
    };
  } else if (input.source === 'timeline') {
    if (!input.recordIds.length) throw new Error('缺少待分析的伤害记录。');
    target = input;
  } else {
    if (!input.recordIds.length || !input.actorId) throw new Error('缺少待分析的伤害记录。');
    target = { ...input, recordIds: [input.recordIds[0]] };
  }
  return runDamageAnalysisWorkflow({
    target,
    tier: options.tier,
    critMode: options.critMode,
    ...(options.maxSteps !== undefined ? { maxSteps: options.maxSteps } : {}),
    ...(options.rollSteps ? { rollSteps: options.rollSteps } : {}),
    resolveAttributionTargets,
  });
}
