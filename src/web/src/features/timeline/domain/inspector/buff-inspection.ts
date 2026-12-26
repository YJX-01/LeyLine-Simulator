import {
  buildRecipientIdentity,
  calculatorEffectControls,
  effectRecipientMatches,
  resolveBuffRecipientScope,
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
  describeBuffAutoNote,
  describeBuffEffectPart,
  entityFactLabel,
  formatMergedEffectParts,
  type CalculatorBuff,
  type CardTone,
} from '../../../../entities/combat';
import { actorLabel, formatRecordLabel } from '../../../../shared/lib/workbench-labels';
import { resolveBuildBuffDisplayName } from '../actions/timeline-quick-options';
import { collectActorTimelineGrants, resolveTimelineBuff } from '../../../../entities/project/timeline/buff-edit';
import { stripSeparatorDot } from '../../../../entities/project/timeline/layers';
import type { ProjectedBuffBar } from '../projection/buff-bars';
import { collectPointEffectValues, formatContributionAmount } from '../../../../entities/project/timeline/inspector-format';

interface TimelineBuffCardView {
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
  sourceLabel: string;
  recipientSummary: string;
  maxDurationMs?: number;
  card: TimelineBuffCardView;
  canToggleDisable: boolean;
  parentRecordLabel?: string;
  triggerRecordId?: string;
  stackSpec?: { key: string; label: string; max: number; value: number };
  recipientSpec?: {
    recipientId: string;
    label: string;
    candidates: { id: string; name: string }[];
    canSplit: boolean;
  };
  revisionSpec?: { instanceId: string; unit: QuantityUnit; currentValue: number | undefined };
}

const CATEGORY_ORIGIN_TAGS: Record<string, string> = {
  weapon: '武器', artifact: '圣遗物', resonance: '共鸣', gleam: '满辉', scene: '场景',
};
const CAST_CATEGORY_LABELS = { normal: '普通攻击', skill: '元素战技', burst: '元素爆发' } as const;

function resolveGrantIcon(
  grant: ReturnType<typeof collectActorTimelineGrants>[number]['grant'],
  character: NonNullable<Project['candidate']['actors'][number]['build']>['character'],
  isGlobal: boolean,
  globalKind: ProjectedBuffBar['globalKind'],
  refId: string,
): CalculatorBuff['icon'] {
  const portrait = character.derivedFrom?.id ?? character.id;
  if (isGlobal) {
    if (grant.field || globalKind === 'field') return { kind: 'elements', id: 'cryo' };
    const resElement = grant.resonance ? /^resonance\.(pyro|hydro|cryo|dendro|geo|anemo|electro)\b/.exec(refId)?.[1] : undefined;
    return resElement ? { kind: 'elements', id: resElement } : { kind: 'buffs', id: 'crystal-link-all' };
  }
  if (grant.entity.kind === 'weapon-definition') return { kind: 'weapons', id: grant.entity.id };
  if (grant.entity.kind === 'artifact-set-definition') return { kind: 'artifacts', id: grant.entity.id };
  if (grant.constellation) return { kind: 'constellations', id: `${portrait}-c${grant.constellation.rank}` };
  if (grant.passive) return { kind: 'skills', id: `${portrait}-passive${character.passives.indexOf(grant.passive) + 1}` };
  if (grant.talent) return { kind: 'skills', id: `${portrait}-combat${{ normal: 1, skill: 2, burst: 3 }[grant.talent.category]}` };
  return { kind: 'characters', id: portrait };
}

