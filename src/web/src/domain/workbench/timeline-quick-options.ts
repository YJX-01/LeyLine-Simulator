import { grantedBuildEffects } from '@leyline/engine';
import {
  createTalentRankReader,
  definitionKey,
  type DefinitionRef,
  type Element,
  type Project,
} from '@leyline/schema';
import { describeBuffEffectPart } from '../calculator/buffs';
import { calculatorHitChoices, type CalculatorHitChoice } from '../calculator/hits';

export const QUICK_SLOT_KEYS = ['5', '6', '7', '8', '9', '0'] as const;

export interface TimelineQuickDamageOption {
  choice: CalculatorHitChoice;
  shortcutKey: string;
  shortLabel: string;
}

export interface TimelineQuickBuffOption {
  key: string;
  actorId: string;
  actorName: string;
  element: Element;
  ref: DefinitionRef;
  effectIdentity: DefinitionRef;
  label: string;
  originLabel: string;
  originTag: string;
  originKind: 'character' | 'weapon' | 'set';
  durationMs?: number;
  explicit: boolean;
  summary: string;
  shortcutKey?: string;
}

export function buildTimelineDamageChoices(
  project: Project,
  actorId: string,
): { all: CalculatorHitChoice[]; quick: TimelineQuickDamageOption[] } {
  const actor = project.candidate.actors.find(entry => entry.id === actorId);
  const character = actor?.build?.character;
  if (!actor?.build || !character) {
    return { all: [], quick: [] };
  }
  const rank = createTalentRankReader(project.candidate.actors);
  const all = calculatorHitChoices(
    character,
    actor.build,
    rank,
    character.metadata.calculator,
    project.candidate.actors,
    actor.id,
  );
  const available = all.filter(choice => choice.available);
  const common = available.filter(choice => choice.common);
  const rest = available.filter(choice => !choice.common);
  const prioritized = [...common, ...rest].slice(0, QUICK_SLOT_KEYS.length);
  const quick: TimelineQuickDamageOption[] = prioritized.map((choice, index) => ({
    choice,
    shortcutKey: QUICK_SLOT_KEYS[index],
    shortLabel: choice.alias || choice.name,
  }));
  return { all, quick };
}

export function resolveBuildBuffDisplayName(
  grant: ReturnType<typeof grantedBuildEffects>[number],
  actorName: string,
): { label: string; originLabel: string; originTag: string; originKind: 'character' | 'weapon' | 'set' } {
  const { effect, entity, passive, constellation, talent, set } = grant;
  const ref = effect.buff ?? effect.identity;
  const card = entity.metadata.calculator?.buffs?.[ref.id];
  const originKind: 'character' | 'weapon' | 'set' = entity.kind === 'weapon-definition'
    ? 'weapon'
    : entity.kind === 'artifact-set-definition' || set
      ? 'set'
      : 'character';
  const originTag = originKind === 'weapon'
    ? '武器'
    : originKind === 'set'
      ? '圣遗物'
      : constellation
        ? `${constellation.rank}命`
        : passive
          ? '天赋'
          : talent
            ? ({ normal: '普攻', skill: '战技', burst: '爆发' }[talent.category])
            : '角色';
  const originLabel = entity.kind === 'character-definition'
    ? actorName
    : set
      ? `${entity.name} ${set.pieces}件套`
      : entity.name;
  const baseName = card?.alias
    ?? passive?.name
    ?? constellation?.name
    ?? talent?.name
    ?? (entity.kind === 'character-definition' ? actorName : originLabel);
  return { label: baseName, originLabel, originTag, originKind };
}

export function buildTimelineBuffChoices(
  project: Project,
  activeActorId: string,
): { all: TimelineQuickBuffOption[]; quick: TimelineQuickBuffOption[] } {
  const list: TimelineQuickBuffOption[] = [];
  const seen = new Set<string>();
  const rank = createTalentRankReader(project.candidate.actors);

  const orderedActors = [...project.candidate.actors].sort((a, b) => {
    if (a.id === activeActorId) return -1;
    if (b.id === activeActorId) return 1;
    return 0;
  });

  for (const actor of orderedActors) {
    const build = actor.build;
    if (!build) continue;
    const actorName = actor.name ?? build.character.identity.name;
    const element = build.character.identity.element;
    const isOwner = actor.id === activeActorId;

    for (const grant of grantedBuildEffects(build)) {
      const { effect, entity } = grant;
      if (effect.trigger.kind !== 'event') continue;
      if (!isOwner && effect.recipient.role === 'owner') continue;
      const ref = effect.buff ?? effect.identity;
      const key = `${actor.id}/${definitionKey(ref)}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const { label, originLabel, originTag, originKind } = resolveBuildBuffDisplayName(grant, actorName);
      const durationMs = effect.lifetime.kind === 'interval' ? effect.lifetime.durationMs : undefined;
      const scopeText = effect.recipient.role === 'team' ? '全队' : effect.recipient.role === 'target' ? '目标' : '自身';
      const durationText = durationMs ? `${(durationMs / 1000).toFixed(1).replace(/\.0$/, '')}s` : '事件';
      const effectDesc = describeBuffEffectPart(effect, build, entity, rank).text;
      const summaryParts = [
        `${actorName} ${originTag}`,
        effectDesc || undefined,
        `${durationText} ${scopeText}`,
      ].filter(Boolean);

      list.push({
        key,
        actorId: actor.id,
        actorName,
        element,
        ref,
        effectIdentity: effect.identity,
        label,
        originLabel,
        originTag,
        originKind,
        durationMs,
        explicit: effect.application === 'explicit',
        summary: summaryParts.join(' / '),
      });
    }
  }

  const quick = list.slice(0, QUICK_SLOT_KEYS.length).map((item, index) => ({
    ...item,
    shortcutKey: QUICK_SLOT_KEYS[index],
  }));

  return { all: list, quick };
}
