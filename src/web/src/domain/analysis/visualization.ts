import {
  computeCritBalance,
  computeEffectAttributions,
  computeMultiplierDiff,
  computeSubstatMarginalGains,
  evaluateTimeline,
  grantedBuildEffects,
  grantedGleamEffects,
  grantedResonances,
  type EffectAttributionTarget,
  type MultiplierDiffResult,
} from '@leyline/engine';
import {
  definitionKey,
  findBuildHit,
  isTransformative,
  type Build,
  type CalculationTraceNode,
  type DamageCalculatorDocument,
  type DamageRequest,
  type DamageResult,
  type EffectDefinition,
  type Project,
} from '@leyline/schema';
import {
  buffDisplayName,
  buffOriginTone,
  calculatorBuffChoices,
  calculatorCritProject,
  calculatorIntervals,
  prepareCalculatorEvaluationProject,
  type CalculatorBuff,
  type CardTone,
} from '../calculator/worker';
import type { VisualizationAnalysisResult, VisualizationOptions } from './types';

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

interface ParsedEffectInstanceId {
  ownerId?: string;
  namespace?: string;
  buffId?: string;
  sourceEventId?: string | null;
}

function parseEffectInstanceId(instanceId: string): ParsedEffectInstanceId {
  try {
    const parsed: unknown = JSON.parse(instanceId);
    if (!Array.isArray(parsed) || parsed.length !== 4) return {};
    const [ownerId, namespace, buffId, sourceEventId] = parsed;
    return {
      ownerId: typeof ownerId === 'string' ? ownerId : undefined,
      namespace: typeof namespace === 'string' ? namespace : undefined,
      buffId: typeof buffId === 'string' ? buffId : undefined,
      sourceEventId: typeof sourceEventId === 'string' || sourceEventId === null ? sourceEventId : undefined,
    };
  } catch {
    return {};
  }
}

function projectWithCritMode(
  project: Project,
  recordId: string,
  mode: 'critical' | 'expected' | 'noncritical',
): Project {
  // calculatorCritProject handles 'noncritical' identically at runtime; narrow cast avoids modifying unassigned files.
  return calculatorCritProject(project, recordId, mode as Parameters<typeof calculatorCritProject>[2]);
}

function evaluateRecordReal(project: Project, recordId: string): DamageResult | undefined {
  return evaluateTimeline(project).points.find(point => point.id === recordId)?.real;
}