function resolveGrantCardMeta(
  bar: ProjectedBuffBar,
  owner: Project['candidate']['actors'][number] | undefined,
  ownerName: string,
  matchedGrants: readonly ReturnType<typeof collectActorTimelineGrants>[number]['grant'][],
  rank: ReturnType<typeof createTalentRankReader>,
  isMixedOwnerAndTeammates: boolean,
) {
  let originTag = bar.globalKind === 'field' ? '领域' : CATEGORY_ORIGIN_TAGS[bar.category] ?? '角色';
  let sourceLabel = bar.globalKind ? bar.meta.ownerName : ownerName;
  let ruleDescription = '';
  let maxDurationMs: number | undefined;
  let name = bar.label;
  let alias: string | undefined;
  let code: string | undefined;
  let note: string | undefined;
  let source = ownerName;
  let originTone: CardTone = buffOriginTone({ category: bar.category, originTag });
  let valueTone: CardTone = 'anemo';
  let scope = buffScopeInfo(bar.scope);
  let icon: CalculatorBuff['icon'] = { kind: 'characters', id: owner?.build?.character.derivedFrom?.id ?? owner?.build?.character.id ?? 'elementalMastery' };

  const primary = matchedGrants[0];
  if (!primary || !owner?.build) {
    return { originTag, sourceLabel, ruleDescription, maxDurationMs, name, alias, code, note, source, originTone, valueTone, scope, icon };
  }

  const build = owner.build;
  const character = build.character;
  const isGlobal = Boolean(bar.globalKind || primary.resonance || primary.field || primary.gleam);
  const display = resolveBuildBuffDisplayName(primary, ownerName);
  const ref = primary.effect.buff ?? primary.effect.identity;
  const metaCard = isGlobal ? undefined : primary.entity.metadata.calculator?.buffs?.[ref.id];
  const globalMeta = primary.field || bar.globalKind === 'field' ? ['领域', '星超导']
    : primary.resonance || bar.globalKind === 'resonance' ? ['共鸣', '元素共鸣']
    : primary.gleam || bar.globalKind === 'gleam' ? ['满辉', '月兆满辉']
    : ['场景', '场景效果'];

  originTag = isGlobal ? globalMeta[0] : display.originTag;
  source = isGlobal ? globalMeta[1] : display.originLabel;
  sourceLabel = isGlobal ? globalMeta[1] : (display.originLabel === ownerName ? `${ownerName} ${display.originTag}` : `${ownerName} ${display.originLabel}`);

  const parts = matchedGrants.map(g => describeBuffEffectPart(g.effect, build, g.entity, rank));
  ruleDescription = stripSeparatorDot(formatMergedEffectParts(parts));
  const durations = matchedGrants.flatMap(g => g.effect.lifetime.kind === 'interval' ? [g.effect.lifetime.durationMs] : []);
  if (durations.length) maxDurationMs = Math.max(...durations);

  name = isGlobal
    ? (primary.field ?? primary.resonance ?? primary.gleam ?? bar.label)
    : (primary.passive?.name ?? primary.constellation?.name ?? primary.talent?.name ?? display.originLabel);
  if (!isGlobal) {
    if (metaCard?.alias && metaCard.alias !== name) alias = metaCard.alias;
    else if (display.label !== name) alias = display.label;
    code = metaCard?.code;
  }

  const controls = calculatorEffectControls(primary.effect, primary.entity.calculation.bundle, bar.ownerId, bar.ownerId, bar.ownerId, build.constellation);
  const castSelectors = !isGlobal && primary.effect.trigger.kind === 'event'
    ? buffEventSelectors(primary.effect.trigger.selector).filter(b => b.kinds.includes('action') && !b.observation)
    : [];
  const matchedCastSkills = castSelectors.length
    ? character.talents.filter(t => castSelectors.some(b => (!b.skillIds || b.skillIds.includes(t.id)) && (!b.categories || b.categories.includes(t.category))))
    : [];
  const castCategoryLabels = [...new Set(matchedCastSkills.map(t => CAST_CATEGORY_LABELS[t.category]))];
  const autoNoteBase = describeBuffAutoNote(primary.effect, primary.entity, {
    castSkillName: matchedCastSkills.length === 1 ? matchedCastSkills[0].name : undefined,
    castCategories: matchedCastSkills.length > 1 ? castCategoryLabels : undefined,
    hp: controls.hp, resonance: primary.resonance, gleam: primary.gleam, hasStacks: Boolean(controls.stacks),
  });
  const formulaHint = parts[0]?.autoScale?.formulaHint;
  const autoNote = formulaHint && !autoNoteBase.includes(formulaHint) ? (autoNoteBase ? `${formulaHint}；${autoNoteBase}` : formulaHint) : autoNoteBase;
  note = metaCard?.note || autoNote || undefined;
  icon = resolveGrantIcon(primary, character, isGlobal, bar.globalKind, ref.id);
  const resolvedScope = isGlobal
    ? bar.scope
    : isMixedOwnerAndTeammates
      ? 'specific'
      : resolveBuffRecipientScope(primary.effect, primary.entity.calculation.bundle);
  scope = buffScopeInfo(resolvedScope);
  const target = primary.effect.target.kind === 'attribute' ? primary.effect.target.attribute.id : primary.effect.target.port;
  originTone = buffOriginTone({ category: bar.category, originTag, icon });
  valueTone = buffValueTone({ target, modifiers: [], effectParts: parts }, !bar.disabled);
  return { originTag, sourceLabel, ruleDescription, maxDurationMs, name, alias, code, note, source, originTone, valueTone, scope, icon };
}

