import { resolveEquipmentPanel } from '@leyline/engine';
import {
  findBuildHit,
  partyInfusionFact,
  resolveStateOverrideSpans,
  subjectFacts,
  talentInputMaximum,
  type AttributePanel,
  type Build,
  type DamagePoint,
  type Element,
  type Enemy,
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
  calculatorAbsorbedElementSpec,
  calculatorApplicableHitInputs,
  calculatorBuffChoices,
  calculatorBuffReadouts,
  calculatorHitElement,
  calculatorIntervals,
  calculatorMainPageEventFields,
  calculatorMainPageFactKeys,
  calculatorOnFieldActor,
  calculatorPartyInfusionOptions,
  calculatorPersonalInfusion,
  calculatorSelectableRadiance,
  inputNames,
  reactionNames,
  readCalculatorPersonalInfusion,
  readCalculatorRadiance,
  selectionFacts,
  type CalculatorBuff,
} from '../../calculator';
import type { FormulaNode } from '../../shared/formula-tree';
import { stripRichText } from '../../shared/rich-text';
import { damageFamilyLabel, formatRecordLabel, realElementLabel } from '../../shared/workbench-labels';
import { defaultEnemy } from '../../workbench/axis-input';
import { stripSeparatorDot } from '../nle/layers';
import {
  buildBlockingErrors,
  getHitRecipientActorIds,
  syntheticDamageForReaction,
  type InspectorBuffIconSummary,
  type InspectorCaptureSpec,
  type InspectorTalentInputEntry,
  type TimelineDamageDiagnosis,
  type TimelineRecord,
} from './inspector-format';

function resolveEffectiveEnemyAt(project: Project, timeMs: number): Enemy {
  const base = project.enemy ?? defaultEnemy(100);
  const seg = project.enemySegments?.find(item => item.startMs <= timeMs && timeMs < item.endMs);
  if (!seg) return base;
  return {
    level: base.level,
    defenseReduction: seg.defenseReduction ?? base.defenseReduction,
    defenseIgnore: base.defenseIgnore,
    resistances: { ...base.resistances, ...seg.resistances },
  };
}

function computeDamageHeadlineTotals(
  point: DamagePoint | undefined,
  selected: ReturnType<typeof findBuildHit>,
): {
  criticalDamage: number | null;
  expectedDamage: number | null;
  evaluatedCritMode: 'critical' | 'noncritical' | 'expected' | null;
} {
  const val = point?.value;
  if (val === null || val === undefined || !Number.isFinite(val)) {
    return { criticalDamage: null, expectedDamage: null, evaluatedCritMode: null };
  }

  const real = point?.real;
  const output = real?.structured?.outputs[0];
  if (output?.computation.kind === 'bound-aggregate' && output.contributorIds.length > 1) {
    const isExpectedAggregate = (output.aggregation?.states.length ?? 0) > 1;
    return {
      criticalDamage: null,
      expectedDamage: isExpectedAggregate ? val : null,
      evaluatedCritMode: isExpectedAggregate ? 'expected' : null,
    };
  }
  const trace = real?.structured?.trace ?? [];
  const activeCritMult = real?.parts.crit;

  let evaluatedMode: 'critical' | 'noncritical' | 'expected' | null = null;
  let traceClampedRate: number | null = null;
  let traceCritRate: number | null = null;
  let traceCritDamage: number | null = null;
  for (const node of trace) {
    if (
      node.nodeId === 'mode'
      && node.value?.kind === 'enum'
      && (node.value.value === 'critical' || node.value.value === 'noncritical' || node.value.value === 'expected')
    ) {
      evaluatedMode = node.value.value;
    }
    if (node.value?.kind !== 'quantity' || !Number.isFinite(node.value.value)) continue;
    if (node.nodeId === 'clampedRate') traceClampedRate = node.value.value;
    else if (node.nodeId === 'critRate') traceCritRate = node.value.value;
    else if (node.nodeId === 'critDamage') traceCritDamage = node.value.value;
  }

  const isGuaranteedCrit = selected?.hit.critical === 'always';
  const isFixedNonCrit = output?.family === 'transformative'
    && traceClampedRate === null
    && traceCritRate === null
    && traceCritDamage === null
    && (activeCritMult === 1 || activeCritMult == null);

  if (isGuaranteedCrit || isFixedNonCrit) {
    return { criticalDamage: val, expectedDamage: val, evaluatedCritMode: evaluatedMode };
  }

  if (activeCritMult != null && Number.isFinite(activeCritMult) && activeCritMult > 0) {
    const rawRate = traceClampedRate ?? traceCritRate ?? real?.panel.stats.critRate ?? null;
    const critRate = rawRate != null && Number.isFinite(rawRate) ? Math.max(0, Math.min(1, rawRate)) : null;
    const rawDmg = traceCritDamage ?? real?.panel.stats.critDamage ?? null;
    const critDamage = rawDmg != null && Number.isFinite(rawDmg) ? rawDmg : null;
    const nonCrit = val / activeCritMult;

    const criticalDamage = evaluatedMode === 'critical'
      ? val
      : critDamage != null ? nonCrit * (1 + critDamage) : null;
    const expectedDamage = evaluatedMode === 'expected'
      ? val
      : critRate != null && critDamage != null ? nonCrit * (1 + critRate * critDamage) : null;

    return { criticalDamage, expectedDamage, evaluatedCritMode: evaluatedMode };
  }

  return {
    criticalDamage: evaluatedMode === 'critical' ? val : null,
    expectedDamage: evaluatedMode !== 'critical' ? val : null,
    evaluatedCritMode: evaluatedMode,
  };
}