function reactionDamageRequest(
  record: NonNullable<Project['timeline'][number]>,
  critMode: 'expected' | 'critical',
): DamageRequest | undefined {
  if (!record.reactionEvent) return undefined;
  return {
    hit: { definition: { group: 'characters', namespace: 'builtin', id: '' }, hitId: '' },
    crit: record.reactionEvent.contributors[0]?.crit ?? critMode,
    reaction: 'none',
    ...(record.reactionEvent.facts ? { facts: record.reactionEvent.facts } : {}),
    ...(record.reactionEvent.effectApplications ? { effectApplications: record.reactionEvent.effectApplications } : {}),
  };
}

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
  const icon: CalculatorBuff['icon'] | undefined = resElement
    ? { kind: 'elements', id: resElement }
    : undefined;
  const label = buffDisplayName({
    name,
    alias: card?.alias ?? effectName,
  });
  return {
    label,
    source,
    category,
    tone: buffOriginTone({ category, originTag, icon }),
  };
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
  const buffRefKey = parsed.buffId ? definitionKey({ namespace: parsed.namespace ?? node.definition.namespace, id: parsed.buffId }) : undefined;

  if (ownerId) {
    const actorGrants = buildGrantIndex.get(ownerId);
    const matchedGrant = actorGrants?.get(defKey) ?? (buffRefKey ? actorGrants?.get(buffRefKey) : undefined);
    if (matchedGrant) {
      return resolveGrantAttributionMeta(matchedGrant, characterName, node.definition.id);
    }
    const actorGleams = gleamGrants.get(ownerId);
    const matchedGleam = actorGleams?.get(defKey) ?? (buffRefKey ? actorGleams?.get(buffRefKey) : undefined);
    if (matchedGleam) {
      return resolveGrantAttributionMeta(matchedGleam, characterName, node.definition.id);
    }
  }

  const matchedResonance = resonanceGrants.get(defKey) ?? (buffRefKey ? resonanceGrants.get(buffRefKey) : undefined);
  if (matchedResonance) {
    return resolveGrantAttributionMeta(matchedResonance, characterName, node.definition.id);
  }

  if (build) {
    const entities = [build.character, ...(build.weapon ? [build.weapon] : []), ...build.sets];
    for (const entity of entities) {
      const effect = entity.calculation.bundle.effects.find(entry =>
        definitionKey(entry.identity) === defKey
        || (entry.buff && definitionKey(entry.buff) === defKey)
        || (buffRefKey !== undefined && (definitionKey(entry.identity) === buffRefKey || (entry.buff && definitionKey(entry.buff) === buffRefKey))),
      );
      if (effect) {
        return resolveGrantAttributionMeta({ entity, effect }, characterName, node.definition.id);
      }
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
  if (builtin) {
    return { ...builtin };
  }

  return {
    label: parsed.buffId ?? node.definition.id,
    source: characterName,
    category: 'character',
    tone: 'neutral',
  };
}

function buildEffectAttributionTargets(
  prepared: Project,
  record: Project['timeline'][number] | undefined,
  recordId: string,
  critMode: 'expected' | 'critical',
  candidateReal: DamageResult | undefined,
): EffectAttributionTarget[] {
  const targets: EffectAttributionTarget[] = [];
  const coveredInstanceIds = new Set<string>();

  if (record) {
    const damageRequest = record.damage ?? reactionDamageRequest(record, critMode);
    if (damageRequest) {
      const hitOwnerId = record.actor;
      const intervals = calculatorIntervals(prepared, hitOwnerId, record.timeMs, recordId);
      const choices = calculatorBuffChoices(prepared, hitOwnerId, damageRequest, record.timeMs, recordId, intervals);
      for (const choice of choices) {
        if (!choice.checked || choice.disabled) continue;
        if (coveredInstanceIds.has(choice.id)) continue;
        coveredInstanceIds.add(choice.id);
        targets.push({
          id: choice.id,
          label: buffDisplayName(choice),
          source: choice.source,
          category: choice.category,
          tone: buffOriginTone(choice),
          instanceIds: [choice.id],
        });
      }
    }
  }

  const traceNodes = candidateReal?.structured?.trace ?? [];
  const uncoveredNodes = traceNodes.filter((node): node is CalculationTraceNode & { context: { effectInstanceId: string } } =>
    node.kind === 'effect'
    && typeof node.context?.effectInstanceId === 'string'
    && node.context.effectInstanceId.length > 0
    && !coveredInstanceIds.has(node.context.effectInstanceId),
  );

  if (!uncoveredNodes.length) {
    return targets;
  }

  const buildGrantIndex = new Map<string, Map<string, BuildGrant>>();
  for (const actor of prepared.candidate.actors) {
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
  const partyResonances = grantedResonances(prepared.candidate.actors);
  for (const grant of partyResonances?.grants ?? []) {
    resonanceGrants.set(definitionKey(grant.effect.identity), grant);
    if (grant.effect.buff && !resonanceGrants.has(definitionKey(grant.effect.buff))) {
      resonanceGrants.set(definitionKey(grant.effect.buff), grant);
    }
  }

  const gleamGrants = new Map<string, Map<string, BuildGrant>>();
  for (const [actorId, grants] of grantedGleamEffects(prepared.candidate.actors)) {
    const map = new Map<string, BuildGrant>();
    for (const grant of grants) {
      map.set(definitionKey(grant.effect.identity), grant);
      if (grant.effect.buff && !map.has(definitionKey(grant.effect.buff))) {
        map.set(definitionKey(grant.effect.buff), grant);
      }
    }
    gleamGrants.set(actorId, map);
  }

  for (const node of uncoveredNodes) {
    const instanceId = node.context.effectInstanceId;
    if (coveredInstanceIds.has(instanceId)) continue;
    coveredInstanceIds.add(instanceId);
    const meta = resolveTraceEffectMeta(node, instanceId, prepared, buildGrantIndex, resonanceGrants, gleamGrants);
    targets.push({
      id: instanceId,
      ...meta,
      instanceIds: [instanceId],
    });
  }

  return targets;
}

/** Run the complete visualization suite (marginals, attributions, multiplier diff, crit balance) for one calculator record. */
export function runVisualizationAnalysis(
  document: DamageCalculatorDocument,
  options: VisualizationOptions,
): VisualizationAnalysisResult {
  if (!document.recordId) {
    throw new Error('缺少待分析的伤害记录。');
  }
  const recordId = document.recordId;
  const prepared = prepareCalculatorEvaluationProject(document.project, document.actorId, recordId);
  const critProject = calculatorCritProject(prepared, recordId, options.critMode);
  const record = prepared.timeline.find(entry => entry.id === recordId);

  const candidateEvaluation = evaluateTimeline(critProject);
  const candidatePoint = candidateEvaluation.points.find(point => point.id === recordId);
  const candidateReal = candidatePoint?.real;

  const marginalActorId = candidateReal?.structured?.outputs[0]?.actorId
    ?? record?.reactionEvent?.triggerActorId
    ?? record?.actor
    ?? document.actorId;

  const marginal = computeSubstatMarginalGains(critProject, marginalActorId, recordId, {
    tier: options.tier,
    maxSteps: options.maxSteps ?? 10,
    ...(options.rollSteps ? { rollSteps: options.rollSteps } : {}),
  });

  const targets = buildEffectAttributionTargets(prepared, record, recordId, options.critMode, candidateReal);
  const attributions = computeEffectAttributions(critProject, recordId, targets);

  const oppositeMode = options.critMode === 'expected' ? 'critical' : 'expected';
  const oppositeReal = evaluateRecordReal(calculatorCritProject(prepared, recordId, oppositeMode), recordId);
  const criticalReal = options.critMode === 'critical' ? candidateReal : oppositeReal;
  const expectedReal = options.critMode === 'expected' ? candidateReal : oppositeReal;

  const ownerBuild = record
    ? prepared.candidate.actors.find(actor => actor.id === record.actor)?.build
    : undefined;
  const guaranteedCrit = Boolean(
    record
    && !record.reactionEvent
    && findBuildHit(ownerBuild, record.damage?.hit)?.hit.critical === 'always',
  );

  const nonCritReal = !guaranteedCrit
    ? evaluateRecordReal(projectWithCritMode(prepared, recordId, 'noncritical'), recordId)
    : undefined;
  const nonCriticalDamage = nonCritReal?.value ?? undefined;

  const rawCritBalance = computeCritBalance({
    critical: criticalReal,
    expected: expectedReal,
    ...(nonCriticalDamage !== undefined ? { nonCriticalDamage } : {}),
    guaranteedCrit,
  });

  // Transformative reactions wire critRate/critDamage=0 nodes when evaluated under critical/expected modes;
  // treat them as non-crittable unless a transformative crit grant (e.g. Nahida C2) provides > 0 crit stats.
  const critBalance = record?.reactionEvent
    && isTransformative(record.reactionEvent.family)
    && rawCritBalance.crittable
    && (rawCritBalance.effectiveCritRate ?? 0) <= 0
    && (rawCritBalance.critDamage ?? 0) <= 0
    ? {
      crittable: false,
      guaranteedCrit: false,
      critRate: null,
      effectiveCritRate: null,
      critDamage: null,
      nonCritDamage: rawCritBalance.nonCritDamage ?? rawCritBalance.expectedDamage ?? rawCritBalance.critDamageValue,
      expectedDamage: rawCritBalance.expectedDamage ?? rawCritBalance.critDamageValue,
      critDamageValue: rawCritBalance.critDamageValue ?? rawCritBalance.expectedDamage,
      critValueScore: null,
      optimalCritRate: null,
      optimalCritDamage: null,
      efficiency: null,
    }
    : rawCritBalance;

  let multiplierDiff: MultiplierDiffResult | null = null;
  if (document.baseline) {
    const baselinePrepared = prepareCalculatorEvaluationProject(document.baseline, document.actorId, recordId);
    const baselineCritProject = calculatorCritProject(baselinePrepared, recordId, options.critMode);
    const baselineReal = evaluateRecordReal(baselineCritProject, recordId);
    multiplierDiff = computeMultiplierDiff(baselineReal, candidateReal);
  }

  return {
    marginal,
    attributions,
    multiplierDiff,
    critBalance,
  };
}