function resolveRecipientSummary(
  project: Project,
  bar: ProjectedBuffBar,
  ownerName: string,
  matchedGrants: readonly ReturnType<typeof collectActorTimelineGrants>[number]['grant'][],
  resolvedRecipientId: string | undefined,
  isMixedOwnerAndTeammates: boolean,
): string {
  if (bar.globalKind) return bar.scope === 'target' ? '怪物（减益）' : '全队';
  if (resolvedRecipientId) return actorLabel(project, resolvedRecipientId);
  if (isMixedOwnerAndTeammates) return `自身（${ownerName}）与领域内场上队友`;
  if (bar.scope === 'target') return '怪物（减益）';
  if (bar.scope === 'on-field') return bar.meta.recipientName || actorLabel(project, bar.recipientId) || '前台角色';
  if (bar.scope === 'team' || bar.scope === 'specific') {
    const eligible = project.candidate.actors.filter(actor =>
      !matchedGrants.length
      || matchedGrants.some(g =>
        effectRecipientMatches(g.effect.recipient, bar.ownerId, actor.id, buildRecipientIdentity(actor.build)) !== false,
      ),
    );
    if (bar.scope === 'team' && eligible.length === project.candidate.actors.length) return '全队';
    if (bar.scope === 'specific' && bar.meta.recipientName) return bar.meta.recipientName;
    return eligible.map(a => actorLabel(project, a.id)).join('、') || (bar.scope === 'team' ? '全队' : '特定队员');
  }
  return `自身（${ownerName}）`;
}

function collectEvaluatedValueText(
  project: Project,
  result: EvaluationResult | undefined,
  bar: ProjectedBuffBar,
  matchedGrants: readonly ReturnType<typeof collectActorTimelineGrants>[number]['grant'][],
  effectInstancesById: ReadonlyMap<string, NonNullable<EvaluationResult['effectInstances']>[number]>,
  fallbackRuleDescription: string,
): string | undefined {
  const targetInstanceIds = new Set(bar.instanceIds);
  const contributionMap = new Map<string, string>();
  for (const point of result?.points ?? []) {
    const hitRecord = project.timeline.find(entry => entry.id === point.id);
    if (!hitRecord || hitRecord.timeMs < bar.startMs || hitRecord.timeMs > bar.endMs) continue;
    for (const entry of collectPointEffectValues(point)) {
      if (!targetInstanceIds.has(entry.instanceId) || entry.value == null || !Number.isFinite(entry.value)) continue;
      const grant = matchedGrants.find(g => g.effect.identity.id === entry.modifierId);
      const targetId = grant
        ? (grant.effect.target.kind === 'attribute' ? grant.effect.target.attribute.id : grant.effect.target.port)
        : effectInstancesById.get(entry.instanceId)?.modifiers?.find(m => m.definition === entry.modifierId)?.attribute
          ?? effectInstancesById.get(entry.instanceId)?.attribute
          ?? entry.modifierId;
      if (!contributionMap.has(targetId)) {
        contributionMap.set(targetId, `${buffTargetLabel(targetId)} ${formatContributionAmount(targetId, entry.value, entry.unit)}`);
      }
    }
  }
  return contributionMap.size ? [...contributionMap.values()].join(' / ') : fallbackRuleDescription || undefined;
}

