import {
  buildRecipientIdentity,
  calculatorEffectControls,
  classifyEffectRecipientScope,
  collectTeamConsumedConditionalTargets,
  effectRecipientMatches,
  grantedBuildEffects,
  grantedGleamEffects,
  grantedPolarFieldEffects,
  grantedResonances,
  isFieldHandoff,
  isGrantVisibleInView,
  isPermanentConditionalGrant,
  type BuffRecipientScope,
} from '@leyline/engine';
import {
  buffEventSelectors,
  createTalentRankReader,
  definitionKey,
  type BuffViewProfile,
  type DefinitionRef,
  type Project,
} from '@leyline/schema';
import {
  calculatorHitChoices,
  describeBuffAutoNote,
  describeBuffEffectPart,
  formatMergedEffectParts,
  type BuffEffectPart,
  type CalculatorBuff,
  type CalculatorHitChoice,
  type QuickBuffOption,
} from '../../../../entities/combat';

import { DEFAULT_CONDITIONAL_BUFF_DURATION_MS, resolveGlobalBuffLabel } from '../../../../entities/project/timeline';

const QUICK_SLOT_KEYS = ['5', '6', '7', '8', '9', '0'] as const;

export type TimelineQuickDamageOption = {
  choice: CalculatorHitChoice;
  shortcutKey: string;
  shortLabel: string;
};

export function buildTimelineDamageChoices(
  project: Project,
  actorId: string,
): { all: CalculatorHitChoice[]; quick: TimelineQuickDamageOption[] } {
  const actor = project.candidate.actors.find(entry => entry.id === actorId);
  const character = actor?.build?.character;
  if (!actor?.build || !character) return { all: [], quick: [] };
  const rank = createTalentRankReader(project.candidate.actors);
  const all = calculatorHitChoices(character, actor.build, rank, character.metadata.calculator, project.candidate.actors, actor.id);
  const available = all.filter(choice => choice.available);
  const prioritized = [...available.filter(c => c.common), ...available.filter(c => !c.common)].slice(0, QUICK_SLOT_KEYS.length);
  return {
    all,
    quick: prioritized.map((choice, index) => ({ choice, shortcutKey: QUICK_SLOT_KEYS[index], shortLabel: choice.alias || choice.name })),
  };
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
    : entity.kind === 'artifact-set-definition' || set ? 'set' : 'character';
  const originTag = originKind === 'weapon' ? '武器' : originKind === 'set' ? '圣遗物'
    : constellation ? '命座' : passive ? '天赋' : talent ? ({ normal: '普攻', skill: '战技', burst: '爆发' }[talent.category]) : '角色';
  const originLabel = entity.kind === 'character-definition' ? actorName : set ? `${entity.name} ${set.pieces}件套` : entity.name;
  const baseName = card?.alias ?? passive?.name ?? constellation?.name ?? talent?.name ?? (entity.kind === 'character-definition' ? actorName : originLabel);
  return { label: baseName, originLabel, originTag, originKind };
}

const scopeTextMap: Record<BuffRecipientScope, string> = {
  owner: '自身', team: '全队', 'on-field': '前台', target: '怪物', specific: '特定',
};
const CAST_CATEGORY_LABELS = { normal: '普通攻击', skill: '元素战技', burst: '元素爆发' } as const;

export function resolveTimelineGrantIcon(
  grant: ReturnType<typeof grantedBuildEffects>[number],
  character: NonNullable<Project['candidate']['actors'][number]['build']>['character'],
  options: { isGlobal: boolean; globalKind?: 'resonance' | 'gleam' | 'field' | 'scene'; refId: string },
): CalculatorBuff['icon'] {
  if (options.isGlobal) {
    if (grant.field || options.globalKind === 'field') return { kind: 'elements', id: 'cryo' };
    const resElement = (grant.resonance || options.globalKind === 'resonance')
      ? /^resonance\.(pyro|hydro|cryo|dendro|geo|anemo|electro)\b/.exec(options.refId)?.[1]
      : undefined;
    return resElement ? { kind: 'elements', id: resElement } : { kind: 'buffs', id: 'crystal-link-all' };
  }
  const portrait = character.derivedFrom?.id ?? character.id;
  if (grant.entity.kind === 'weapon-definition') return { kind: 'weapons', id: grant.entity.id };
  if (grant.entity.kind === 'artifact-set-definition') return { kind: 'artifacts', id: grant.entity.id };
  if (grant.constellation) return { kind: 'constellations', id: `${portrait}-c${grant.constellation.rank}` };
  if (grant.passive) return { kind: 'skills', id: `${portrait}-passive${character.passives.indexOf(grant.passive) + 1}` };
  if (grant.talent) return { kind: 'skills', id: `${portrait}-combat${{ normal: 1, skill: 2, burst: 3 }[grant.talent.category]}` };
  return { kind: 'characters', id: portrait };
}

