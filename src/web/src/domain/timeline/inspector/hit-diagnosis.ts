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
  readCalculatorPersonalInfusion,
  readCalculatorRadiance,
  selectionFacts,
  type CalculatorBuff,
} from '../../calculator';
import { stripRichText } from '../../shared/rich-text';
import { formatRecordLabel } from '../../shared/workbench-labels';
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
} from './shared';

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
): { criticalDamage: number | null; expectedDamage: number | null } {
  const val = point?.value;
  if (val === null || val === undefined || !Number.isFinite(val)) {
    return { criticalDamage: null, expectedDamage: null };
  }

  const real = point?.real;
  const output = real?.structured?.outputs[0];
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
    return { criticalDamage: val, expectedDamage: val };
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

    return { criticalDamage, expectedDamage };
  }

  return {
    criticalDamage: evaluatedMode === 'critical' ? val : null,
    expectedDamage: evaluatedMode !== 'critical' ? val : null,
  };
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
