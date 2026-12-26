import {
  calculatorAbsorbedElementSpec,
  calculatorApplicableHitInputs,
  calculatorHitElement,
  calculatorIntervals,
  calculatorMainPageEventFields,
  calculatorMainPageFactKeys,
  calculatorOnFieldActor,
  calculatorPartyInfusionOptions,
  calculatorPersonalInfusion,
  calculatorSelectableRadiance,
  computeDamageHeadlineTotals,
  getHitRecipientActorIds,
  readCalculatorPersonalInfusion,
  readCalculatorRadiance,
  readStateTrackBooleanAt,
  resolveEffectiveEnemyAt,
  resolveEquipmentPanel,
  selectionFacts,
  summarizeTimelineDamageCore,
} from '@leyline/engine';
import {
  findBuildHit,
  partyInfusionFact,
  subjectFacts,
  talentInputMaximum,
  type AttributePanel,
  type Build,
  type DamagePoint,
  type Element,
  type EvaluationResult,
  type Project,
} from '@leyline/schema';
import { hitOrdinaryReactions } from '@leyline/schema/hit-bindings';
import {
  buffDisplayName,
  buffFactNames,
  buffOriginTone,
  buildCalculatorFactFields,
  buildDamageFormulaTree,
  calculatorBuffChoices,
  calculatorBuffReadouts,
  inputNames,
  reactionNames,
  type CalculatorBuff,
} from '../../combat';
import type { FormulaNode } from '../../../shared/lib/formula-tree';
import { stripRichText } from '../../../shared/lib/rich-text';
import { damageFamilyLabel, formatRecordLabel, realElementLabel } from '../../../shared/lib/workbench-labels';
import { stripSeparatorDot } from './layers';
import {
  buildBlockingErrors,
  syntheticDamageForReaction,
  type InspectorBuffIconSummary,
  type InspectorCaptureSpec,
  type InspectorTalentInputEntry,
  type TimelineDamageDiagnosis,
  type TimelineRecord,
} from './inspector-format';

function resolveDamageFormulaInputs(project: Project, record: TimelineRecord) {
  const primaryActorId = getHitRecipientActorIds(record)[0] ?? record.actor;
  const actor = project.candidate.actors.find(entry => entry.id === primaryActorId);
  const build = actor?.build;
  const damageReq = syntheticDamageForReaction(record);
  const selected = record.damage ? findBuildHit(build, record.damage.hit) : undefined;
  const intervals = calculatorIntervals(project, primaryActorId, record.timeMs, record.id);
  const buffChoices: CalculatorBuff[] = damageReq
    ? calculatorBuffChoices(project, primaryActorId, damageReq, record.timeMs, record.id, intervals)
    : [];
  const guaranteedCrit = Boolean(!record.reactionEvent && selected?.hit.critical === 'always');
  return { primaryActorId, actor, build, damageReq, selected, intervals, buffChoices, guaranteedCrit };
}

function buildActiveBuffIcons(
  point: DamagePoint | undefined,
  buffChoices: readonly CalculatorBuff[],
): InspectorBuffIconSummary[] {
  const calculatorReadoutMap = calculatorBuffReadouts(point?.real, buffChoices);
  return buffChoices
    .filter(buff => buff.checked)
    .map(buff => {
      const detailText = buff.intro || buff.autoNote || buff.description;
      return {
        id: buff.id,
        icon: buff.icon,
        tone: buffOriginTone(buff),
        label: stripSeparatorDot(
          [buffDisplayName(buff), buff.source, detailText ? stripRichText(detailText) : ''].filter(Boolean).join(' '),
        ),
        rows: calculatorReadoutMap.get(buff.id) ?? [],
      };
    });
}