export function describeTimelineGrantNote(
  grant: ReturnType<typeof grantedBuildEffects>[number],
  character: NonNullable<Project['candidate']['actors'][number]['build']>['character'],
  controls: ReturnType<typeof calculatorEffectControls>,
  options: {
    isGlobal: boolean;
    formulaHint?: string;
    resonance?: string;
    gleam?: string;
    cardNote?: string;
  },
): string | undefined {
  const { effect, entity } = grant;
  let autoNoteBase: string;
  if (options.isGlobal) {
    autoNoteBase = describeBuffAutoNote(effect, entity, {
      resonance: options.resonance,
      gleam: options.gleam,
      hasStacks: Boolean(controls.stacks),
    });
  } else {
    const castSelectors = effect.trigger.kind === 'event'
      ? buffEventSelectors(effect.trigger.selector).filter(branch => branch.kinds.includes('action') && !branch.observation)
      : [];
    const matchedCastSkills = castSelectors.length
      ? character.talents.filter(t =>
        castSelectors.some(branch =>
          (!branch.skillIds || branch.skillIds.includes(t.id))
          && (!branch.categories || branch.categories.includes(t.category)),
        ),
      )
      : [];
    const castCategoryLabels = [...new Set(matchedCastSkills.map(t => CAST_CATEGORY_LABELS[t.category]))];
    autoNoteBase = describeBuffAutoNote(effect, entity, {
      castSkillName: matchedCastSkills.length === 1 ? matchedCastSkills[0].name : undefined,
      castCategories: matchedCastSkills.length > 1 ? castCategoryLabels : undefined,
      hp: controls.hp,
      resonance: options.resonance,
      gleam: options.gleam,
      hasStacks: Boolean(controls.stacks),
    });
  }
  const autoNote = options.formulaHint && !autoNoteBase.includes(options.formulaHint)
    ? (autoNoteBase ? `${options.formulaHint}；${autoNoteBase}` : options.formulaHint)
    : autoNoteBase;
  return options.cardNote || autoNote || undefined;
}

