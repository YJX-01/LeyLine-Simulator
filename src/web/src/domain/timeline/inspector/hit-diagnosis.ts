import {
  findBuildHit,
  partyInfusionFact,
  subjectFacts,
  talentInputMaximum,
  type DamagePoint,
  type EvaluationResult,
  type Project,
} from '@leyline/schema';
import { hitOrdinaryReactions } from '@leyline/schema/hit-bindings';
import {
  buffDisplayName,
  buffFactNames,
  buffOriginTone,
  buffScopeInfo,
  buffTargetLabel,
  buffValueTone,
  buildDamageFormulaTree,
  calculatorAbsorbedElementSpec,
  calculatorBuffChoices,
  calculatorBuffReadouts,
  calculatorHitElement,
  calculatorMainPageEventFields,
  calculatorPartyInfusionOptions,
  calculatorPersonalInfusion,
  calculatorSelectableRadiance,
  inputNames,
  nullSourceInstanceId,
  readCalculatorPersonalInfusion,
  readCalculatorRadiance,
  type CalculatorBuff,
} from '../../calculator';
import { stripRichText } from '../../shared/rich-text';
import { formatRecordLabel } from '../../shared/workbench-labels';
import { stripSeparatorDot } from '../nle/layers';
import {
  buildBlockingErrors,
  collectPointEffectValues,
  formatContributionAmount,
  getHitRecipientActorIds,
  syntheticDamageForReaction,
  type InspectorActiveBuffDetail,
  type InspectorBuffIconSummary,
  type InspectorCaptureSpec,
  type InspectorTalentInputEntry,
  type TimelineDamageDiagnosis,
  type TimelineRecord,
} from './shared';

function computeDamageHeadlineTotals(
  record: TimelineRecord,
  point: DamagePoint | undefined,
  selected: ReturnType<typeof findBuildHit>,
): { criticalDamage: number | null; expectedDamage: number | null } {
  const val = point?.value;
  if (val === null || val === undefined || !Number.isFinite(val)) {
    return { criticalDamage: null, expectedDamage: null };
  }

  const critMode = record.damage?.crit ?? 'expected';
  const real = point?.real;
  const output = real?.structured?.outputs[0];
  const trace = real?.structured?.trace ?? [];
  const activeCritMult = real?.parts.crit;

  let traceClampedRate: number | null = null;
  let traceCritRate: number | null = null;
  let traceCritDamage: number | null = null;
  for (const node of trace) {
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

    const criticalDamage = critMode === 'critical'
      ? val
      : critDamage != null ? nonCrit * (1 + critDamage) : null;
    const expectedDamage = critMode === 'expected'
      ? val
      : critRate != null && critDamage != null ? nonCrit * (1 + critRate * critDamage) : null;

    return { criticalDamage, expectedDamage };
  }

  return {
    criticalDamage: critMode === 'critical' ? val : null,
    expectedDamage: critMode !== 'critical' ? val : null,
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

  const buffChoices: CalculatorBuff[] = damageReq
    ? calculatorBuffChoices(project, primaryActorId, damageReq, record.timeMs, record.id)
    : [];

  const formulaTree = point?.real && damageReq
    ? buildDamageFormulaTree({
        real: point.real,
        damage: damageReq,
        buffs: buffChoices,
        build,
        actors: project.candidate.actors,
      })
    : null;

  // Map actual evaluated effect contributions for top-right active buff icon summary
  const pointEffects = collectPointEffectValues(point);
  const buffsById = new Map(buffChoices.map(buff => [buff.id, buff]));
  const readoutsByBuffId = new Map<string, string[]>();

  for (const entry of pointEffects) {
    const exact = buffsById.get(entry.instanceId);
    const fallbackKey = exact ? undefined : nullSourceInstanceId(entry.instanceId);
    const buff = exact ?? (fallbackKey ? buffsById.get(fallbackKey) : undefined);
    if (buff) {
      const modifier = buff.modifiers.find(m => m.id === entry.modifierId);
      const targetLabel = modifier ? buffTargetLabel(modifier.target) : buffTargetLabel(entry.modifierId);
      const formatted = formatContributionAmount(modifier?.target ?? entry.modifierId, entry.value, entry.unit);
      const list = readoutsByBuffId.get(buff.id) ?? [];
      const text = `${targetLabel} ${formatted}`;
      if (!list.includes(text)) list.push(text);
      readoutsByBuffId.set(buff.id, list);
    }
  }

  const activeBuffIcons: InspectorBuffIconSummary[] = [];
  const activeBuffDetails: InspectorActiveBuffDetail[] = [];
  const calculatorReadoutMap = calculatorBuffReadouts(point?.real, buffChoices);

  for (const buff of buffChoices) {
    const readouts = readoutsByBuffId.get(buff.id) ?? [];
    if (!buff.disabled && (readouts.length > 0 || buff.checked)) {
      const calcRows = calculatorReadoutMap.get(buff.id) ?? [];
      const fallbackRows: [string, string][] = readouts.map(text => {
        const idx = text.lastIndexOf(' ');
        return idx > 0 ? [text.slice(0, idx), text.slice(idx + 1)] : [text, ''];
      });
      const resolvedRows = calcRows.length ? calcRows : fallbackRows;
      const detailText = buff.intro || buff.autoNote || buff.description;
      const originTone = buffOriginTone(buff);
      const scopeInfo = buffScopeInfo(buff.recipientScope);
      const valueText = readouts.length
        ? readouts.join(' / ')
        : (resolvedRows.length
          ? resolvedRows.map(([k, v]) => [k, v].filter(Boolean).join(' ')).join(' / ')
          : undefined);
      activeBuffIcons.push({
        id: buff.id,
        icon: buff.icon,
        tone: originTone,
        label: stripSeparatorDot([buffDisplayName(buff), buff.source, detailText ? stripRichText(detailText) : ''].filter(Boolean).join(' ')),
        rows: resolvedRows,
      });
      activeBuffDetails.push({
        id: buff.id,
        name: buff.name,
        ...(buff.alias ? { alias: buff.alias } : {}),
        ...(buff.code ? { code: buff.code } : {}),
        source: buff.source,
        ...(buff.originTag ? { originTag: buff.originTag } : {}),
        originTone,
        ...(scopeInfo ? { scopeTag: scopeInfo.label, scopeTone: scopeInfo.tone } : {}),
        ...(detailText ? { note: detailText } : {}),
        ...(valueText ? { valueText } : {}),
        valueTone: buffValueTone(buff, true),
        icon: buff.icon,
      });
    }
  }

  // Talent inputs & hit condition controls (aligned with CalculatorHitConditions)
  const constellation = build?.constellation ?? 0;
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
        value: readCalculatorPersonalInfusion(record.damage, record.actor, personalInfusion.key) ?? personalInfusion.defaultValue,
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
  const hitInputs = record.damage && selected?.talent?.inputs ? selected.talent.inputs : [];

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
  const { criticalDamage, expectedDamage } = computeDamageHeadlineTotals(record, point, selected);

  return {
    criticalDamage,
    expectedDamage,
    formulaTree,
    activeBuffIcons,
    activeBuffDetails,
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
