import {
  buildRecipientIdentity,
  calculatorEffectControls,
  classifyEffectRecipientScope,
  collectActorSpawnedBuffKeys,
  collectActorStateKeys,
  collectTeamConsumedConditionalTargets,
  effectRecipientMatches,
  grantedBuildEffects,
  grantedGleamEffects,
  grantedPolarFieldEffects,
  grantedResonances,
  isFieldHandoff,
  isGrantVisibleInView,
  isHitInputOwnedGrant,
  isPermanentConditionalGrant,
  isStateTrackOwnedGrant,
  type BuffRecipientScope,
} from '@leyline/engine';
import {
  createTalentRankReader,
  definitionKey,
  type Build,
  type BuffViewProfile,
  type Project,
} from '@leyline/schema';
import {
  calculatorHitChoices,
  describeBuffEffectPart,
  filterExclusivePriorityGrants,
  resolveGlobalBuffLabel,
  resolveGrantDisplayNote,
  resolveGrantMeta,
  summarizeBuffGrantsForTimeline,
  type CalculatorHitChoice,
  type GrantWithBuild,
  type QuickBuffOption,
} from '../../../../entities/combat';
import { DEFAULT_CONDITIONAL_BUFF_DURATION_MS } from '../../../../entities/project/timeline';

const QUICK_SLOT_KEYS = ['5', '6', '7', '8', '9', '0'] as const;
const scopeTextMap: Record<BuffRecipientScope, string> = {
  owner: '自身', team: '全队', 'on-field': '前台', target: '怪物', specific: '特定',
};

type TimelineGrant = ReturnType<typeof grantedBuildEffects>[number];
type TimelineGlobalKind = 'resonance' | 'gleam' | 'field';
type RankReader = ReturnType<typeof createTalentRankReader>;

interface GroupedTimelineBuff {
  option: QuickBuffOption;
  grants: GrantWithBuild[];
  noteGrant: GrantWithBuild;
  noteControls: Pick<ReturnType<typeof calculatorEffectControls>, 'hp' | 'stacks'>;
  explicitCardNote?: string;
  globalKind?: TimelineGlobalKind;
  globalLabel?: string;
}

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

function resolveGlobalOptionLabel(grant: TimelineGrant, globalKind: TimelineGlobalKind, ownerName: string): string {
  const refId = (grant.effect.buff ?? grant.effect.identity).id;
  if (globalKind === 'resonance') {
    return resolveGlobalBuffLabel(refId, grant.resonance ?? '元素共鸣', undefined, 'resonance');
  }
  if (globalKind === 'field') {
    return resolveGlobalBuffLabel(refId, grant.field ?? '极星辉域', undefined, 'field');
  }
  return resolveGlobalBuffLabel(refId, grant.gleam ?? '月兆·满辉', ownerName, 'gleam');
}

