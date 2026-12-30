import {
  buildRecipientIdentity,
  buildStaticTeamFacts,
  calculatorEffectControls,
  effectRecipientMatches,
  isMultiInstanceAdditiveBuff,
} from '@leyline/engine';
import {
  createTalentRankReader,
  definitionKey,
  resolveStateOverrideSpans,
  type EvaluationResult,
  type Project,
  type QuantityUnit,
  type TimelineBuff,
  type Value,
  type ValueType,
} from '@leyline/schema';
import {
  buffOriginTone,
  buffScopeInfo,
  buffValueTone,
  collectBuffEffectReadouts,
  describeBuffEffectPart,
  entityFactLabel,
  formatCompactFactLabel,
  isMultiplierTarget,
  isRatioBuffFact,
  resolveGrantDisplayNote,
  resolveGrantMeta,
  summarizeBuffGrantsForTimeline,
  type CalculatorBuff,
  type CardTone,
  type GrantWithBuild,
} from '../../../../entities/combat';
import { actorLabel, formatRecordLabel } from '../../../../shared/lib/workbench-labels';
import {
  collectActorTimelineGrants,
  collectPointEffectValues,
  resolveTimelineBuff,
  stripSeparatorDot,
} from '../../../../entities/project/timeline';
import type { ProjectedBuffBar } from '../projection/buff-bars';

interface TimelineBuffCardView {
  name: string;
  alias?: string;
  code?: string;
  source: string;
  originTag: string;
  originTone: CardTone;
  scopeTag?: string;
  scopeTone?: CardTone;
  metaTag?: string;
  note?: string;
  valueText?: string;
  valueTone: CardTone;
  icon: CalculatorBuff['icon'];
}

export interface TimelineBuffTierSpec {
  activeTierId?: string;
  tiers: {
    id: string;
    label: string;
    summary: string;
    facts: { key: string; value: Value }[];
  }[];
}

export interface TimelineBuffFactSpec {
  key: string;
  label: string;
  tooltip?: string;
  type: ValueType;
  value: Value;
  min?: number;
  max?: number;
  isRatio: boolean;
}

export interface TimelineBuffInspection {
  bar: ProjectedBuffBar;
  sourceLabel: string;
  recipientSummary: string;
  maxDurationMs?: number;
  activeTierLabel?: string;
  card: TimelineBuffCardView;
  canToggleDisable: boolean;
  parentRecordLabel?: string;
  triggerRecordId?: string;
  tierSpec?: TimelineBuffTierSpec;
  stackSpec?: { key: string; mode?: 'fact' | 'stacks'; label: string; tooltip?: string; max: number; value: number };
  factSpecs?: TimelineBuffFactSpec[];
  recipientSpec?: {
    recipientId: string;
    label: string;
    candidates: { id: string; name: string }[];
    canSplit: boolean;
  };
  revisionSpec?: { instanceId: string; unit: QuantityUnit; currentValue: number | undefined };
}

function fallbackOriginTagForBar(bar: ProjectedBuffBar): string {
  if (bar.globalKind === 'field') return '领域';
  if (bar.globalKind === 'resonance') return '共鸣';
  if (bar.globalKind === 'gleam') return '满辉';
  if (bar.globalKind === 'scene') return '场景';
  if (bar.category === 'weapon') return '武器';
  if (bar.category === 'artifact') return '圣遗物';
  return '角色';
}

function resolveFactLabel(
  project: Project,
  owner: Project['candidate']['actors'][number] | undefined,
  key: string,
  options: {
    stripPrefixes: readonly (string | undefined)[];
    fallback?: string;
    isRatio?: boolean;
  },
) {
  return formatCompactFactLabel({
    key,
    metaLabel: entityFactLabel(project.candidate.actors, key, owner),
    fallback: options.fallback,
    stripPrefixes: options.stripPrefixes,
    isRatio: options.isRatio,
  });
}

