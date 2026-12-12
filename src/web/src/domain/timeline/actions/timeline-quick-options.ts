import {
  buildRecipientIdentity,
  collectTeamConsumedConditionalTargets,
  derivedTeamFactKeys,
  effectRecipientMatches,
  grantedBuildEffects,
  grantedGleamEffects,
  grantedPolarFieldEffects,
  grantedResonances,
  isGrantVisibleInView,
} from '@leyline/engine';
import {
  buffEventSelectors,
  createTalentRankReader,
  definitionKey,
  type BuffViewProfile,
  type DefinitionRef,
  type EffectDefinition,
  type Element,
  type Project,
} from '@leyline/schema';
import {
  calculatorEffectControls,
  calculatorHitChoices,
  describeBuffAutoNote,
  describeBuffEffectPart,
  formatMergedEffectParts,
  resolveBuffRecipientScope,
  type BuffEffectPart,
  type BuffRecipientScope,
  type CalculatorBuff,
  type CalculatorHitChoice,
} from '../../calculator';

export const DEFAULT_CONDITIONAL_BUFF_DURATION_MS = 10000;

const GLOBAL_BUFF_DISPLAY_NAMES: Record<string, string> = {
  'resonance.cryo': '粉碎之冰',
  'resonance.dendro.first': '蔓生之草（激化/绽放）',
  'resonance.dendro.second': '蔓生之草（超激/超绽）',
  'resonance.geo.damage': '坚定之岩（护盾增伤）',
  'resonance.geo.resistance': '坚定之岩（减岩抗）',
  'reaction.stellar-conduct.polar-field': '极星辉域',
  'reaction.superconduct.physical-resistance': '超导减物抗',
};

export function resolveGlobalBuffLabel(
  refId: string,
  fallback: string,
  ownerName?: string,
  globalKind?: 'resonance' | 'gleam' | 'scene' | 'field',
): string {
  if (GLOBAL_BUFF_DISPLAY_NAMES[refId]) return GLOBAL_BUFF_DISPLAY_NAMES[refId];
  const clean = fallback.replaceAll('·', '');
  if (globalKind === 'gleam' && ownerName) return `${clean}（${ownerName}）`;
  return clean;
}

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
  if (grant.effect.application === 'explicit' || grant.effect.windowFact) return true;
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
  name: string;
  alias?: string;
  code?: string;
  note?: string;
  target: string;
  effectParts: BuffEffectPart[];
  icon: CalculatorBuff['icon'];
  originLabel: string;
  originTag: string;
  originKind: 'character' | 'weapon' | 'set' | 'public';
  globalKind?: 'resonance' | 'gleam' | 'scene' | 'field';
  triggerKind: 'event' | 'conditional';
  recipientScope: BuffRecipientScope;
  durationMs?: number;
  defaultDurationMs: number;
  explicit: boolean;
  isHandoff?: boolean;
  maxStacks?: number;
  stackKey?: string;
  valueText: string;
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
        ? '命座'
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
  target: '怪物',
  specific: '特定',
};