function appendGlobalTimelineBuffChoices(
  project: Project,
  grouped: Map<string, { option: QuickBuffOption; parts: BuffEffectPart[] }>,
  rank: ReturnType<typeof createTalentRankReader>,
  profile: BuffViewProfile,
  consumedConditionalTargets: ReturnType<typeof collectTeamConsumedConditionalTargets>,
): void {
  const members = project.candidate.actors;
  const globalSources: {
    ownerId: string;
    grant: ReturnType<typeof grantedBuildEffects>[number];
    globalKind: 'resonance' | 'gleam' | 'field';
    label: string;
  }[] = [];
  const resonances = grantedResonances(members);
  if (resonances) {
    for (const grant of resonances.grants) {
      const refId = (grant.effect.buff ?? grant.effect.identity).id;
      globalSources.push({
        ownerId: resonances.ownerId,
        grant,
        globalKind: 'resonance',
        label: resolveGlobalBuffLabel(refId, grant.resonance ?? '元素共鸣', undefined, 'resonance'),
      });
    }
  }
  const polarField = grantedPolarFieldEffects(members);
  if (polarField) {
    for (const grant of polarField.grants) {
      const refId = (grant.effect.buff ?? grant.effect.identity).id;
      globalSources.push({
        ownerId: polarField.ownerId,
        grant,
        globalKind: 'field',
        label: resolveGlobalBuffLabel(refId, grant.field ?? '极星辉域', undefined, 'field'),
      });
    }
  }
  for (const [ownerId, grants] of grantedGleamEffects(members)) {
    const ownerActor = members.find(member => member.id === ownerId);
    const ownerName = ownerActor?.name ?? ownerActor?.build?.character.identity.name ?? ownerId;
    for (const grant of grants) {
      const refId = (grant.effect.buff ?? grant.effect.identity).id;
      globalSources.push({
        ownerId,
        grant,
        globalKind: 'gleam',
        label: resolveGlobalBuffLabel(refId, grant.gleam ?? '月兆满辉', ownerName, 'gleam'),
      });
    }
  }

  for (const { ownerId, grant, globalKind, label: globalName } of globalSources) {
    const build = members.find(member => member.id === ownerId)?.build;
    if (!build) continue;
    const { effect, entity } = grant;
    const isEvent = effect.trigger.kind === 'event';
    if (!isEvent && !isPermanentConditionalGrant(grant, ownerId)) continue;
    if (!isGrantVisibleInView(grant, profile, consumedConditionalTargets)) continue;

    const ref = effect.buff ?? effect.identity;
    const target = effect.target.kind === 'attribute' ? effect.target.attribute.id : effect.target.port;
    const key = `${ownerId}/${definitionKey(ref)}`;
    const part = describeBuffEffectPart(effect, build, entity, rank);
    const controls = calculatorEffectControls(effect, entity.calculation.bundle, ownerId, ownerId, ownerId);
    const durationMs = effect.lifetime.kind === 'interval' ? effect.lifetime.durationMs : undefined;
    const scope: BuffRecipientScope = effect.recipient.role === 'target' ? 'target' : 'team';
    const note = describeTimelineGrantNote(grant, build.character, controls, {
      isGlobal: true,
      resonance: globalKind === 'resonance' ? globalName : undefined,
      gleam: globalKind === 'gleam' ? globalName : undefined,
    });

    const existing = grouped.get(key);
    if (existing) {
      existing.parts.push(part);
      existing.option.display.effectParts.push(part);
      if (!existing.option.display.note && note) existing.option.display.note = note;
      if (isEvent) existing.option.triggerKind = 'event';
      if (durationMs !== undefined && (!existing.option.durationMs || durationMs > existing.option.durationMs)) {
        existing.option.durationMs = durationMs;
        existing.option.defaultDurationMs = durationMs;
      }
      if (controls.stacks && !existing.option.stacks) existing.option.stacks = { key: controls.stacks.key, max: controls.stacks.max };
      if (existing.option.recipientScope !== 'team' && scope === 'team') existing.option.recipientScope = scope;
      continue;
    }

    const icon = resolveTimelineGrantIcon(grant, build.character, { isGlobal: true, globalKind, refId: ref.id });
    const originTag = globalKind === 'field'
      ? (ref.id === 'reaction.superconduct.physical-resistance' ? '反应' : '领域')
      : globalKind === 'resonance' ? '共鸣' : '满辉';
    const originLabel = globalKind === 'field'
      ? (ref.id === 'reaction.superconduct.physical-resistance' ? '超导' : '星超导')
      : globalKind === 'resonance' ? '元素共鸣' : '月兆满辉';

    grouped.set(key, {
      option: {
        key,
        actorId: ownerId,
        actorName: originLabel,
        ref,
        effectIdentity: effect.identity,
        label: globalName,
        globalKind,
        triggerKind: isEvent ? 'event' : 'conditional',
        recipientScope: scope,
        durationMs,
        defaultDurationMs: durationMs ?? DEFAULT_CONDITIONAL_BUFF_DURATION_MS,
        ...(controls.stacks ? { stacks: { key: controls.stacks.key, max: controls.stacks.max } } : {}),
        display: {
          name: globalName,
          ...(note ? { note } : {}),
          target,
          effectParts: [part],
          icon,
          originLabel,
          originTag,
          originKind: 'public',
          valueText: '',
          summary: '',
        },
      },
      parts: [part],
    });
  }
}