function buildActorDiagnosticContext(
  project: Project,
  primaryActorId: string,
  point: DamagePoint | undefined,
) {
  const actorNames = new Map<string, string>();
  const actorPanels = new Map<string, AttributePanel>();
  const buildsByActorId = new Map<string, Build>();
  for (const member of project.candidate.actors) {
    actorNames.set(member.id, member.build?.character.identity.name ?? member.name ?? member.id);
    if (member.build) buildsByActorId.set(member.id, member.build);
    if (member.id === primaryActorId && point?.real?.panel) {
      actorPanels.set(member.id, point.real.panel);
    } else if (member.build) {
      actorPanels.set(member.id, resolveEquipmentPanel(member.build));
    }
  }
  return { actorNames, actorPanels, buildsByActorId };
}

function buildCaptureSpec(
  project: Project,
  record: TimelineRecord,
  selected: ReturnType<typeof findBuildHit>,
): InspectorCaptureSpec | undefined {
  if (!record.damage || !selected?.hit.snapshot) return undefined;
  const snap = selected.hit.snapshot;
  const candidates: InspectorCaptureSpec['candidates'] = [];
  for (const candidate of project.timeline) {
    if (candidate.actor !== record.actor || candidate.id === record.id) continue;
    if (candidate.timeMs > record.timeMs || (candidate.timeMs === record.timeMs && candidate.order >= record.order)) {
      continue;
    }
    const validKind = snap.sourceKind === 'capture-only'
      ? candidate.kind === 'capture'
      : (candidate.kind === 'capture' || candidate.kind === 'action');
    if (!validKind || candidate.skillId !== snap.sourceSkillId) continue;
    candidates.push({
      id: candidate.id,
      timeMs: candidate.timeMs,
      kind: candidate.kind as 'action' | 'capture',
      label: stripSeparatorDot(formatRecordLabel(project, candidate)),
    });
  }
  candidates.sort((a, b) => b.timeMs - a.timeMs);
  return {
    sourceSkillId: snap.sourceSkillId,
    sourceKind: snap.sourceKind ?? 'action-or-capture',
    recordId: record.damage.capture?.recordId,
    phase: record.damage.capture?.phase,
    candidates,
  };
}