export function buildTimelineBuffInspection(
  project: Project,
  result: EvaluationResult | undefined,
  bar: ProjectedBuffBar,
): TimelineBuffInspection {
  const owner = project.candidate.actors.find(actor => actor.id === bar.ownerId);
  const ownerName = owner?.name ?? owner?.build?.character.identity.name ?? bar.meta.ownerName;
  const buffEntry = bar.recordId ? project.buffs?.find(entry => entry.id === bar.recordId) : undefined;
  const parentRecord = buffEntry?.parentId ? project.timeline.find(entry => entry.id === buffEntry.parentId) : undefined;
  const sourceRecord = !buffEntry && bar.recordId ? project.timeline.find(entry => entry.id === bar.recordId) : undefined;
  const resolvedBuff = buffEntry ? resolveTimelineBuff(project, buffEntry) : null;
  const rank = createTalentRankReader(project.candidate.actors);
  const matchedGrants = resolvedBuff?.grants ?? collectActorTimelineGrants(project, bar.ownerId)
    .filter(({ grant }) => {
      const ref = grant.effect.buff ?? grant.effect.identity;
      const refKey = bar.meta.effectRef ? definitionKey(bar.meta.effectRef) : undefined;
      return (refKey && (definitionKey(ref) === refKey || definitionKey(grant.effect.identity) === refKey))
        || bar.instanceIds.some(id => id.includes(JSON.stringify(ref.id)) || id.includes(JSON.stringify(grant.effect.identity.id)));
    })
    .map(entry => entry.grant);
  const isMixedOwnerAndTeammates = matchedGrants.some(g => g.effect.recipient.role === 'owner')
    && matchedGrants.some(g => g.effect.recipient.role === 'team' && Boolean(g.effect.recipient.excludeOwner));
  const meta = resolveGrantCardMeta(bar, owner, ownerName, matchedGrants, rank, isMixedOwnerAndTeammates);
  const effectInstancesById = new Map((result?.effectInstances ?? []).map(entry => [entry.id, entry]));
  const evaluatedValueText = collectEvaluatedValueText(project, result, bar, matchedGrants, effectInstancesById, meta.ruleDescription);

  let stackSpec: TimelineBuffInspection['stackSpec'];
  if (resolvedBuff?.stackControl && buffEntry) {
    const raw = buffEntry.facts?.[resolvedBuff.stackControl.key];
    stackSpec = {
      key: resolvedBuff.stackControl.key,
      label: stripSeparatorDot(
        entityFactLabel(project.candidate.actors, resolvedBuff.stackControl.key, owner)
        ?? buffFactNames[resolvedBuff.stackControl.key]
        ?? '层数',
      ),
      max: resolvedBuff.stackControl.max,
      value: raw?.kind === 'quantity' ? raw.value : (resolvedBuff.stackControl.defaultValue ?? resolvedBuff.stackControl.max),
    };
  }

  let recipientSpec: TimelineBuffInspection['recipientSpec'];
  if (buffEntry && !isMixedOwnerAndTeammates && (resolvedBuff?.supportsRecipient || bar.scope === 'on-field' || bar.scope === 'specific')) {
    const excludeOwner = Boolean(resolvedBuff?.isHandoff || matchedGrants.some(g => g.effect.recipient.role === 'team' && g.effect.recipient.excludeOwner));
    const filtered = project.candidate.actors.filter(actor =>
      !(excludeOwner && actor.id === bar.ownerId)
      && (
        bar.scope !== 'specific'
        || !matchedGrants.length
        || matchedGrants.some(g =>
          effectRecipientMatches(g.effect.recipient, bar.ownerId, actor.id, buildRecipientIdentity(actor.build)) !== false,
        )
      ),
    );
    const candidates = (filtered.length ? filtered : project.candidate.actors).map(actor => ({ id: actor.id, name: actorLabel(project, actor.id) }));
    if (candidates.length) {
      recipientSpec = {
        recipientId: buffEntry.recipientId ?? bar.recipientId ?? candidates[0].id,
        label: bar.scope === 'on-field' ? '前台受益队员' : resolvedBuff?.isHandoff ? '接力受益队员' : '受益队员',
        candidates,
        canSplit: bar.endMs - bar.startMs >= 2 && candidates.length > 1,
      };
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

  return {
    bar,
    sourceLabel: meta.sourceLabel,
    recipientSummary: resolveRecipientSummary(project, bar, ownerName, matchedGrants, resolvedBuff?.recipientId, isMixedOwnerAndTeammates),
    maxDurationMs: resolvedBuff?.maxDurationMs ?? meta.maxDurationMs,
    card: {
      name: meta.name,
      ...(meta.alias ? { alias: meta.alias } : {}),
      ...(meta.code ? { code: meta.code } : {}),
      source: meta.source,
      originTag: meta.originTag,
      originTone: bar.disabled ? 'neutral' : meta.originTone,
      scopeTag: meta.scope?.label,
      scopeTone: bar.disabled ? 'neutral' : meta.scope?.tone,
      ...(meta.note ? { note: meta.note } : {}),
      ...(evaluatedValueText ? { valueText: evaluatedValueText } : {}),
      valueTone: bar.disabled ? 'neutral' : meta.valueTone,
      icon: meta.icon,
    },
    canToggleDisable: Boolean(buffEntry || bar.instanceIds.some(id => effectInstancesById.has(id))),
    parentRecordLabel: parentRecord ? stripSeparatorDot(formatRecordLabel(project, parentRecord)) : undefined,
    triggerRecordId: (parentRecord ?? sourceRecord)?.id,
    stackSpec,
    recipientSpec,
    revisionSpec,
  };
}
