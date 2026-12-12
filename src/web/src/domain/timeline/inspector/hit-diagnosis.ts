import {
  calculatorSelectableRadiance,
  calculatorPersonalInfusion,
} from '@leyline/engine';
import {
  findBuildHit,
  partyInfusionFact,
  subjectFacts,
  talentInputMaximum,
  type DamagePoint,
  type EvaluationResult,
  type Project,
} from '@leyline/schema';
import {
  buffDisplayName,
  buffFactNames,
  buffOriginTone,
  buffTargetLabel,
  buildDamageFormulaTree,
  calculatorBuffChoices,
  calculatorBuffReadouts,
  calculatorMainPageEventFields,
  calculatorPartyInfusionOptions,
  inputNames,
  nullSourceInstanceId,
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
  type InspectorBuffIconSummary,
  type InspectorCaptureSpec,
  type InspectorTalentInputEntry,
  type TimelineDamageDiagnosis,
  type TimelineRecord,
} from './shared';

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
  const calculatorReadoutMap = calculatorBuffReadouts(point?.real, buffChoices);

  for (const buff of buffChoices) {
    const readouts = readoutsByBuffId.get(buff.id) ?? [];
    if (!buff.disabled && (readouts.length > 0 || buff.checked)) {
      const calcRows = calculatorReadoutMap.get(buff.id) ?? [];
      const fallbackRows: [string, string][] = readouts.map(text => {
        const idx = text.lastIndexOf(' ');
        return idx > 0 ? [text.slice(0, idx), text.slice(idx + 1)] : [text, ''];
      });
      const detailText = buff.intro || buff.autoNote || buff.description;
      activeBuffIcons.push({
        id: buff.id,
        icon: buff.icon,
        tone: buffOriginTone(buff),
        label: stripSeparatorDot([buffDisplayName(buff), buff.source, detailText ? stripRichText(detailText) : ''].filter(Boolean).join(' ')),
        rows: calcRows.length ? calcRows : fallbackRows,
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

  const personalInfusion = record.damage && selected
    ? calculatorPersonalInfusion(selected, constellation, record.actor)
    : undefined;
  const personalInfusionVal = personalInfusion && record.damage
    ? subjectFacts(record.damage.facts, { kind: 'actor', id: record.actor })?.[personalInfusion.key]?.value
    : undefined;
  const personalInfusionSpec = personalInfusion
    ? {
        key: personalInfusion.key,
        element: personalInfusion.element,
        label: stripSeparatorDot(personalInfusion.label),
        value: personalInfusionVal?.kind === 'boolean' ? personalInfusionVal.value : personalInfusion.defaultValue,
      }
    : undefined;

  const absorbedVal = record.damage && selected?.hit.elementBy === 'absorbedElement'
    ? subjectFacts(record.damage.facts, { kind: 'event' })?.absorbedElement?.value
    : undefined;
  const absorbedElementSpec = record.damage && selected?.hit.elementBy === 'absorbedElement'
    ? { value: absorbedVal?.kind === 'enum' ? absorbedVal.value : 'none' }
    : undefined;

  const radiance = record.damage && selected ? calculatorSelectableRadiance(selected, build) : undefined;
  const radianceVal = radiance && record.damage
    ? subjectFacts(record.damage.facts, { kind: 'actor', id: record.actor })?.radiance?.value
    : undefined;
  const radianceSpec = radiance
    ? {
        options: radiance.validOptions,
        value: radianceVal?.kind === 'enum' ? radianceVal.value : radiance.defaultValue,
      }
    : undefined;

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

  return {
    formulaTree,
    activeBuffIcons,
    blockingErrors,
    talentInputs,
    hitOrdinalSpec,
    partyInfusionSpec,
    personalInfusionSpec,
    absorbedElementSpec,
    radianceSpec,
    extraEventFields,
    captureSpec,
  };
}