function buildDamageControlSpecs(
  project: Project,
  result: EvaluationResult | undefined,
  record: TimelineRecord,
  actor: Project['candidate']['actors'][number] | undefined,
  selected: ReturnType<typeof findBuildHit>,
) {
  const build = actor?.build;
  const constellation = build?.constellation ?? 0;
  const eventFacts = record.damage ? subjectFacts(record.damage.facts, { kind: 'event' }) : undefined;

  const talentInputs: InspectorTalentInputEntry[] = [];
  if (record.damage && selected?.talent?.inputs) {
    for (const input of selected.talent.inputs) {
      const raw = eventFacts?.[input.id]?.value;
      talentInputs.push({
        id: input.id,
        label: stripSeparatorDot(
          inputNames[input.id] ?? selected.entity.metadata.facts?.[input.id]?.label ?? buffFactNames[input.id] ?? input.id,
        ),
        min: input.min,
        max: talentInputMaximum(input, constellation),
        integer: Boolean(input.integer || input.type.unit === 'count'),
        unit: input.type.unit,
        value: raw?.kind === 'quantity' ? raw.value : raw === null ? null : undefined,
        isCounterCharge: input.id === 'counterCharge',
      });
    }
  }

  const hitOrdinalSpec = record.damage && selected?.hit.selection?.repetitions
    ? { repetitions: selected.hit.selection.repetitions, value: record.damage.hitOrdinal }
    : undefined;

  const partyInfusions = record.damage && selected
    ? [...calculatorPartyInfusionOptions(project, record.damage, selected, record.actor, record.timeMs, record.id).entries()]
    : [];
  const partyInfusionVal = eventFacts?.[partyInfusionFact]?.value;
  const partyInfusionSpec = partyInfusions.length
    ? { options: partyInfusions, value: partyInfusionVal?.kind === 'enum' ? partyInfusionVal.value : 'none' }
    : undefined;

  const personalInfusionRaw = record.damage && selected
    ? calculatorPersonalInfusion(selected, constellation, record.actor)
    : undefined;
  const personalInfusion = personalInfusionRaw && !personalInfusionRaw.defaultValue ? personalInfusionRaw : undefined;
  const personalInfusionSpec = personalInfusion && record.damage
    ? {
      spec: personalInfusion,
      key: personalInfusion.key,
      element: personalInfusion.element,
      label: stripSeparatorDot(personalInfusion.label),
      value: readCalculatorPersonalInfusion(record.damage, record.actor, personalInfusion.key)
        ?? readStateTrackBooleanAt(project, result, record.actor, personalInfusion.key, record.timeMs)
        ?? personalInfusion.defaultValue,
    }
    : undefined;

  const absorbedRaw = record.damage && selected
    ? calculatorAbsorbedElementSpec(selected, project.candidate.actors, record.actor)
    : undefined;
  const absorbedVal = absorbedRaw ? eventFacts?.absorbedElement?.value : undefined;
  const absorbedElementSpec = absorbedRaw
    ? {
      spec: absorbedRaw,
      value: absorbedVal?.kind === 'enum' && (
        (absorbedRaw.allowNone && absorbedVal.value === 'none')
        || absorbedRaw.options.includes(absorbedVal.value as (typeof absorbedRaw.options)[number])
      )
        ? absorbedVal.value
        : (absorbedRaw.allowNone === false ? (absorbedRaw.options[0] ?? 'none') : 'none'),
    }
    : undefined;

  const radiance = record.damage && selected ? calculatorSelectableRadiance(selected, build) : undefined;
  const radianceCurrent = radiance && record.damage ? readCalculatorRadiance(record.damage, record.actor) : undefined;
  const radianceSpec = radiance
    ? {
      spec: radiance,
      options: radiance.validOptions,
      value: radianceCurrent && radiance.validOptions.includes(radianceCurrent) ? radianceCurrent : radiance.defaultValue,
    }
    : undefined;

  const hitElement = record.damage && selected
    ? calculatorHitElement(project, record.damage, selected, record.actor, record.timeMs, record.id)
    : selected?.hit.element ?? build?.character.identity.element ?? actor?.element;
  const reactionChoices: TimelineDamageDiagnosis['controls']['reactionChoices'] = record.damage
    ? ['none', ...hitOrdinaryReactions(selected?.hit, hitElement)]
    : [];
  const hitInputs = record.damage ? calculatorApplicableHitInputs(selected, build) : [];
  const extraEventFields = record.damage && selected
    ? calculatorMainPageEventFields(selected, record.actor, constellation).map(field => ({
      ...field,
      label: stripSeparatorDot(
        field.label ?? selected.entity.metadata.facts?.[field.key]?.label ?? buffFactNames[field.key] ?? field.key,
      ),
      value: eventFacts?.[field.key]?.value,
    }))
    : [];

  return {
    hitElement,
    talentInputs,
    controls: {
      hitInputs,
      queryFacts: build?.character.metadata.facts,
      reactionChoices,
      hitOrdinalSpec,
      partyInfusionSpec,
      personalInfusionSpec,
      absorbedElementSpec,
      radianceSpec,
      extraEventFields,
      captureSpec: buildCaptureSpec(project, record, selected),
    },
  };
}

/** Build only the formula drilldown tree for a single timeline damage record without full inspector diagnosis work. */
export function buildTimelineRecordFormulaTree(
  project: Project,
  record: TimelineRecord,
  point: DamagePoint | undefined,
): FormulaNode | null {
  if (!point?.real) return null;
  const { build, damageReq, buffChoices, guaranteedCrit } = resolveDamageFormulaInputs(project, record);
  if (!damageReq) return null;
  return buildDamageFormulaTree({
    real: point.real,
    damage: damageReq,
    buffs: buffChoices,
    guaranteedCrit,
    build,
    actors: project.candidate.actors,
  });
}