export function buildTimelineBuffChoices(
  project: Project,
  activeActorId: string,
  options: { preferGlobal?: boolean; profile?: BuffViewProfile } = {},
): { all: TimelineQuickBuffOption[]; quick: TimelineQuickBuffOption[] } {
  interface BuffAccumulator {
    option: TimelineQuickBuffOption;
    parts: BuffEffectPart[];
  }

  const grouped = new Map<string, BuffAccumulator>();
  const rank = createTalentRankReader(project.candidate.actors);
  const profile: BuffViewProfile = options.profile ?? 'timeline-combat';
  const consumedConditionalTargets = collectTeamConsumedConditionalTargets(project.candidate.actors);

  const effectiveActorId = activeActorId || project.candidate.actors[0]?.id || '';
  const activeActor = project.candidate.actors.find(entry => entry.id === effectiveActorId);
  const activeIdentity = buildRecipientIdentity(activeActor?.build);

  const orderedActors = [...project.candidate.actors].sort((a, b) => {
    if (a.id === effectiveActorId) return -1;
    if (b.id === effectiveActorId) return 1;
    return 0;
  });

  for (const actor of orderedActors) {
    const build = actor.build;
    if (!build) continue;
    const actorName = actor.name ?? build.character.identity.name;
    const element = build.character.identity.element;
    const isOwner = actor.id === effectiveActorId;

    for (const grant of grantedBuildEffects(build)) {
      const { effect, entity } = grant;
      const isEvent = effect.trigger.kind === 'event';
      const isConditional = !isEvent && isPermanentConditionalGrant(grant, actor.id);
      if (!isEvent && !isConditional) continue;
      const scope = resolveBuffRecipientScope(effect, entity.calculation.bundle);
      if (!isOwner) {
        if (scope === 'owner' || effect.recipient.role === 'owner') continue;
        if (effect.recipient.role !== 'target'
          && activeIdentity
          && effectRecipientMatches(effect.recipient, actor.id, effectiveActorId, activeIdentity) === false) {
          continue;
        }
      }

      const ref = effect.buff ?? effect.identity;
      const target = effect.target.kind === 'attribute' ? effect.target.attribute.id : effect.target.port;
      const card = entity.metadata.calculator?.buffs?.[ref.id];
      if (!isGrantVisibleInView(grant, profile, consumedConditionalTargets)) continue;

      const key = `${actor.id}/${definitionKey(ref)}`;
      const part = describeBuffEffectPart(effect, build, entity, rank);
      const controls = calculatorEffectControls(effect, entity.calculation.bundle, actor.id, actor.id, actor.id);
      const durationMs = effect.lifetime.kind === 'interval' ? effect.lifetime.durationMs : undefined;
      const isHandoff = isFieldHandoffEffect(effect);

      const character = build.character;
      const castSelectors = isEvent && effect.trigger.kind === 'event'
        ? buffEventSelectors(effect.trigger.selector).filter(branch => branch.kinds.includes('action') && !branch.observation)
        : [];
      const matchedCastSkills = castSelectors.length
        ? character.talents.filter(t => castSelectors.some(branch => (!branch.skillIds || branch.skillIds.includes(t.id))
          && (!branch.categories || branch.categories.includes(t.category))))
        : [];
      const castCategoryLabels = [...new Set(matchedCastSkills.map(t => ({ normal: '普通攻击', skill: '元素战技', burst: '元素爆发' }[t.category])))];
      const autoNoteBase = describeBuffAutoNote(effect, entity, {
        castSkillName: matchedCastSkills.length === 1 ? matchedCastSkills[0].name : undefined,
        castCategories: matchedCastSkills.length > 1 ? castCategoryLabels : undefined,
        hp: controls.hp,
        hasStacks: Boolean(controls.stacks),
      });
      const formulaHint = part.autoScale?.formulaHint;
      const autoNote = formulaHint && !autoNoteBase.includes(formulaHint)
        ? (autoNoteBase ? `${formulaHint}；${autoNoteBase}` : formulaHint)
        : autoNoteBase;
      const note = card?.note || autoNote || undefined;

      const existing = grouped.get(key);
      if (existing) {
        existing.parts.push(part);
        existing.option.effectParts.push(part);
        if (card?.note) existing.option.note = card.note;
        else if (!existing.option.note && note) existing.option.note = note;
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
        if (existing.option.recipientScope === 'owner' && scope !== 'owner') {
          existing.option.recipientScope = scope;
        }
        continue;
      }

      const { label, originLabel, originTag, originKind } = resolveBuildBuffDisplayName(grant, actorName);
      const portrait = character.derivedFrom?.id ?? character.id;
      const icon: CalculatorBuff['icon'] = entity.kind === 'weapon-definition'
        ? { kind: 'weapons', id: entity.id }
        : entity.kind === 'artifact-set-definition'
          ? { kind: 'artifacts', id: entity.id }
          : grant.constellation
            ? { kind: 'constellations', id: `${portrait}-c${grant.constellation.rank}` }
            : grant.passive
              ? { kind: 'skills', id: `${portrait}-passive${character.passives.indexOf(grant.passive) + 1}` }
              : grant.talent
                ? { kind: 'skills', id: `${portrait}-combat${{ normal: 1, skill: 2, burst: 3 }[grant.talent.category]}` }
                : { kind: 'characters', id: portrait };
      const officialName = grant.passive?.name
        ?? grant.constellation?.name
        ?? grant.talent?.name
        ?? originLabel;
      const option: TimelineQuickBuffOption = {
        key,
        actorId: actor.id,
        actorName,
        element,
        ref,
        effectIdentity: effect.identity,
        label,
        name: officialName,
        ...(card?.alias && card.alias !== officialName ? { alias: card.alias } : {}),
        ...(card?.code ? { code: card.code } : {}),
        ...(note ? { note } : {}),
        target,
        effectParts: [part],
        icon,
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
        valueText: '',
        summary: '',
      };
      grouped.set(key, { option, parts: [part] });
    }
  }

  // Global buffs: conditional/timed elemental resonances (Cryo, Geo, Dendro), Moonsign gleam, Superconduct & Stellar-Conduct polar field.
  const members = project.candidate.actors;
  const globalSources: { ownerId: string; grant: ReturnType<typeof grantedBuildEffects>[number]; globalKind: 'resonance' | 'gleam' | 'field'; label: string }[] = [];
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
    const ownerActor = members.find(member => member.id === ownerId);
    const build = ownerActor?.build;
    if (!build) continue;
    const { effect, entity } = grant;
    const isEvent = effect.trigger.kind === 'event';
    const isConditional = !isEvent && isPermanentConditionalGrant(grant, ownerId);
    if (!isEvent && !isConditional) continue;

    const ref = effect.buff ?? effect.identity;
    const target = effect.target.kind === 'attribute' ? effect.target.attribute.id : effect.target.port;
    if (!isGrantVisibleInView(grant, profile, consumedConditionalTargets)) continue;

    const key = `${ownerId}/${definitionKey(ref)}`;
    const part = describeBuffEffectPart(effect, build, entity, rank);
    const controls = calculatorEffectControls(effect, entity.calculation.bundle, ownerId, ownerId, ownerId);
    const durationMs = effect.lifetime.kind === 'interval' ? effect.lifetime.durationMs : undefined;
    const scope: BuffRecipientScope = effect.recipient.role === 'target' ? 'target' : 'team';
    const note = describeBuffAutoNote(effect, entity, {
      resonance: globalKind === 'resonance' ? globalName : undefined,
      gleam: globalKind === 'gleam' ? globalName : undefined,
      hasStacks: Boolean(controls.stacks),
    }) || undefined;

    const existing = grouped.get(key);
    if (existing) {
      existing.parts.push(part);
      existing.option.effectParts.push(part);
      if (!existing.option.note && note) existing.option.note = note;
      if (isEvent) existing.option.triggerKind = 'event';
      if (durationMs !== undefined && (!existing.option.durationMs || durationMs > existing.option.durationMs)) {
        existing.option.durationMs = durationMs;
        existing.option.defaultDurationMs = durationMs;
      }
      if (controls.stacks && !existing.option.stackKey) {
        existing.option.stackKey = controls.stacks.key;
        existing.option.maxStacks = controls.stacks.max;
      }
      if (existing.option.recipientScope !== 'team' && scope === 'team') {
        existing.option.recipientScope = 'team';
      }
      continue;
    }

    const resElement = globalKind === 'resonance'
      ? /^resonance\.(pyro|hydro|cryo|dendro|geo|anemo|electro)\b/.exec(ref.id)?.[1]
      : undefined;
    const icon: CalculatorBuff['icon'] = globalKind === 'field'
      ? { kind: 'elements', id: 'cryo' }
      : globalKind === 'resonance'
        ? (resElement ? { kind: 'elements', id: resElement } : { kind: 'buffs', id: 'crystal-link-all' })
        : { kind: 'buffs', id: 'crystal-link-all' };
    const originTag = globalKind === 'field'
      ? (ref.id === 'reaction.superconduct.physical-resistance' ? '反应' : '领域')
      : globalKind === 'resonance' ? '共鸣' : '满辉';
    const originLabel = globalKind === 'field'
      ? (ref.id === 'reaction.superconduct.physical-resistance' ? '超导' : '星超导')
      : globalKind === 'resonance' ? '元素共鸣' : '月兆满辉';

    const option: TimelineQuickBuffOption = {
      key,
      actorId: ownerId,
      actorName: originLabel,
      element: (resElement as Element | undefined) ?? (globalKind === 'field' ? 'cryo' : build.character.identity.element),
      ref,
      effectIdentity: effect.identity,
      label: globalName,
      name: globalName,
      ...(note ? { note } : {}),
      target,
      effectParts: [part],
      icon,
      originLabel,
      originTag,
      originKind: 'public',
      globalKind,
      triggerKind: isEvent ? 'event' : 'conditional',
      recipientScope: scope,
      durationMs,
      defaultDurationMs: durationMs ?? DEFAULT_CONDITIONAL_BUFF_DURATION_MS,
      explicit: effect.application === 'explicit',
      ...(controls.stacks ? { stackKey: controls.stacks.key, maxStacks: controls.stacks.max } : {}),
      valueText: '',
      summary: '',
    };
    grouped.set(key, { option, parts: [part] });
  }

  const list: TimelineQuickBuffOption[] = [];
  for (const { option, parts } of grouped.values()) {
    const effectDesc = formatMergedEffectParts(parts);
    const scopeText = scopeTextMap[option.recipientScope];
    const timingText = option.durationMs
      ? `${(option.durationMs / 1000).toFixed(1).replace(/\.0$/, '')}s`
      : undefined;
    const stackText = option.maxStacks ? `至多${option.maxStacks}层` : undefined;
    option.valueText = [effectDesc || undefined, timingText, stackText].filter(Boolean).join(' / ');
    option.summary = [
      `${option.actorName} ${option.originTag}`,
      effectDesc || undefined,
      [timingText, scopeText, stackText].filter(Boolean).join(' '),
    ].filter(Boolean).join(' / ');
    list.push(option);
  }

  const preferGlobal = Boolean(options.preferGlobal);
  // Prioritize global buffs when focused on the Global Buff Track; otherwise keep character/teammate buffs ahead of global buffs.
  list.sort((a, b) => {
    const aGlobal = a.globalKind ? 1 : 0;
    const bGlobal = b.globalKind ? 1 : 0;
    if (aGlobal !== bGlobal) return preferGlobal ? (bGlobal - aGlobal) : (aGlobal - bGlobal);
    const aOwn = !aGlobal && a.actorId === effectiveActorId ? 1 : 0;
    const bOwn = !bGlobal && b.actorId === effectiveActorId ? 1 : 0;
    const aEvent = a.triggerKind === 'event' ? 1 : 0;
    const bEvent = b.triggerKind === 'event' ? 1 : 0;
    const aShared = a.recipientScope !== 'owner' ? 1 : 0;
    const bShared = b.recipientScope !== 'owner' ? 1 : 0;
    return (bOwn - aOwn) || (bEvent - aEvent) || (bShared - aShared);
  });

  // When focused on the Global Buff Track, quick shortcuts show ONLY global buffs (never mixed with character buffs).
  const quickPool = preferGlobal ? list.filter(item => Boolean(item.globalKind)) : list;
  const quick = quickPool.slice(0, QUICK_SLOT_KEYS.length).map((item, index) => ({
    ...item,
    shortcutKey: QUICK_SLOT_KEYS[index],
  }));

  return { all: list, quick };
}