function appendGroupedTimelineBuffGrant(
  grouped: Map<string, GroupedTimelineBuff>,
  params: {
    project: Project;
    ownerId: string;
    ownerName: string;
    build: Build;
    grant: TimelineGrant;
    rank: RankReader;
    globalKind?: TimelineGlobalKind;
    scope?: BuffRecipientScope;
  },
): void {
  const { project, ownerId, ownerName, build, grant, rank, globalKind } = params;
  const { effect, entity } = grant;
  const ref = effect.buff ?? effect.identity;
  const key = `${ownerId}/${definitionKey(ref)}`;
  const isEvent = effect.trigger.kind === 'event';
  const durationMs = effect.lifetime.kind === 'interval' ? effect.lifetime.durationMs : undefined;
  const controls = calculatorEffectControls(
    effect,
    entity.calculation.bundle,
    ownerId,
    ownerId,
    ownerId,
    build.constellation,
  );
  const grantWithBuild: GrantWithBuild = { ...grant, build };
  const part = describeBuffEffectPart(effect, build, entity, rank, { ownerId, members: project.candidate.actors });
  const card = globalKind ? undefined : entity.metadata.calculator?.buffs?.[ref.id];
  const isHandoff = !globalKind && isFieldHandoff(effect);
  const meta = resolveGrantMeta(grantWithBuild, {
    ownerName,
    includeGleamOwner: globalKind === 'gleam',
    globalKind,
  });
  const scope: BuffRecipientScope = params.scope ?? (globalKind ? (effect.recipient.role === 'target' ? 'target' : 'team') : meta.scope);

  const existing = grouped.get(key);
  if (existing) {
    existing.grants.push(grantWithBuild);
    existing.option.display.effectParts.push(part);
    if (card?.note) existing.explicitCardNote = card.note;
    if (!existing.noteControls.hp && controls.hp) existing.noteControls.hp = controls.hp;
    if (!existing.noteControls.stacks && controls.stacks) existing.noteControls.stacks = controls.stacks;
    if (isEvent) existing.option.triggerKind = 'event';
    if (durationMs !== undefined && (!existing.option.durationMs || durationMs > existing.option.durationMs)) {
      existing.option.durationMs = durationMs;
      existing.option.defaultDurationMs = durationMs;
    }
    if (isHandoff) existing.option.isHandoff = true;
    if (controls.stacks && !existing.option.stacks) {
      existing.option.stacks = { key: controls.stacks.key, max: controls.stacks.max };
    }
    if (globalKind) {
      if (existing.option.recipientScope !== 'team' && scope === 'team') existing.option.recipientScope = scope;
    } else if (existing.option.recipientScope === 'owner' && scope !== 'owner') {
      existing.option.recipientScope = scope;
    }
    return;
  }

  const target = effect.target.kind === 'attribute' ? effect.target.attribute.id : effect.target.port;
  const globalLabel = globalKind ? resolveGlobalOptionLabel(grant, globalKind, ownerName) : undefined;
  const label = globalKind ? (globalLabel ?? meta.name) : (meta.alias ?? meta.name);
  grouped.set(key, {
    option: {
      key,
      actorId: ownerId,
      actorName: globalKind ? meta.originLabel : ownerName,
      ref,
      effectIdentity: effect.identity,
      label,
      ...(globalKind ? { globalKind } : {}),
      triggerKind: isEvent ? 'event' : 'conditional',
      recipientScope: scope,
      durationMs,
      defaultDurationMs: durationMs ?? DEFAULT_CONDITIONAL_BUFF_DURATION_MS,
      ...(isHandoff ? { isHandoff: true } : {}),
      ...(controls.stacks ? { stacks: { key: controls.stacks.key, max: controls.stacks.max } } : {}),
      display: {
        name: globalKind ? label : meta.name,
        ...(meta.alias ? { alias: meta.alias } : {}),
        ...(meta.code ? { code: meta.code } : {}),
        target,
        effectParts: [part],
        icon: meta.icon,
        originLabel: meta.originLabel,
        originTag: meta.originTag,
        originKind: meta.originKind,
        valueText: '',
        summary: '',
      },
    },
    grants: [grantWithBuild],
    noteGrant: grantWithBuild,
    noteControls: { hp: controls.hp, stacks: controls.stacks },
    ...(card?.note ? { explicitCardNote: card.note } : {}),
    ...(globalKind ? { globalKind } : {}),
    ...(globalLabel ? { globalLabel } : {}),
  });
}

function appendGlobalTimelineBuffChoices(
  project: Project,
  grouped: Map<string, GroupedTimelineBuff>,
  rank: RankReader,
  profile: BuffViewProfile,
  consumedConditionalTargets: ReturnType<typeof collectTeamConsumedConditionalTargets>,
): void {
  const members = project.candidate.actors;
  const globalSources: { ownerId: string; grant: TimelineGrant; globalKind: TimelineGlobalKind }[] = [];
  const resonances = grantedResonances(members);
  if (resonances) {
    for (const grant of resonances.grants) {
      globalSources.push({ ownerId: resonances.ownerId, grant, globalKind: 'resonance' });
    }
  }
  const polarField = grantedPolarFieldEffects(members);
  if (polarField) {
    for (const grant of polarField.grants) {
      globalSources.push({ ownerId: polarField.ownerId, grant, globalKind: 'field' });
    }
  }
  for (const [ownerId, grants] of grantedGleamEffects(members)) {
    for (const grant of grants) {
      globalSources.push({ ownerId, grant, globalKind: 'gleam' });
    }
  }

  for (const { ownerId, grant, globalKind } of globalSources) {
    const ownerActor = members.find(member => member.id === ownerId);
    const build = ownerActor?.build;
    if (!build) continue;
    const isEvent = grant.effect.trigger.kind === 'event';
    if (!isEvent && !isPermanentConditionalGrant(grant, ownerId)) continue;
    if (!isGrantVisibleInView(grant, profile, consumedConditionalTargets)) continue;
    const ownerName = ownerActor.name ?? build.character.identity.name ?? ownerId;
    appendGroupedTimelineBuffGrant(grouped, { project, ownerId, ownerName, build, grant, rank, globalKind });
  }
}