export function buildTimelineDamageDiagnosis(
  project: Project,
  result: EvaluationResult | undefined,
  record: TimelineRecord,
  point: DamagePoint | undefined,
): TimelineDamageDiagnosis {
  const { primaryActorId, actor, build, damageReq, selected, intervals, buffChoices, guaranteedCrit } =
    resolveDamageFormulaInputs(project, record);
  const formulaTree = point?.real && damageReq
    ? buildDamageFormulaTree({
      real: point.real,
      damage: damageReq,
      buffs: buffChoices,
      guaranteedCrit,
      build,
      actors: project.candidate.actors,
    })
    : null;
  const activeBuffIcons = buildActiveBuffIcons(point, buffChoices);
  const { actorNames, actorPanels, buildsByActorId } = buildActorDiagnosticContext(project, primaryActorId, point);

  const constellation = build?.constellation ?? 0;
  const mainPageFactKeys = calculatorMainPageFactKeys(selected, constellation);
  const selectedOutput = selected ? Object.values(selected.hit.damage)[0] : undefined;
  const hitFacts = selected ? selectionFacts(selectedOutput?.predicate, selected.entity.calculation.bundle) : [];
  const factFields = damageReq
    ? buildCalculatorFactFields({
      project,
      selectedBinding: selected,
      hitOwner: actor,
      damage: damageReq,
      hitTimeMs: record.timeMs,
      recordId: record.id,
      buffs: buffChoices,
      mainPageFactKeys,
    })
    : [];
  const effectiveEnemy = resolveEffectiveEnemyAt(project, record.timeMs);
  const hasCoordinatedDealer = Boolean(record.damage && selected?.hit.coordinated && project.candidate.actors.length > 1);
  const coordinatedDealerId = hasCoordinatedDealer && record.damage
    ? (calculatorOnFieldActor(project, record.damage, record.timeMs, record.id)?.id ?? primaryActorId)
    : '';
  const { hitElement, talentInputs, controls } = buildDamageControlSpecs(project, result, record, actor, selected);
  const hasNumericValue = point?.value !== null && point?.value !== undefined && Number.isFinite(point.value);
  const blockingErrors = buildBlockingErrors(result, record, point, build, selected, hasNumericValue);
  const { criticalDamage, expectedDamage } = computeDamageHeadlineTotals(point, selected);

  return {
    criticalDamage,
    expectedDamage,
    formulaTree,
    activeBuffIcons,
    buffs: buffChoices,
    damageRequest: damageReq,
    blockingErrors,
    talentInputs,
    standalone: record.reactionEvent,
    hitElement: record.reactionEvent?.element ?? hitElement,
    effectiveEnemy,
    context: {
      intervals,
      factFields,
      hitFacts,
      mainPageFactKeys,
      actorNames,
      actorPanels,
      buildsByActorId,
      coordinatedDealerId,
      constellation,
    },
    controls,
  };
}

type TimelineDamageSelectionBucketRow = {
  key: string;
  label: string;
  element?: Element;
  hitCount: number;
  knownCount: number;
  expectedDamage: number;
  share: number;
};

export type TimelineDamageSelectionHitRow = {
  recordId: string;
  timeMs: number;
  actorId: string;
  actorName: string;
  skillKey?: string;
  skillLabel?: string;
  element?: Element;
  reactionKey?: string;
  reactionLabel?: string;
  label: string;
  expectedDamage: number | null;
  evaluatedCritMode: 'critical' | 'noncritical' | 'expected' | null;
  share: number;
};

export type TimelineDamageSelectionSummary = {
  recordIds: string[];
  hitCount: number;
  knownCount: number;
  totalExpectedDamage: number;
  startMs: number | null;
  endMs: number | null;
  durationMs: number | null;
  dps: number | null;
  byActor: (Omit<TimelineDamageSelectionBucketRow, 'key' | 'label'> & { actorId: string; actorName: string })[];
  bySkill: (TimelineDamageSelectionBucketRow & { actorId: string; actorName: string })[];
  byElement: TimelineDamageSelectionBucketRow[];
  byReaction: TimelineDamageSelectionBucketRow[];
  hits: TimelineDamageSelectionHitRow[];
};

