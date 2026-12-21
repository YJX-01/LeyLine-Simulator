import {
  buildRecipientIdentity,
  effectRecipientMatches,
  grantedBuildEffects,
} from '@leyline/engine';
import {
  buffEventSelectors,
  createTalentRankReader,
  definitionKey,
  type EvaluationResult,
  type Project,
  type QuantityUnit,
} from '@leyline/schema';
import {
  buffFactNames,
  buffOriginTone,
  buffScopeInfo,
  buffTargetLabel,
  buffValueTone,
  calculatorEffectControls,
  describeBuffAutoNote,
  describeBuffEffectPart,
  entityFactLabel,
  formatMergedEffectParts,
  resolveBuffRecipientScope,
  type CalculatorBuff,
  type CardTone,
} from '../../calculator';
import { actorLabel, formatRecordLabel } from '../../shared/workbench-labels';
import { resolveBuildBuffDisplayName } from '../actions/timeline-quick-options';
import { collectActorTimelineGrants, resolveTimelineBuff } from '../editing/buff-edit';
import { stripSeparatorDot } from '../nle/layers';
import type { ProjectedBuffBar } from '../projection/buff-bars';
import { collectPointEffectValues, formatContributionAmount } from './inspector-format';

export interface TimelineBuffCardView {
  name: string;
  alias?: string;
  code?: string;
  source: string;
  originTag: string;
  originTone: CardTone;
  scopeTag?: string;
  scopeTone?: CardTone;
  note?: string;
  valueText?: string;
  valueTone: CardTone;
  icon: CalculatorBuff['icon'];
}

export interface TimelineBuffInspection {
  bar: ProjectedBuffBar;
  label: string;
  sourceLabel: string;
  originTag: string;
  recipientSummary: string;
  startMs: number;
  endMs: number;
  durationMs: number;
  maxDurationMs?: number;
  contributions: { label: string; value: string }[];
  ruleDescription: string;
  card: TimelineBuffCardView;
  disabled: boolean;
  canToggleDisable: boolean;
  isConfirmedRecord: boolean;
  parentRecordId?: string;
  parentRecordLabel?: string;
  triggerRecordId?: string;
  triggerRecordLabel?: string;
  stackSpec?: { key: string; label: string; max: number; value: number };
  handoffSpec?: { recipientId: string; candidates: { id: string; name: string }[] };
  recipientSpec?: {
    recipientId: string;
    label: string;
    candidates: { id: string; name: string }[];
    canSplit: boolean;
  };
  revisionSpec?: { instanceId: string; unit: QuantityUnit; currentValue: number | undefined };
}