export function buildTimelineBuffChoices(
  project: Project,
  activeActorId: string,
  options: { preferGlobal?: boolean; profile?: BuffViewProfile } = {},
): { all: QuickBuffOption[]; quick: QuickBuffOption[] } {
  const grouped = new Map<string, GroupedTimelineBuff>();
  const rank = createTalentRankReader(project.candidate.actors);
  const profile: BuffViewProfile = options.profile ?? 'timeline-combat';
  const consumedConditionalTargets = collectTeamConsumedConditionalTargets(project.candidate.actors);
  const effectiveActorId = activeActorId || project.candidate.actors[0]?.id || '';
  const activeIdentity = buildRecipientIdentity(project.candidate.actors.find(entry => entry.id === effectiveActorId)?.build);
  const orderedActors = [...project.candidate.actors].sort((a, b) => (a.id === effectiveActorId ? -1 : b.id === effectiveActorId ? 1 : 0));

  for (const actor of orderedActors) {
    const build = actor.build;
    if (!build) continue;
    const ownerName = actor.name ?? build.character.identity.name;
    const isOwner = actor.id === effectiveActorId;
    const actorStateKeys = collectActorStateKeys(project, actor.id);
    const actorSpawnedBuffKeys = collectActorSpawnedBuffKeys(project, actor.id);
    for (const grant of filterExclusivePriorityGrants(grantedBuildEffects(build))) {
      const { effect, entity } = grant;
      const isEvent = effect.trigger.kind === 'event';
      if (!isEvent && !isPermanentConditionalGrant(grant, actor.id)) continue;
      if (!isEvent && isStateTrackOwnedGrant(grant, actorStateKeys, actorSpawnedBuffKeys)) continue;
      if (!isEvent && isHitInputOwnedGrant(grant)) continue;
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
      appendGroupedTimelineBuffGrant(grouped, {
        project,
        ownerId: actor.id,
        ownerName,
        build,
        grant,
        rank,
        scope,
      });
    }
  }

  appendGlobalTimelineBuffChoices(project, grouped, rank, profile, consumedConditionalTargets);

  const list: QuickBuffOption[] = [];
  for (const entry of grouped.values()) {
    const { option, grants, noteGrant, noteControls, explicitCardNote, globalKind, globalLabel } = entry;
    const summary = summarizeBuffGrantsForTimeline({
      grants,
      rank,
      teamContext: { ownerId: option.actorId, members: project.candidate.actors },
      ownerId: option.actorId,
    });
    const note = resolveGrantDisplayNote(noteGrant, noteGrant.build.character, noteControls, {
      isGlobal: Boolean(globalKind),
      formulaHints: summary.formulaHints,
      resonance: globalKind === 'resonance' ? globalLabel : undefined,
      gleam: globalKind === 'gleam' ? globalLabel : undefined,
      cardNote: explicitCardNote,
    });
    if (note) option.display.note = note;
    const effectDesc = summary.ruleSummary;
    const timingText = option.durationMs ? `${(option.durationMs / 1000).toFixed(1).replace(/\.0$/, '')}s` : undefined;
    const stackText = option.stacks ? `至多${option.stacks.max}层` : undefined;
    const metaTag = [timingText, stackText].filter(Boolean).join(' ');
    if (metaTag) option.display.metaTag = metaTag;
    option.display.valueText = effectDesc || metaTag;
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