function stripLeadingActorPrefix(label: string, prefixes: readonly (string | undefined)[]): string {
  const trimmed = label.trim();
  for (const rawPrefix of prefixes) {
    const prefix = rawPrefix?.trim();
    if (!prefix || !trimmed.startsWith(prefix)) continue;
    const nextChar = trimmed[prefix.length];
    if (nextChar !== undefined && !/[\s·•-]/.test(nextChar)) continue;
    const rest = trimmed.slice(prefix.length).replace(/^[\s·•-]+/, '').trim();
    if (rest) return rest;
  }
  return trimmed;
}

function reactionLabelForKey(key: string): string {
  if (key === 'direct') return '直伤';
  return (reactionNames as Record<string, string>)[key] ?? damageFamilyLabel(key);
}

/** Summarize unified expected damage, DPS, and per-actor shares for a set of timeline damage records. */
export function summarizeTimelineDamageSelection(
  project: Project,
  result: EvaluationResult | undefined,
  recordIds: readonly string[],
  options?: { timeRange?: { startMs: number; endMs: number } | null },
): TimelineDamageSelectionSummary {
  const core = summarizeTimelineDamageCore(project, result, recordIds, options);
  const actorMap = new Map(project.candidate.actors.map(actor => [actor.id, actor]));
  const recordMap = new Map(project.timeline.map(record => [record.id, record]));
  const actorNameOf = (actorId: string) => {
    const actor = actorMap.get(actorId);
    return actor?.name ?? actor?.build?.character.identity.name ?? actorId;
  };

  const skillLabelByKey = new Map<string, string>();
  const hits: TimelineDamageSelectionHitRow[] = core.hits.map(hit => {
    const actor = actorMap.get(hit.actorId);
    const actorName = actorNameOf(hit.actorId);
    const record = recordMap.get(hit.recordId);
    const selected = record?.damage ? findBuildHit(actor?.build, record.damage.hit) : undefined;
    const actorPrefixes = [actorName, actor?.build?.character.identity.name];
    const label = record
      ? stripLeadingActorPrefix(stripSeparatorDot(formatRecordLabel(project, record)), actorPrefixes)
      : hit.recordId;
    const skillLabel = stripLeadingActorPrefix(stripSeparatorDot(selected?.talent?.name ?? label), actorPrefixes);
    if (!skillLabelByKey.has(hit.skillKey)) skillLabelByKey.set(hit.skillKey, skillLabel);
    return { ...hit, actorName, skillLabel, reactionLabel: reactionLabelForKey(hit.reactionKey), label };
  });

  const byBucket = <T extends { expectedDamage: number; hitCount: number }>(
    rows: T[],
    nameOf: (row: T) => string,
  ) => rows.sort((a, b) => b.expectedDamage - a.expectedDamage || b.hitCount - a.hitCount || nameOf(a).localeCompare(nameOf(b)));

  const byActor = byBucket(
    core.byActor.map(row => ({ ...row, actorId: row.key, actorName: actorNameOf(row.key) })),
    r => r.actorName,
  );
  const bySkill = byBucket(
    core.bySkill.map(row => {
      const actorId = row.actorId ?? row.key.split('|')[0] ?? '';
      return { ...row, actorId, actorName: actorNameOf(actorId), label: skillLabelByKey.get(row.key) ?? row.key };
    }),
    r => r.label,
  );
  const byElement = byBucket(core.byElement.map(row => ({ ...row, label: `${realElementLabel(row.key)}伤害` })), r => r.label);
  const byReaction = byBucket(core.byReaction.map(row => ({ ...row, label: reactionLabelForKey(row.key) })), r => r.label);

  return { ...core, byActor, bySkill, byElement, byReaction, hits };
}