export function buildTimelineBuffChoices(
  project: Project,
  activeActorId: string,
  options: { preferGlobal?: boolean; profile?: BuffViewProfile } = {},
): { all: QuickBuffOption[]; quick: QuickBuffOption[] } {
  const grouped = new Map<string, { option: QuickBuffOption; parts: BuffEffectPart[] }>();
  const rank = createTalentRankReader(project.candidate.actors);
  const profile: BuffViewProfile = options.profile ?? 'timeline-combat';
  const consumedConditionalTargets = collectTeamConsumedConditionalTargets(project.candidate.actors);
  const effectiveActorId = activeActorId || project.candidate.actors[0]?.id || '';
  const activeIdentity = buildRecipientIdentity(project.candidate.actors.find(entry => entry.id === effectiveActorId)?.build);
  const orderedActors = [...project.candidate.actors].sort((a, b) => (a.id === effectiveActorId ? -1 : b.id === effectiveActorId ? 1 : 0));

  for (const actor of orderedActors) {
    const build = actor.build;
    if (!build) continue;
    const actorName = actor.name ?? build.character.identity.name;
    const isOwner = actor.id === effectiveActorId;
    const character = build.character;

    for (const grant of grantedBuildEffects(build)) {
      const { effect, entity } = grant;
      const isEvent = effect.trigger.kind === 'event';
      if (!isEvent && !isPermanentConditionalGrant(grant, actor.id)) continue;
      const scope = classifyEffectRecipientScope(effect, entity.calculation.bundle);
      if (!isOwner) {
        if (scope === 'owner' || effect.recipient.role === 'owner') continue;
        if (
          effect.recipient.role !== 'target'
          && activeIdentity
          && effectRecipientMatches(effect.recipient, actor.id, effectiveActorId, activeIdentity) === false
        ) continue;
      }
      if (!isGrantVisibleInView(grant, profile, consumedConditionalTargets)) continue;

      const ref = effect.buff ?? effect.identity;
      const target = effect.target.kind === 'attribute' ? effect.target.attribute.id : effect.target.port;
      const card = entity.metadata.calculator?.buffs?.[ref.id];
      const key = `${actor.id}/${definitionKey(ref)}`;
      const part = describeBuffEffectPart(effect, build, entity, rank);
      const controls = calculatorEffectControls(effect, entity.calculation.bundle, actor.id, actor.id, actor.id);
      const durationMs = effect.lifetime.kind === 'interval' ? effect.lifetime.durationMs : undefined;
      const isHandoff = isFieldHandoff(effect);

      const note = describeTimelineGrantNote(grant, character, controls, {
        isGlobal: false,
        formulaHint: part.autoScale?.formulaHint,
        cardNote: card?.note,
      });

      const existing = grouped.get(key);
      if (existing) {
        existing.parts.push(part);
        existing.option.display.effectParts.push(part);
        if (card?.note) existing.option.display.note = card.note;
        else if (!existing.option.display.note && note) existing.option.display.note = note;
        if (isEvent) existing.option.triggerKind = 'event';
        if (durationMs !== undefined && (!existing.option.durationMs || durationMs > existing.option.durationMs)) {
          existing.option.durationMs = durationMs;
          existing.option.defaultDurationMs = durationMs;
        }
        existing.option.isHandoff ||= isHandoff;
        if (controls.stacks && !existing.option.stacks) existing.option.stacks = { key: controls.stacks.key, max: controls.stacks.max };
        if (existing.option.recipientScope === 'owner' && scope !== 'owner') existing.option.recipientScope = scope;
        continue;
      }

      const { label, originLabel, originTag, originKind } = resolveBuildBuffDisplayName(grant, actorName);
      const icon = resolveTimelineGrantIcon(grant, character, { isGlobal: false, refId: ref.id });
      const officialName = grant.passive?.name ?? grant.constellation?.name ?? grant.talent?.name ?? originLabel;
      grouped.set(key, {
        option: {
          key, actorId: actor.id, actorName, ref, effectIdentity: effect.identity, label,
          triggerKind: isEvent ? 'event' : 'conditional',
          recipientScope: scope, durationMs, defaultDurationMs: durationMs ?? DEFAULT_CONDITIONAL_BUFF_DURATION_MS,
          ...(isHandoff ? { isHandoff: true } : {}),
          ...(controls.stacks ? { stacks: { key: controls.stacks.key, max: controls.stacks.max } } : {}),
          display: {
            name: officialName,
            ...(card?.alias && card.alias !== officialName ? { alias: card.alias } : {}),
            ...(card?.code ? { code: card.code } : {}),
            ...(note ? { note } : {}),
            target, effectParts: [part], icon, originLabel, originTag, originKind, valueText: '', summary: '',
          },
        },
        parts: [part],
      });
    }
  }

  appendGlobalTimelineBuffChoices(project, grouped, rank, profile, consumedConditionalTargets);

  const list: QuickBuffOption[] = [];
  for (const { option, parts } of grouped.values()) {
    const effectDesc = formatMergedEffectParts(parts);
    const timingText = option.durationMs ? `${(option.durationMs / 1000).toFixed(1).replace(/\.0$/, '')}s` : undefined;
    const stackText = option.stacks ? `至多${option.stacks.max}层` : undefined;
    option.display.valueText = [effectDesc || undefined, timingText, stackText].filter(Boolean).join(' / ');
    const metaSuffix = [timingText, scopeTextMap[option.recipientScope], stackText].filter(Boolean).join(' ');
    option.display.summary = [`${option.actorName} ${option.display.originTag}`, effectDesc || undefined, metaSuffix]
      .filter(Boolean)
      .join(' / ');
    list.push(option);
  }

  const preferGlobal = Boolean(options.preferGlobal);
  list.sort((a, b) => {
    const aGlobal = a.globalKind ? 1 : 0;
    const bGlobal = b.globalKind ? 1 : 0;
    if (aGlobal !== bGlobal) return preferGlobal ? (bGlobal - aGlobal) : (aGlobal - bGlobal);
    const aOwn = !aGlobal && a.actorId === effectiveActorId ? 1 : 0;
    const bOwn = !bGlobal && b.actorId === effectiveActorId ? 1 : 0;
    return (bOwn - aOwn)
      || ((b.triggerKind === 'event' ? 1 : 0) - (a.triggerKind === 'event' ? 1 : 0))
      || ((b.recipientScope !== 'owner' ? 1 : 0) - (a.recipientScope !== 'owner' ? 1 : 0));
  });

  const quickPool = preferGlobal ? list.filter(item => Boolean(item.globalKind)) : list;
  return { all: list, quick: quickPool.slice(0, QUICK_SLOT_KEYS.length).map((item, index) => ({ ...item, shortcutKey: QUICK_SLOT_KEYS[index] })) };
}