function collectSampledHitContribution(
  project: Project,
  result: EvaluationResult | undefined,
  bar: ProjectedBuffBar,
  matchedGrants: readonly GrantWithBuild[],
  effectInstancesById: ReadonlyMap<string, NonNullable<EvaluationResult['effectInstances']>[number]>,
  preferredMs?: number,
): { evaluatedText?: string; sampleMs: number } {
  const targetInstanceIds = new Set(bar.instanceIds);
  const modifierTargets = new Map<string, string>();
  const targetByInstanceId = new Map<string, string>();

  for (const grant of matchedGrants) {
    const targetId = grant.effect.target.kind === 'attribute'
      ? grant.effect.target.attribute.id
      : grant.effect.target.port;
    modifierTargets.set(grant.effect.identity.id, targetId);
  }
  for (const id of bar.instanceIds) {
    const inst = effectInstancesById.get(id);
    if (!inst) continue;
    if (inst.attribute) targetByInstanceId.set(id, inst.attribute);
    for (const mod of inst.modifiers ?? []) {
      if (!modifierTargets.has(mod.definition)) {
        modifierTargets.set(mod.definition, mod.attribute);
      }
    }
  }

  const timelineById = new Map(project.timeline.map(entry => [entry.id, entry]));
  let chosenHit: { timeMs: number; sameLane: boolean; distance: number; entries: ReturnType<typeof collectPointEffectValues> } | undefined;

  for (const point of result?.points ?? []) {
    const hitRecord = timelineById.get(point.id);
    if (!hitRecord || hitRecord.timeMs < bar.startMs || hitRecord.timeMs >= bar.endMs) continue;
    const entries = collectPointEffectValues(point).filter((entry) => {
      if (!targetInstanceIds.has(entry.instanceId) || entry.value == null || !Number.isFinite(entry.value)) return false;
      const targetId = modifierTargets.get(entry.modifierId) ?? targetByInstanceId.get(entry.instanceId) ?? entry.modifierId;
      return Math.abs(entry.value - (isMultiplierTarget(targetId) ? 1 : 0)) >= 1e-9;
    });
    if (!entries.length) continue;
    const sameLane = hitRecord.actor === bar.laneId;
    const distance = preferredMs === undefined ? hitRecord.timeMs : Math.abs(hitRecord.timeMs - preferredMs);
    if (chosenHit?.sameLane && !sameLane) continue;
    if (chosenHit && sameLane === chosenHit.sameLane) {
      if (distance > chosenHit.distance || (distance === chosenHit.distance && hitRecord.timeMs >= chosenHit.timeMs)) continue;
    }
    chosenHit = { timeMs: hitRecord.timeMs, sameLane, distance, entries };
  }

  if (!chosenHit) {
    return { sampleMs: preferredMs ?? bar.startMs };
  }

  const readouts = collectBuffEffectReadouts(chosenHit.entries, modifierTargets, {
    labelMode: 'compact',
    signed: true,
    compactMultiplier: true,
    targetByInstanceId,
  });
  return {
    sampleMs: preferredMs ?? chosenHit.timeMs,
    ...(readouts.length ? { evaluatedText: readouts.map(readout => readout.text).join('；') } : {}),
  };
}

function collectActiveFacts(
  project: Project,
  bar: ProjectedBuffBar,
  buffEntry: TimelineBuff | undefined,
  sampleMs: number,
): Record<string, Value | undefined> {
  const facts: Record<string, Value | undefined> = {};

  // 1. Derived team composition facts shared directly with engine.
  for (const [key, value] of Object.entries(buildStaticTeamFacts(project.candidate.actors))) {
    facts[key] = { kind: 'boolean', value };
  }

  // 2. Owner state overrides covering sampleMs.
  const actorOverrides = (project.stateOverrides ?? []).filter(entry => entry.actor === bar.ownerId);
  for (const span of resolveStateOverrideSpans(actorOverrides, Math.max(sampleMs + 1, bar.endMs + 1, 600_000))) {
    if (span.startMs <= sampleMs && sampleMs < span.endMs) {
      facts[span.override.stateKey] = span.override.value;
    }
  }

  // 3. Explicit per-buff facts have highest precedence (matches engine effect-resolution.ts).
  if (buffEntry?.facts) {
    for (const [key, value] of Object.entries(buffEntry.facts)) {
      facts[key] = value;
    }
  }

  return facts;
}