/** Build only the formula drilldown tree for a single timeline damage record without full inspector diagnosis work. */
export function buildTimelineRecordFormulaTree(
  project: Project,
  record: TimelineRecord,
  point: DamagePoint | undefined,
): FormulaNode | null {
  if (!point?.real) return null;
  const damageReq = syntheticDamageForReaction(record);
  if (!damageReq) return null;
  const primaryActorId = getHitRecipientActorIds(record)[0] ?? record.actor;
  const actor = project.candidate.actors.find(entry => entry.id === primaryActorId);
  const build = actor?.build;
  const selected = record.damage ? findBuildHit(build, record.damage.hit) : undefined;
  const intervals = calculatorIntervals(project, primaryActorId, record.timeMs, record.id);
  const buffChoices = calculatorBuffChoices(project, primaryActorId, damageReq, record.timeMs, record.id, intervals);
  const guaranteedCrit = Boolean(!record.reactionEvent && selected?.hit.critical === 'always');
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

  // Align active buff summary strictly with DamageCalculator (`buff.checked` + `calculatorBuffReadouts`).
  const calculatorReadoutMap = calculatorBuffReadouts(point?.real, buffChoices);
  const activeBuffIcons: InspectorBuffIconSummary[] = buffChoices
    .filter(buff => buff.checked)
    .map(buff => {
      const detailText = buff.intro || buff.autoNote || buff.description;
      return {
        id: buff.id,
        icon: buff.icon,
        tone: buffOriginTone(buff),
        label: stripSeparatorDot([buffDisplayName(buff), buff.source, detailText ? stripRichText(detailText) : ''].filter(Boolean).join(' ')),
        rows: calculatorReadoutMap.get(buff.id) ?? [],
      };
    });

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

  const constellation = build?.constellation ?? 0;
  const mainPageFactKeys = calculatorMainPageFactKeys(selected, constellation);
  const selectedOutput = selected ? Object.values(selected.hit.damage)[0] : undefined;
  const hitFacts = selected
    ? selectionFacts(selectedOutput?.predicate, selected.entity.calculation.bundle)
    : [];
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
  const talentInputs: InspectorTalentInputEntry[] = [];
  if (record.damage && selected?.talent?.inputs) {
    const eventFacts = subjectFacts(record.damage.facts, { kind: 'event' });
    for (const input of selected.talent.inputs) {
      const raw = eventFacts?.[input.id]?.value;
      talentInputs.push({
        id: input.id,
        label: stripSeparatorDot(inputNames[input.id] ?? selected.entity.metadata.facts?.[input.id]?.label ?? buffFactNames[input.id] ?? input.id),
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
  const partyInfusionVal = record.damage ? subjectFacts(record.damage.facts, { kind: 'event' })?.[partyInfusionFact]?.value : undefined;
  const partyInfusionSpec = partyInfusions.length
    ? {
        options: partyInfusions,
        value: partyInfusionVal?.kind === 'enum' ? partyInfusionVal.value : 'none',
      }
    : undefined;

  const stateTrackBooleanAt = (actorId: string, stateKey: string, timeMs: number): boolean | undefined => {
    const actorOverrides = (project.stateOverrides ?? []).filter(entry => entry.actor === actorId && entry.stateKey === stateKey);
    const spans = resolveStateOverrideSpans(actorOverrides, Math.max(timeMs + 1, 600_000));
    const matchedOverride = spans.find(span => span.startMs <= timeMs && timeMs < span.endMs);
    if (matchedOverride?.override.value.kind === 'boolean') return matchedOverride.override.value.value;
    const run = result?.actionStateRuns?.find(entry => entry.actorId === actorId);
    const matchedSeg = run?.segments?.find(seg =>
      seg.stateKey === stateKey && seg.startMs <= timeMs && (seg.endMs === null || timeMs < seg.endMs),
    );
    if (matchedSeg?.value?.kind === 'boolean') return matchedSeg.value.value;
    return undefined;
  };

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
          ?? stateTrackBooleanAt(record.actor, personalInfusion.key, record.timeMs)
          ?? personalInfusion.defaultValue,
      }
    : undefined;

  const absorbedRaw = record.damage && selected
    ? calculatorAbsorbedElementSpec(selected, project.candidate.actors, record.actor)
    : undefined;
  const absorbedVal = record.damage && absorbedRaw
    ? subjectFacts(record.damage.facts, { kind: 'event' })?.absorbedElement?.value
    : undefined;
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
  const reactionChoices: TimelineDamageDiagnosis['reactionChoices'] = record.damage
    ? ['none', ...hitOrdinaryReactions(selected?.hit, hitElement)]
    : [];
  const hitInputs = record.damage ? calculatorApplicableHitInputs(selected, build) : [];

  const extraEventFields = record.damage && selected
    ? calculatorMainPageEventFields(selected, record.actor, constellation).map(field => ({
        ...field,
        label: stripSeparatorDot(field.label ?? selected.entity.metadata.facts?.[field.key]?.label ?? buffFactNames[field.key] ?? field.key),
        value: subjectFacts(record.damage!.facts, { kind: 'event' })?.[field.key]?.value,
      }))
    : [];

  // Capture source spec (for snapshotting hits)
  let captureSpec: InspectorCaptureSpec | undefined;
  if (record.damage && selected?.hit.snapshot) {
    const snap = selected.hit.snapshot;
    const candidates: InspectorCaptureSpec['candidates'] = [];
    for (const candidate of project.timeline) {
      if (candidate.actor !== record.actor || candidate.id === record.id) continue;
      if (candidate.timeMs > record.timeMs || (candidate.timeMs === record.timeMs && candidate.order >= record.order)) continue;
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
    captureSpec = {
      sourceSkillId: snap.sourceSkillId,
      sourceKind: snap.sourceKind ?? 'action-or-capture',
      recordId: record.damage.capture?.recordId,
      phase: record.damage.capture?.phase,
      candidates,
    };
  }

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
    intervals,
    factFields,
    hitFacts,
    mainPageFactKeys,
    actorNames,
    actorPanels,
    buildsByActorId,
    effectiveEnemy,
    hitElement: record.reactionEvent?.element ?? hitElement,
    guaranteedCrit,
    standalone: record.reactionEvent,
    hasCoordinatedDealer,
    coordinatedDealerId,
    blockingErrors,
    talentInputs,
    hitInputs,
    constellation,
    queryFacts: build?.character.metadata.facts,
    reactionChoices,
    hitOrdinalSpec,
    partyInfusionSpec,
    personalInfusionSpec,
    absorbedElementSpec,
    radianceSpec,
    extraEventFields,
    captureSpec,
  };
}

export interface TimelineDamageSelectionActorRow {
  actorId: string;
  actorName: string;
  element?: Element;
  hitCount: number;
  knownCount: number;
  expectedDamage: number;
  share: number;
}

export interface TimelineDamageSelectionSkillRow {
  key: string;
  actorId: string;
  actorName: string;
  element?: Element;
  label: string;
  hitCount: number;
  knownCount: number;
  expectedDamage: number;
  share: number;
}

export interface TimelineDamageSelectionBucketRow {
  key: string;
  label: string;
  element?: Element;
  hitCount: number;
  knownCount: number;
  expectedDamage: number;
  share: number;
}

export interface TimelineDamageSelectionHitRow {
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
}

export interface TimelineDamageSelectionSummary {
  recordIds: string[];
  hitCount: number;
  knownCount: number;
  totalExpectedDamage: number;
  startMs: number | null;
  endMs: number | null;
  durationMs: number | null;
  dps: number | null;
  byActor: TimelineDamageSelectionActorRow[];
  bySkill: TimelineDamageSelectionSkillRow[];
  byElement: TimelineDamageSelectionBucketRow[];
  byReaction: TimelineDamageSelectionBucketRow[];
  hits: TimelineDamageSelectionHitRow[];
}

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

function compareTimelineOrder(a: TimelineRecord, b: TimelineRecord): number {
  return a.timeMs - b.timeMs || a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** Collect only explicit damage records (`kind === 'damage'`) from a selection of timeline IDs. */
export function resolveSelectedDamageRecordIds(
  project: Project,
  selectedIds: readonly string[],
): string[] {
  if (!selectedIds.length) return [];
  const idSet = new Set(selectedIds);
  return project.timeline
    .filter(record => record.kind === 'damage' && idSet.has(record.id))
    .sort(compareTimelineOrder)
    .map(record => record.id);
}

/** Collect all damage records (`kind === 'damage'`) whose timestamps fall inside `[startMs, endMs]`. */
export function resolveDamageRecordIdsInRange(
  project: Project,
  range: { startMs: number; endMs: number } | null | undefined,
): string[] {
  if (!range || !Number.isFinite(range.startMs) || !Number.isFinite(range.endMs)) return [];
  const startMs = Math.min(range.startMs, range.endMs);
  const endMs = Math.max(range.startMs, range.endMs);
  if (endMs <= startMs) return [];
  return project.timeline
    .filter(record => record.kind === 'damage' && record.timeMs >= startMs && record.timeMs <= endMs)
    .sort(compareTimelineOrder)
    .map(record => record.id);
}

/** Summarize unified expected damage, DPS, and per-actor shares for a set of timeline damage records. */
export function summarizeTimelineDamageSelection(
  project: Project,
  result: EvaluationResult | undefined,
  recordIds: readonly string[],
  options?: { timeRange?: { startMs: number; endMs: number } | null },
): TimelineDamageSelectionSummary {
  const idSet = new Set(recordIds);
  const records = project.timeline
    .filter(record => record.kind === 'damage' && idSet.has(record.id))
    .sort(compareTimelineOrder);

  const actorMap = new Map(project.candidate.actors.map(actor => [actor.id, actor]));
  const pointMap = new Map((result?.points ?? []).map(point => [point.id, point]));
  const byActorMap = new Map<string, TimelineDamageSelectionActorRow>();
  const bySkillMap = new Map<string, TimelineDamageSelectionSkillRow>();
  const byElementMap = new Map<string, TimelineDamageSelectionBucketRow>();
  const byReactionMap = new Map<string, TimelineDamageSelectionBucketRow>();
  const rawHits: {
    recordId: string;
    timeMs: number;
    actorId: string;
    actorName: string;
    skillKey: string;
    skillLabel: string;
    element?: Element;
    reactionKey: string;
    reactionLabel: string;
    label: string;
    expectedDamage: number | null;
    evaluatedCritMode: 'critical' | 'noncritical' | 'expected' | null;
  }[] = [];

  let knownCount = 0;
  let totalExpectedDamage = 0;

  for (const record of records) {
    const primaryActorId = getHitRecipientActorIds(record)[0] ?? record.actor;
    const actor = actorMap.get(primaryActorId);
    const actorName = actor?.name ?? actor?.build?.character.identity.name ?? primaryActorId;
    const actorElement = actor?.build?.character.identity.element ?? actor?.element;
    const point = pointMap.get(record.id);
    const selected = record.damage ? findBuildHit(actor?.build, record.damage.hit) : undefined;
    const headline = computeDamageHeadlineTotals(point, selected);
    const expected = headline.expectedDamage
      ?? (point?.value != null && Number.isFinite(point.value) ? point.value : null);

    const resolvedElement: Element | undefined = record.reactionEvent?.element
      ?? (record.damage && selected
        ? calculatorHitElement(project, record.damage, selected, record.actor, record.timeMs, record.id)
        : undefined)
      ?? selected?.hit.element
      ?? actorElement;

    let reactionKey = 'direct';
    let reactionLabel = '直伤';
    if (record.reactionEvent) {
      reactionKey = record.reactionEvent.family;
      reactionLabel = damageFamilyLabel(record.reactionEvent.family);
    } else if (record.damage?.reaction && record.damage.reaction !== 'none') {
      const rType = typeof record.damage.reaction === 'string'
        ? record.damage.reaction
        : record.damage.reaction.type;
      reactionKey = rType;
      reactionLabel = (reactionNames as Record<string, string>)[rType] ?? damageFamilyLabel(rType);
    } else {
      const outputFamily = point?.real?.structured?.outputs[0]?.family;
      if (outputFamily && outputFamily !== 'ordinary' && outputFamily !== 'resistance-only') {
        reactionKey = outputFamily;
        reactionLabel = damageFamilyLabel(outputFamily);
      }
    }

    let row = byActorMap.get(primaryActorId);
    if (!row) {
      row = {
        actorId: primaryActorId,
        actorName,
        ...(actorElement ? { element: actorElement } : {}),
        hitCount: 0,
        knownCount: 0,
        expectedDamage: 0,
        share: 0,
      };
      byActorMap.set(primaryActorId, row);
    }
    row.hitCount++;

    const rawHitLabel = stripSeparatorDot(formatRecordLabel(project, record));
    const actorPrefixes = [actorName, actor?.build?.character.identity.name];
    const hitLabel = stripLeadingActorPrefix(rawHitLabel, actorPrefixes);
    const skillId = selected?.talent?.id
      ?? (record.damage ? record.damage.hit.hitId : undefined)
      ?? record.reactionEvent?.family
      ?? record.sceneHit?.scene.id
      ?? record.id;
    const skillLabel = stripLeadingActorPrefix(
      stripSeparatorDot(selected?.talent?.name ?? hitLabel),
      actorPrefixes,
    );
    const skillKey = `${primaryActorId}|${skillId}`;
    let skillRow = bySkillMap.get(skillKey);
    if (!skillRow) {
      skillRow = {
        key: skillKey,
        actorId: primaryActorId,
        actorName,
        ...(resolvedElement ? { element: resolvedElement } : {}),
        label: skillLabel,
        hitCount: 0,
        knownCount: 0,
        expectedDamage: 0,
        share: 0,
      };
      bySkillMap.set(skillKey, skillRow);
    }
    skillRow.hitCount++;

    const elementKey = resolvedElement ?? 'physical';
    let elementRow = byElementMap.get(elementKey);
    if (!elementRow) {
      elementRow = {
        key: elementKey,
        label: `${realElementLabel(elementKey)}伤害`,
        element: elementKey,
        hitCount: 0,
        knownCount: 0,
        expectedDamage: 0,
        share: 0,
      };
      byElementMap.set(elementKey, elementRow);
    }
    elementRow.hitCount++;

    let reactionRow = byReactionMap.get(reactionKey);
    if (!reactionRow) {
      reactionRow = {
        key: reactionKey,
        label: reactionLabel,
        ...(resolvedElement ? { element: resolvedElement } : {}),
        hitCount: 0,
        knownCount: 0,
        expectedDamage: 0,
        share: 0,
      };
      byReactionMap.set(reactionKey, reactionRow);
    }
    reactionRow.hitCount++;

    if (expected !== null && Number.isFinite(expected)) {
      knownCount++;
      row.knownCount++;
      skillRow.knownCount++;
      elementRow.knownCount++;
      reactionRow.knownCount++;
      totalExpectedDamage += expected;
      row.expectedDamage += expected;
      skillRow.expectedDamage += expected;
      elementRow.expectedDamage += expected;
      reactionRow.expectedDamage += expected;
    }

    rawHits.push({
      recordId: record.id,
      timeMs: record.timeMs,
      actorId: primaryActorId,
      actorName,
      skillKey,
      skillLabel,
      ...(resolvedElement ? { element: resolvedElement } : {}),
      reactionKey,
      reactionLabel,
      label: hitLabel,
      expectedDamage: expected !== null && Number.isFinite(expected) ? expected : null,
      evaluatedCritMode: headline.evaluatedCritMode,
    });
  }

  const byActor = [...byActorMap.values()]
    .map(row => ({
      ...row,
      share: totalExpectedDamage > 0 ? row.expectedDamage / totalExpectedDamage : 0,
    }))
    .sort((a, b) => b.expectedDamage - a.expectedDamage || b.hitCount - a.hitCount || a.actorName.localeCompare(b.actorName));

  const bySkill = [...bySkillMap.values()]
    .map(row => ({
      ...row,
      share: totalExpectedDamage > 0 ? row.expectedDamage / totalExpectedDamage : 0,
    }))
    .sort((a, b) => b.expectedDamage - a.expectedDamage || b.hitCount - a.hitCount || a.label.localeCompare(b.label));

  const byElement = [...byElementMap.values()]
    .map(row => ({
      ...row,
      share: totalExpectedDamage > 0 ? row.expectedDamage / totalExpectedDamage : 0,
    }))
    .sort((a, b) => b.expectedDamage - a.expectedDamage || b.hitCount - a.hitCount || a.label.localeCompare(b.label));

  const byReaction = [...byReactionMap.values()]
    .map(row => ({
      ...row,
      share: totalExpectedDamage > 0 ? row.expectedDamage / totalExpectedDamage : 0,
    }))
    .sort((a, b) => b.expectedDamage - a.expectedDamage || b.hitCount - a.hitCount || a.label.localeCompare(b.label));

  const hits: TimelineDamageSelectionHitRow[] = rawHits.map(item => ({
    ...item,
    share: item.expectedDamage !== null && totalExpectedDamage > 0 ? item.expectedDamage / totalExpectedDamage : 0,
  }));

  const explicitRange = options?.timeRange && options.timeRange.endMs > options.timeRange.startMs
    ? options.timeRange
    : null;
  const startMs = explicitRange
    ? explicitRange.startMs
    : records.length ? records[0].timeMs : null;
  const endMs = explicitRange
    ? explicitRange.endMs
    : records.length ? records[records.length - 1].timeMs : null;
  const durationMs = startMs !== null && endMs !== null && Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs
    ? endMs - startMs
    : null;
  const dps = durationMs !== null && knownCount > 0 ? totalExpectedDamage / (durationMs / 1000) : null;

  return {
    recordIds: records.map(record => record.id),
    hitCount: records.length,
    knownCount,
    totalExpectedDamage,
    startMs,
    endMs,
    durationMs,
    dps,
    byActor,
    bySkill,
    byElement,
    byReaction,
    hits,
  };
}
