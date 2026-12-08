import { derivedTeamFactKeys, grantedBuildEffects } from '@leyline/engine';
import {
  createTalentRankReader,
  definitionKey,
  isCalculatorDamageModifier,
  type DefinitionRef,
  type EffectDefinition,
  type Element,
  type Project,
} from '@leyline/schema';
import { describeBuffEffectPart, formatMergedEffectParts } from '../calculator/buffs/describe';
import { calculatorEffectControls, resolveBuffRecipientScope } from '../calculator/buffs/controls';
import type { BuffEffectPart, BuffRecipientScope } from '../calculator/buffs/types';
import { calculatorHitChoices, type CalculatorHitChoice } from '../calculator/hits';

export const DEFAULT_CONDITIONAL_BUFF_DURATION_MS = 10000;

export function isFieldHandoffEffect(effect: EffectDefinition): boolean {
  return effect.trigger.kind === 'event'
    && !Array.isArray(effect.trigger.selector)
    && effect.trigger.selector.observation?.key === 'handoffFromOwner';
}

export function isPermanentConditionalGrant(
  grant: ReturnType<typeof grantedBuildEffects>[number],
  ownerId: string,
): boolean {
  if (grant.effect.trigger.kind !== 'permanent') return false;
  if (grant.effect.application === 'explicit') return true;
  const controls = calculatorEffectControls(grant.effect, grant.entity.calculation.bundle, ownerId, ownerId, ownerId);
  const nonDerivedFields = controls.fields.filter(field =>
    !field.fromTrigger && !(field.subject?.kind === 'team' && derivedTeamFactKeys.has(field.key)),
  );
  return nonDerivedFields.length > 0 || Boolean(controls.stacks) || Boolean(controls.hp) || Boolean(controls.toggleFact);
}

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
  triggerKind: 'event' | 'conditional';
  recipientScope: BuffRecipientScope;
  durationMs?: number;
  defaultDurationMs: number;
  explicit: boolean;
  isHandoff?: boolean;
  maxStacks?: number;
  stackKey?: string;
  counterCap?: number;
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

const scopeTextMap: Record<BuffRecipientScope, string> = {
  owner: '自身',
  team: '全队',
  'on-field': '前台',
  target: '目标',
  specific: '指定队员',
};

export function buildTimelineBuffChoices(
  project: Project,
  activeActorId: string,
): { all: TimelineQuickBuffOption[]; quick: TimelineQuickBuffOption[] } {
  interface BuffAccumulator {
    option: TimelineQuickBuffOption;
    parts: BuffEffectPart[];
  }

  const grouped = new Map<string, BuffAccumulator>();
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
      const isEvent = effect.trigger.kind === 'event';
      const isConditional = !isEvent && isPermanentConditionalGrant(grant, actor.id);
      if (!isEvent && !isConditional) continue;
      if (!isOwner && effect.recipient.role === 'owner') continue;

      const ref = effect.buff ?? effect.identity;
      const target = effect.target.kind === 'attribute' ? effect.target.attribute.id : effect.target.port;
      const card = entity.metadata.calculator?.buffs?.[ref.id];
      // Preserve all combat-event buffs (including attack speed, movement speed, etc.); filter permanent conditional entries by damage relevance.
      if (!isEvent && !isCalculatorDamageModifier(target, card)) continue;

      const key = `${actor.id}/${definitionKey(ref)}`;
      const part = describeBuffEffectPart(effect, build, entity, rank);
      const controls = calculatorEffectControls(effect, entity.calculation.bundle, actor.id, actor.id, actor.id);
      const scope = resolveBuffRecipientScope(effect, entity.calculation.bundle);
      const durationMs = effect.lifetime.kind === 'interval' ? effect.lifetime.durationMs : undefined;
      const isHandoff = isFieldHandoffEffect(effect);
      let counterCap: number | undefined;
      if (effect.counter) {
        counterCap = effect.counter.cap;
        for (const bonus of effect.counter.bonuses) {
          if (build.constellation >= bonus.constellation) counterCap += bonus.extraCap ?? 0;
        }
      }

      const existing = grouped.get(key);
      if (existing) {
        existing.parts.push(part);
        if (isEvent) existing.option.triggerKind = 'event';
        if (durationMs !== undefined && (!existing.option.durationMs || durationMs > existing.option.durationMs)) {
          existing.option.durationMs = durationMs;
          existing.option.defaultDurationMs = durationMs;
        }
        existing.option.explicit ||= effect.application === 'explicit';
        existing.option.isHandoff ||= isHandoff;
        if (controls.stacks && !existing.option.stackKey) {
          existing.option.stackKey = controls.stacks.key;
          existing.option.maxStacks = controls.stacks.max;
        }
        if (counterCap !== undefined && existing.option.counterCap === undefined) {
          existing.option.counterCap = counterCap;
        }
        if (existing.option.recipientScope === 'owner' && scope !== 'owner') {
          existing.option.recipientScope = scope;
        }
        continue;
      }

      const { label, originLabel, originTag, originKind } = resolveBuildBuffDisplayName(grant, actorName);
      const option: TimelineQuickBuffOption = {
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
        triggerKind: isEvent ? 'event' : 'conditional',
        recipientScope: scope,
        durationMs,
        defaultDurationMs: durationMs ?? DEFAULT_CONDITIONAL_BUFF_DURATION_MS,
        explicit: effect.application === 'explicit',
        ...(isHandoff ? { isHandoff: true } : {}),
        ...(controls.stacks ? { stackKey: controls.stacks.key, maxStacks: controls.stacks.max } : {}),
        ...(counterCap !== undefined ? { counterCap } : {}),
        summary: '',
      };
      grouped.set(key, { option, parts: [part] });
    }
  }

  const list: TimelineQuickBuffOption[] = [];
  for (const { option, parts } of grouped.values()) {
    const effectDesc = formatMergedEffectParts(parts);
    const scopeText = scopeTextMap[option.recipientScope];
    const timingText = option.durationMs
      ? `${(option.durationMs / 1000).toFixed(1).replace(/\.0$/, '')}s`
      : '常驻条件';
    const stackText = option.maxStacks ? `至多${option.maxStacks}层` : undefined;
    option.summary = [
      `${option.actorName} ${option.originTag}`,
      effectDesc || undefined,
      [timingText, scopeText, stackText].filter(Boolean).join(' '),
    ].filter(Boolean).join(' / ');
    list.push(option);
  }

  // Prioritize timed/event and team/target buffs in the quick bar while keeping all options searchable.
  list.sort((a, b) => {
    const aTeam = a.recipientScope === 'team' || a.recipientScope === 'target' || a.recipientScope === 'on-field' ? 1 : 0;
    const bTeam = b.recipientScope === 'team' || b.recipientScope === 'target' || b.recipientScope === 'on-field' ? 1 : 0;
    const aEvent = a.triggerKind === 'event' ? 1 : 0;
    const bEvent = b.triggerKind === 'event' ? 1 : 0;
    const aOwn = a.actorId === activeActorId ? 1 : 0;
    const bOwn = b.actorId === activeActorId ? 1 : 0;
    return (bEvent - aEvent) || (bTeam - aTeam) || (bOwn - aOwn);
  });

  const quick = list.slice(0, QUICK_SLOT_KEYS.length).map((item, index) => ({
    ...item,
    shortcutKey: QUICK_SLOT_KEYS[index],
  }));

  return { all: list, quick };
}