function resolveRecipientSummary(
  project: Project,
  bar: ProjectedBuffBar,
  ownerName: string,
  matchedGrants: readonly GrantWithBuild[],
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

export function buildTimelineBuffInspection(
  project: Project,
  result: EvaluationResult | undefined,
  bar: ProjectedBuffBar,
  options?: { sampleMs?: number },
): TimelineBuffInspection {
  const owner = project.candidate.actors.find(actor => actor.id === bar.ownerId);
  const ownerName = owner?.name ?? owner?.build?.character.identity.name ?? bar.meta.ownerName;
  const buffEntry = bar.recordId ? project.buffs?.find(entry => entry.id === bar.recordId) : undefined;
  const parentRecord = buffEntry?.parentId ? project.timeline.find(entry => entry.id === buffEntry.parentId) : undefined;
  const sourceRecord = !buffEntry && bar.recordId ? project.timeline.find(entry => entry.id === bar.recordId) : undefined;
  const resolvedBuff = buffEntry ? resolveTimelineBuff(project, buffEntry) : null;
  const rank = createTalentRankReader(project.candidate.actors);
  const matchedRawGrants = resolvedBuff?.grants ?? collectActorTimelineGrants(project, bar.ownerId)
    .filter(({ grant }) => {
      const ref = grant.effect.buff ?? grant.effect.identity;
      const refKey = bar.meta.effectRef ? definitionKey(bar.meta.effectRef) : undefined;
      return (refKey && (definitionKey(ref) === refKey || definitionKey(grant.effect.identity) === refKey))
        || bar.instanceIds.some(id => id.includes(JSON.stringify(ref.id)) || id.includes(JSON.stringify(grant.effect.identity.id)));
    })
    .map(entry => entry.grant);
  const grantsWithBuild: GrantWithBuild[] = owner?.build
    ? matchedRawGrants.map(grant => ({ ...grant, build: owner.build! }))
    : [];

  const isMixedOwnerAndTeammates = grantsWithBuild.some(g => g.effect.recipient.role === 'owner')
    && grantsWithBuild.some(g => g.effect.recipient.role === 'team' && Boolean(g.effect.recipient.excludeOwner));
  const effectInstancesById = new Map((result?.effectInstances ?? []).map(entry => [entry.id, entry]));

  // Single-hit contribution aggregation (same-lane preferred) + context fact sampling.
  const sampled = collectSampledHitContribution(project, result, bar, grantsWithBuild, effectInstancesById, options?.sampleMs);
  const activeFacts = collectActiveFacts(project, bar, buffEntry, sampled.sampleMs);
  const teamContext = { ownerId: bar.ownerId, members: project.candidate.actors };

  const controlRecipientId = resolvedBuff?.recipientId ?? bar.ownerId;
  const summary = grantsWithBuild.length
    ? summarizeBuffGrantsForTimeline({
      grants: grantsWithBuild,
      rank,
      teamContext,
      ownerId: bar.ownerId,
      recipientId: controlRecipientId,
      activeFacts,
      evaluatedText: sampled.evaluatedText,
    })
    : undefined;
  const activeTierLabel = summary?.tierStatusLabel ? stripSeparatorDot(summary.tierStatusLabel) : undefined;

  // Canonical metadata via entities/combat single source of truth.
  const fallbackOriginTag = fallbackOriginTagForBar(bar);
  let name = bar.label;
  let alias: string | undefined;
  let code: string | undefined;
  let source = bar.globalKind ? bar.meta.ownerName : ownerName;
  let sourceLabel = source;
  let originTag = fallbackOriginTag;
  let originTone: CardTone = buffOriginTone({ category: bar.category, originTag });
  let scope = buffScopeInfo(bar.scope);
  let note: string | undefined;
  let valueTone: CardTone = 'anemo';
  let icon: CalculatorBuff['icon'] = {
    kind: 'characters',
    id: owner?.build?.character.derivedFrom?.id ?? owner?.build?.character.id ?? 'elementalMastery',
  };
  let maxDurationMs: number | undefined;

  const primary = grantsWithBuild[0];
  if (primary && owner?.build) {
    const build = owner.build;
    const character = build.character;
    const isGlobal = Boolean(bar.globalKind || primary.resonance || primary.field || primary.gleam);
    const grantMeta = resolveGrantMeta(primary, { ownerName, globalKind: bar.globalKind });
    const ref = primary.effect.buff ?? primary.effect.identity;
    const metaCard = isGlobal ? undefined : primary.entity.metadata.calculator?.buffs?.[ref.id];

    name = grantMeta.name;
    alias = isGlobal ? undefined : grantMeta.alias;
    code = isGlobal ? undefined : grantMeta.code;
    source = grantMeta.source;
    originTag = grantMeta.originTag;
    originTone = grantMeta.originTone;
    icon = grantMeta.icon;
    sourceLabel = isGlobal
      ? grantMeta.originLabel
      : (grantMeta.originLabel === ownerName ? `${ownerName} ${grantMeta.originTag}` : `${ownerName} ${grantMeta.originLabel}`);

    const resolvedScope = isGlobal
      ? bar.scope
      : isMixedOwnerAndTeammates
        ? 'specific'
        : grantMeta.scope;
    scope = buffScopeInfo(resolvedScope);

    const durations = grantsWithBuild.flatMap(g => g.effect.lifetime.kind === 'interval' ? [g.effect.lifetime.durationMs] : []);
    if (durations.length) maxDurationMs = Math.max(...durations);

    const controls = calculatorEffectControls(
      primary.effect,
      primary.entity.calculation.bundle,
      bar.ownerId,
      controlRecipientId,
      bar.ownerId,
      build.constellation,
    );
    note = resolveGrantDisplayNote(primary, character, controls, {
      isGlobal,
      formulaHints: summary?.formulaHints,
      resonance: primary.resonance,
      gleam: primary.gleam,
      scene: primary.scene?.name,
      cardNote: metaCard?.note,
    });

    const effectParts = grantsWithBuild.map(g => describeBuffEffectPart(g.effect, g.build, g.entity, rank, teamContext));
    const modifiers = grantsWithBuild.map(g => ({
      id: g.effect.identity.id,
      target: g.effect.target.kind === 'attribute' ? g.effect.target.attribute.id : g.effect.target.port,
    }));
    const primaryTarget = primary.effect.target.kind === 'attribute'
      ? primary.effect.target.attribute.id
      : primary.effect.target.port;
    valueTone = buffValueTone({ target: primaryTarget, modifiers, effectParts }, !bar.disabled);
  }

  // Build unified card bottom controls: tier buttons -> stack stepper -> buff-specific facts.
  const editableFactKeys = new Set([
    ...(resolvedBuff?.factControls.map(f => f.key) ?? []),
    ...(resolvedBuff?.stackControl ? [resolvedBuff.stackControl.key] : []),
  ]);

  let tierSpec: TimelineBuffTierSpec | undefined;
  const suppressedTierFactKeys = new Set<string>();
  if (buffEntry && summary?.tiers?.length) {
    const tierFactKeys = new Set(summary.tiers.flatMap(t => t.facts.map(f => f.key)));
    const touchesEditable = [...tierFactKeys].some(key => editableFactKeys.has(key));
    const nonEditablePrereqsMet = summary.tiers.every(t =>
      t.id.endsWith(':tier:base')
      || t.facts
        .filter(f => !editableFactKeys.has(f.key))
        .every(f => activeFacts[f.key]?.value === f.value.value),
    );
    if (touchesEditable && nonEditablePrereqsMet) {
      const tiers = summary.tiers.map(t => ({
        id: t.id,
        label: stripSeparatorDot(t.label),
        summary: stripSeparatorDot(t.summary),
        facts: t.facts
          .filter(f => editableFactKeys.has(f.key))
          .map(f => ({ key: f.key, value: f.value })),
      }));
      const distinctAssignments = new Set(
        tiers.map(t => JSON.stringify(t.facts.map(f => [f.key, f.value.value]))),
      );
      if (tiers.every(t => t.facts.length > 0) && distinctAssignments.size === tiers.length) {
        tierSpec = {
          ...(summary.activeTierId ? { activeTierId: summary.activeTierId } : {}),
          tiers,
        };
      }
    } else if (touchesEditable && !nonEditablePrereqsMet) {
      for (const key of tierFactKeys) {
        if (editableFactKeys.has(key)) suppressedTierFactKeys.add(key);
      }
    }
  }
  const tierTakenKeys = new Set<string>([
    ...(tierSpec ? tierSpec.tiers.flatMap(t => t.facts.map(f => f.key)) : []),
    ...suppressedTierFactKeys,
  ]);

  const recipientActor = project.candidate.actors.find(actor => actor.id === controlRecipientId);
  const factStripPrefixes = [
    ownerName,
    owner?.build?.character.identity.name,
    recipientActor?.name,
    recipientActor?.build?.character.identity.name,
    '本击',
    '队伍',
  ];

  let stackSpec: TimelineBuffInspection['stackSpec'];
  if (resolvedBuff?.stackControl && buffEntry && !tierTakenKeys.has(resolvedBuff.stackControl.key)) {
    const raw = buffEntry.facts?.[resolvedBuff.stackControl.key];
    const formatted = resolveFactLabel(project, owner, resolvedBuff.stackControl.key, {
      stripPrefixes: factStripPrefixes,
      fallback: '层数',
    });
    stackSpec = {
      key: resolvedBuff.stackControl.key,
      label: formatted.label,
      ...(formatted.tooltip ? { tooltip: formatted.tooltip } : {}),
      max: resolvedBuff.stackControl.max,
      value: raw?.kind === 'quantity' ? raw.value : (resolvedBuff.stackControl.defaultValue ?? resolvedBuff.stackControl.max),
    };
  } else if (buffEntry && !resolvedBuff?.stackControl && grantsWithBuild.length) {
    const multiInfo = isMultiInstanceAdditiveBuff(grantsWithBuild, bar.ownerId);
    if (multiInfo.multi) {
      stackSpec = {
        key: '__buff_stacks__',
        mode: 'stacks',
        label: '层数',
        max: multiInfo.maxStacks,
        value: Math.min(multiInfo.maxStacks, Math.max(1, buffEntry.stacks ?? 1)),
      };
    }
  }

  const baseValueText = sampled.evaluatedText || (summary?.valueText ? stripSeparatorDot(summary.valueText) : undefined);
  const valueText = !sampled.evaluatedText && stackSpec?.mode === 'stacks' && stackSpec.value > 1 && baseValueText
    ? `${baseValueText} ×${stackSpec.value}层`
    : baseValueText;

  let factSpecs: TimelineBuffFactSpec[] | undefined;
  if (buffEntry && resolvedBuff?.factControls.length) {
    const builtFacts: TimelineBuffFactSpec[] = [];
    for (const control of resolvedBuff.factControls) {
      if (tierTakenKeys.has(control.key)) continue;
      const stored = buffEntry.facts?.[control.key];
      const value: Value = stored && stored.kind === control.type.kind
        ? stored
        : control.defaultValue && control.defaultValue.kind === control.type.kind
          ? control.defaultValue
          : control.type.kind === 'boolean'
            ? { kind: 'boolean', value: false }
            : control.type.kind === 'enum'
              ? { kind: 'enum', value: control.type.values[0] ?? 'none' }
              : { kind: 'quantity', unit: control.type.unit, value: control.min ?? 0 };
      const rawMeta = entityFactLabel(project.candidate.actors, control.key, owner);
      const isRatio = isRatioBuffFact(control.key, control.type, rawMeta, control.max);
      const formatted = resolveFactLabel(project, owner, control.key, {
        stripPrefixes: factStripPrefixes,
        isRatio,
      });
      builtFacts.push({
        key: control.key,
        label: formatted.label,
        ...(formatted.tooltip ? { tooltip: formatted.tooltip } : {}),
        type: control.type,
        value,
        ...(control.min !== undefined ? { min: control.min } : {}),
        ...(control.max !== undefined ? { max: control.max } : {}),
        isRatio,
      });
    }
    if (builtFacts.length) factSpecs = builtFacts;
  }

  let recipientSpec: TimelineBuffInspection['recipientSpec'];
  if (buffEntry && !isMixedOwnerAndTeammates && (resolvedBuff?.supportsRecipient || bar.scope === 'on-field' || bar.scope === 'specific')) {
    const excludeOwner = Boolean(resolvedBuff?.isHandoff || grantsWithBuild.some(g => g.effect.recipient.role === 'team' && g.effect.recipient.excludeOwner));
    const filtered = project.candidate.actors.filter(actor =>
      !(excludeOwner && actor.id === bar.ownerId)
      && (
        bar.scope !== 'specific'
        || !grantsWithBuild.length
        || grantsWithBuild.some(g =>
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
    sourceLabel,
    recipientSummary: resolveRecipientSummary(project, bar, ownerName, grantsWithBuild, resolvedBuff?.recipientId, isMixedOwnerAndTeammates),
    maxDurationMs: resolvedBuff?.maxDurationMs ?? maxDurationMs,
    ...(activeTierLabel ? { activeTierLabel } : {}),
    card: {
      name,
      ...(alias ? { alias } : {}),
      ...(code ? { code } : {}),
      source,
      originTag,
      originTone: bar.disabled ? 'neutral' : originTone,
      scopeTag: scope?.label,
      scopeTone: bar.disabled ? 'neutral' : scope?.tone,
      ...(activeTierLabel ? { metaTag: activeTierLabel } : {}),
      ...(note ? { note } : {}),
      ...(valueText ? { valueText } : {}),
      valueTone: bar.disabled ? 'neutral' : valueTone,
      icon,
    },
    canToggleDisable: Boolean(buffEntry || bar.instanceIds.some(id => effectInstancesById.has(id))),
    parentRecordLabel: parentRecord ? stripSeparatorDot(formatRecordLabel(project, parentRecord)) : undefined,
    triggerRecordId: (parentRecord ?? sourceRecord)?.id,
    ...(tierSpec ? { tierSpec } : {}),
    stackSpec,
    ...(factSpecs ? { factSpecs } : {}),
    recipientSpec,
    revisionSpec,
  };
}