export function buildTimelineBuffInspection(
  project: Project,
  result: EvaluationResult | undefined,
  bar: ProjectedBuffBar,
): TimelineBuffInspection {
  const owner = project.candidate.actors.find(actor => actor.id === bar.ownerId);
  const ownerName = owner?.name ?? owner?.build?.character.identity.name ?? bar.ownerName;
  const buffEntry = bar.recordId
    ? project.buffs?.find(entry => entry.id === bar.recordId)
    : undefined;
  const parentRecord = buffEntry?.parentId
    ? project.timeline.find(entry => entry.id === buffEntry.parentId)
    : undefined;
  const sourceRecord = !buffEntry && bar.recordId
    ? project.timeline.find(entry => entry.id === bar.recordId)
    : undefined;
  const resolvedBuff = buffEntry ? resolveTimelineBuff(project, buffEntry) : null;
  const rank = createTalentRankReader(project.candidate.actors);

  let originTag = bar.globalKind === 'field'
    ? '领域'
    : bar.category === 'weapon'
      ? '武器'
      : bar.category === 'artifact'
        ? '圣遗物'
        : bar.category === 'resonance'
          ? '共鸣'
          : bar.category === 'gleam'
            ? '满辉'
            : bar.category === 'scene'
              ? '场景'
              : '角色';
  let sourceLabel = bar.globalKind ? bar.ownerName : ownerName;
  let ruleDescription = '';
  let maxDurationMs = resolvedBuff?.maxDurationMs;

  const matchedGrants = resolvedBuff?.grants ?? collectActorTimelineGrants(project, bar.ownerId)
    .filter(({ grant }) => {
      const ref = grant.effect.buff ?? grant.effect.identity;
      return (bar.effectRef && (definitionKey(ref) === definitionKey(bar.effectRef) || definitionKey(grant.effect.identity) === definitionKey(bar.effectRef)))
        || bar.instanceIds.some(id => id.includes(JSON.stringify(ref.id)) || id.includes(JSON.stringify(grant.effect.identity.id)));
    })
    .map(entry => entry.grant);

  const primaryGrant = matchedGrants[0];
  let cardName = bar.label;
  let cardAlias: string | undefined;
  let cardCode: string | undefined;
  let cardNote: string | undefined;
  let cardSource = ownerName;
  let cardOriginTone: CardTone = buffOriginTone({
    category: bar.category,
    originTag,
  });
  let cardValueTone: CardTone = 'anemo';
  let cardScope = buffScopeInfo(bar.scope);
  let cardIcon: CalculatorBuff['icon'] = {
    kind: 'characters',
    id: owner?.build?.character.derivedFrom?.id ?? owner?.build?.character.id ?? 'elementalMastery',
  };

  if (primaryGrant && owner?.build) {
    const build = owner.build;
    const character = build.character;
    const isGlobalGrant = Boolean(bar.globalKind || primaryGrant.resonance || primaryGrant.field || primaryGrant.gleam);
    const display = resolveBuildBuffDisplayName(primaryGrant, ownerName);
    const ref = primaryGrant.effect.buff ?? primaryGrant.effect.identity;
    const metaCard = isGlobalGrant ? undefined : primaryGrant.entity.metadata.calculator?.buffs?.[ref.id];
    const globalOriginTag = primaryGrant.field || bar.globalKind === 'field'
      ? '领域'
      : primaryGrant.resonance || bar.globalKind === 'resonance'
        ? '共鸣'
        : primaryGrant.gleam || bar.globalKind === 'gleam'
          ? '满辉'
          : '场景';
    const globalSource = primaryGrant.field || bar.globalKind === 'field'
      ? '星超导'
      : primaryGrant.resonance || bar.globalKind === 'resonance'
        ? '元素共鸣'
        : primaryGrant.gleam || bar.globalKind === 'gleam'
          ? '月兆满辉'
          : '场景效果';
    originTag = isGlobalGrant ? globalOriginTag : display.originTag;
    sourceLabel = isGlobalGrant
      ? globalSource
      : (display.originLabel === ownerName ? `${ownerName} ${display.originTag}` : `${ownerName} ${display.originLabel}`);
    cardSource = isGlobalGrant ? globalSource : display.originLabel;

    const parts = matchedGrants.map(g => describeBuffEffectPart(g.effect, build, g.entity, rank));
    ruleDescription = stripSeparatorDot(formatMergedEffectParts(parts));
    if (maxDurationMs === undefined) {
      const durations = matchedGrants.flatMap(g => g.effect.lifetime.kind === 'interval' ? [g.effect.lifetime.durationMs] : []);
      if (durations.length) maxDurationMs = Math.max(...durations);
    }

    const officialName = isGlobalGrant
      ? (primaryGrant.field ?? primaryGrant.resonance ?? primaryGrant.gleam ?? bar.label)
      : (primaryGrant.passive?.name
        ?? primaryGrant.constellation?.name
        ?? primaryGrant.talent?.name
        ?? display.originLabel);
    cardName = officialName;
    if (!isGlobalGrant) {
      if (metaCard?.alias && metaCard.alias !== officialName) cardAlias = metaCard.alias;
      else if (display.label !== officialName) cardAlias = display.label;
      cardCode = metaCard?.code;
    }

    const controls = calculatorEffectControls(
      primaryGrant.effect,
      primaryGrant.entity.calculation.bundle,
      bar.ownerId,
      bar.ownerId,
      bar.ownerId,
      build.constellation,
    );
    const isEvent = primaryGrant.effect.trigger.kind === 'event';
    const castSelectors = !isGlobalGrant && isEvent && primaryGrant.effect.trigger.kind === 'event'
      ? buffEventSelectors(primaryGrant.effect.trigger.selector).filter(branch => branch.kinds.includes('action') && !branch.observation)
      : [];
    const matchedCastSkills = castSelectors.length
      ? character.talents.filter(t => castSelectors.some(branch => (!branch.skillIds || branch.skillIds.includes(t.id))
        && (!branch.categories || branch.categories.includes(t.category))))
      : [];
    const castCategoryLabels = [...new Set(matchedCastSkills.map(t => ({ normal: '普通攻击', skill: '元素战技', burst: '元素爆发' }[t.category])))];
    const autoNoteBase = describeBuffAutoNote(primaryGrant.effect, primaryGrant.entity, {
      castSkillName: matchedCastSkills.length === 1 ? matchedCastSkills[0].name : undefined,
      castCategories: matchedCastSkills.length > 1 ? castCategoryLabels : undefined,
      hp: controls.hp,
      resonance: primaryGrant.resonance,
      gleam: primaryGrant.gleam,
      hasStacks: Boolean(controls.stacks),
    });
    const formulaHint = parts[0]?.autoScale?.formulaHint;
    const autoNote = formulaHint && !autoNoteBase.includes(formulaHint)
      ? (autoNoteBase ? `${formulaHint}；${autoNoteBase}` : formulaHint)
      : autoNoteBase;
    cardNote = metaCard?.note || autoNote || undefined;

    const portrait = character.derivedFrom?.id ?? character.id;
    const resElement = primaryGrant.resonance
      ? /^resonance\.(pyro|hydro|cryo|dendro|geo|anemo|electro)\b/.exec(ref.id)?.[1]
      : undefined;
    cardIcon = isGlobalGrant
      ? (primaryGrant.field || bar.globalKind === 'field'
        ? { kind: 'elements', id: 'cryo' }
        : resElement
          ? { kind: 'elements', id: resElement }
          : { kind: 'buffs', id: 'crystal-link-all' })
      : primaryGrant.entity.kind === 'weapon-definition'
        ? { kind: 'weapons', id: primaryGrant.entity.id }
        : primaryGrant.entity.kind === 'artifact-set-definition'
          ? { kind: 'artifacts', id: primaryGrant.entity.id }
          : primaryGrant.constellation
            ? { kind: 'constellations', id: `${portrait}-c${primaryGrant.constellation.rank}` }
            : primaryGrant.passive
              ? { kind: 'skills', id: `${portrait}-passive${character.passives.indexOf(primaryGrant.passive) + 1}` }
              : primaryGrant.talent
                ? { kind: 'skills', id: `${portrait}-combat${{ normal: 1, skill: 2, burst: 3 }[primaryGrant.talent.category]}` }
                : { kind: 'characters', id: portrait };

    const isMixedOwnerAndTeammates = matchedGrants.some(g => g.effect.recipient.role === 'owner')
      && matchedGrants.some(g => g.effect.recipient.role === 'team' && Boolean(g.effect.recipient.excludeOwner));
    const resolvedScope = isGlobalGrant
      ? bar.scope
      : isMixedOwnerAndTeammates
        ? 'specific'
        : resolveBuffRecipientScope(primaryGrant.effect, primaryGrant.entity.calculation.bundle);
    cardScope = buffScopeInfo(resolvedScope);
    const target = primaryGrant.effect.target.kind === 'attribute' ? primaryGrant.effect.target.attribute.id : primaryGrant.effect.target.port;
    cardOriginTone = buffOriginTone({
      category: bar.category,
      originTag,
      icon: cardIcon,
    });
    cardValueTone = buffValueTone({
      target,
      modifiers: [],
      effectParts: parts,
    }, !bar.disabled);
  }

  const isMixedOwnerAndTeammates = matchedGrants.some(g => g.effect.recipient.role === 'owner')
    && matchedGrants.some(g => g.effect.recipient.role === 'team' && Boolean(g.effect.recipient.excludeOwner));

  // Recipient summary
  let recipientSummary = actorLabel(project, bar.recipientId);
  if (bar.globalKind) {
    recipientSummary = bar.scope === 'target' ? '怪物（减益）' : '全队';
  } else if (resolvedBuff?.recipientId) {
    recipientSummary = actorLabel(project, resolvedBuff.recipientId);
  } else if (isMixedOwnerAndTeammates) {
    recipientSummary = `自身（${ownerName}）与领域内场上队友`;
  } else if (bar.scope === 'target') {
    recipientSummary = '怪物（减益）';
  } else if (bar.scope === 'on-field') {
    recipientSummary = bar.recipientName || actorLabel(project, bar.recipientId) || '前台角色';
  } else if (bar.scope === 'team' || bar.scope === 'specific') {
    const eligible = project.candidate.actors.filter(actor => {
      if (!matchedGrants.length) return true;
      return matchedGrants.some(g =>
        effectRecipientMatches(g.effect.recipient, bar.ownerId, actor.id, buildRecipientIdentity(actor.build)) !== false,
      );
    });
    recipientSummary = bar.scope === 'team' && eligible.length === project.candidate.actors.length
      ? '全队'
      : bar.scope === 'specific' && bar.recipientName
        ? bar.recipientName
        : eligible.map(a => actorLabel(project, a.id)).join('、') || (bar.scope === 'team' ? '全队' : '特定队员');
  } else {
    recipientSummary = `自身（${ownerName}）`;
  }

  // Collect actual evaluated numeric contributions across damage points covered by this buff
  const targetInstanceIds = new Set(bar.instanceIds);
  const contributionMap = new Map<string, { label: string; value: string }>();
  const effectInstancesById = new Map((result?.effectInstances ?? []).map(entry => [entry.id, entry]));

  for (const point of result?.points ?? []) {
    const hitRecord = project.timeline.find(entry => entry.id === point.id);
    if (!hitRecord || hitRecord.timeMs < bar.startMs || hitRecord.timeMs > bar.endMs) continue;
    for (const entry of collectPointEffectValues(point)) {
      if (!targetInstanceIds.has(entry.instanceId)) continue;
      if (entry.value == null || !Number.isFinite(entry.value)) continue;
      const grant = matchedGrants.find(g => g.effect.identity.id === entry.modifierId);
      const targetId = grant
        ? (grant.effect.target.kind === 'attribute' ? grant.effect.target.attribute.id : grant.effect.target.port)
        : effectInstancesById.get(entry.instanceId)?.modifiers?.find(m => m.definition === entry.modifierId)?.attribute
          ?? effectInstancesById.get(entry.instanceId)?.attribute
          ?? entry.modifierId;
      const key = `${targetId}`;
      if (!contributionMap.has(key)) {
        contributionMap.set(key, {
          label: buffTargetLabel(targetId),
          value: formatContributionAmount(targetId, entry.value, entry.unit),
        });
      }
    }
  }

  const contributions = [...contributionMap.values()];
  const evaluatedValueText = contributions.length
    ? contributions.map(item => `${item.label} ${item.value}`).join(' / ')
    : ruleDescription || undefined;

  let stackSpec: TimelineBuffInspection['stackSpec'];
  if (resolvedBuff?.stackControl && buffEntry) {
    const raw = buffEntry.facts?.[resolvedBuff.stackControl.key];
    const fallback = resolvedBuff.stackControl.defaultValue ?? resolvedBuff.stackControl.max;
    const val = raw?.kind === 'quantity' ? raw.value : fallback;
    stackSpec = {
      key: resolvedBuff.stackControl.key,
      label: stripSeparatorDot(entityFactLabel(project.candidate.actors, resolvedBuff.stackControl.key, owner) ?? buffFactNames[resolvedBuff.stackControl.key] ?? '层数'),
      max: resolvedBuff.stackControl.max,
      value: val,
    };
  }

  let handoffSpec: TimelineBuffInspection['handoffSpec'];
  let recipientSpec: TimelineBuffInspection['recipientSpec'];
  if (buffEntry && !isMixedOwnerAndTeammates && (resolvedBuff?.supportsRecipient || bar.scope === 'on-field' || bar.scope === 'specific')) {
    const excludeOwner = Boolean(
      resolvedBuff?.isHandoff
      || matchedGrants.some(g => g.effect.recipient.role === 'team' && g.effect.recipient.excludeOwner),
    );
    const filteredActors = project.candidate.actors.filter(actor => {
      if (excludeOwner && actor.id === bar.ownerId) return false;
      if (bar.scope === 'specific' && matchedGrants.length) {
        return matchedGrants.some(g =>
          effectRecipientMatches(g.effect.recipient, bar.ownerId, actor.id, buildRecipientIdentity(actor.build)) !== false,
        );
      }
      return true;
    });
    const candidates = (filteredActors.length ? filteredActors : project.candidate.actors)
      .map(actor => ({ id: actor.id, name: actorLabel(project, actor.id) }));
    const recipientId = buffEntry.recipientId ?? bar.recipientId ?? candidates[0]?.id ?? '';
    if (candidates.length) {
      recipientSpec = {
        recipientId,
        label: bar.scope === 'on-field' ? '前台受益队员' : resolvedBuff?.isHandoff ? '接力受益队员' : '受益队员',
        candidates,
        canSplit: bar.endMs - bar.startMs >= 2 && candidates.length > 1,
      };
      if (resolvedBuff?.isHandoff) {
        handoffSpec = { recipientId, candidates };
      }
    }
  }

  let revisionSpec: TimelineBuffInspection['revisionSpec'];
  const primaryEngineInst = bar.instanceIds.map(id => effectInstancesById.get(id)).find(Boolean);
  if (primaryEngineInst && (!primaryEngineInst.modifiers || primaryEngineInst.modifiers.length === 1)) {
    const rev = project.effectRevisions?.find(entry => entry.instanceId === primaryEngineInst.id);
    revisionSpec = {
      instanceId: primaryEngineInst.id,
      unit: primaryEngineInst.modifiers?.[0]?.unit ?? primaryEngineInst.unit,
      currentValue: rev?.value?.value,
    };
  }

  const triggerRecord = parentRecord ?? sourceRecord;
  const parentRecordLabel = parentRecord ? stripSeparatorDot(formatRecordLabel(project, parentRecord)) : undefined;
  const canToggleDisable = Boolean(buffEntry || bar.instanceIds.some(id => effectInstancesById.has(id)));

  return {
    bar,
    label: bar.label,
    sourceLabel,
    originTag,
    recipientSummary,
    startMs: bar.startMs,
    endMs: bar.endMs,
    durationMs: Math.max(0, bar.endMs - bar.startMs),
    maxDurationMs,
    contributions,
    ruleDescription,
    card: {
      name: cardName,
      ...(cardAlias ? { alias: cardAlias } : {}),
      ...(cardCode ? { code: cardCode } : {}),
      source: cardSource,
      originTag,
      originTone: bar.disabled ? 'neutral' : cardOriginTone,
      scopeTag: cardScope?.label,
      scopeTone: bar.disabled ? 'neutral' : cardScope?.tone,
      ...(cardNote ? { note: cardNote } : {}),
      ...(evaluatedValueText ? { valueText: evaluatedValueText } : {}),
      valueTone: bar.disabled ? 'neutral' : cardValueTone,
      icon: cardIcon,
    },
    disabled: bar.disabled,
    canToggleDisable,
    isConfirmedRecord: Boolean(buffEntry),
    parentRecordId: parentRecord?.id,
    parentRecordLabel,
    triggerRecordId: triggerRecord?.id,
    triggerRecordLabel: triggerRecord ? stripSeparatorDot(formatRecordLabel(project, triggerRecord)) : undefined,
    stackSpec,
    handoffSpec,
    recipientSpec,
    revisionSpec,
  };
}
