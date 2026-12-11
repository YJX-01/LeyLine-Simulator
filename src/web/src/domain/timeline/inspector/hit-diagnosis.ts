import {
  calculatorHitFactFields,
  calculatorHitRadiance,
  calculatorPersonalInfusion,
  grantedBuildEffects,
} from '@leyline/engine';
import {
  findBuildHit,
  partyInfusionFact,
  subjectFacts,
  talentInputMaximum,
  type DamagePoint,
  type EvaluationResult,
  type FactSubject,
  type Project,
  type RequiredInput,
  type ValueType,
} from '@leyline/schema';
import {
  buffDisplayName,
  buffFactNames,
  buffOriginTone,
  buffShortName,
  buffTargetLabel,
  buildDamageFormulaTree,
  calculatorBuffChoices,
  calculatorBuffReadouts,
  calculatorMainPageEventFields,
  calculatorMainPageFactKeys,
  calculatorPartyInfusionOptions,
  entityFactLabel,
  formatCalculatorDiagnostic,
  inputNames,
  nullSourceInstanceId,
  type CalculatorBuff,
} from '../../calculator';
import { stripRichText } from '../../shared/rich-text';
import { actorLabel, definitionLabel, effectLabel, formatRecordLabel } from '../../shared/workbench-labels';
import { resolveBuildBuffDisplayName } from '../actions/timeline-quick-options';
import { stripSeparatorDot } from '../nle/layers';
import { buildAssumptionEntries } from './assumptions';
import {
  buildBlockingErrors,
  collectPointEffectValues,
  formatContributionAmount,
  getHitRecipientActorIds,
  getHitTarget,
  isRecordEligibleForBuffGrant,
  resolveEffectInstanceTarget,
  resolveSubjectFromScope,
  syntheticDamageForReaction,
  type InspectorActiveBuffEntry,
  type InspectorBuffIconSummary,
  type InspectorCaptureSpec,
  type InspectorExplicitApplicationEntry,
  type InspectorFactFieldEntry,
  type InspectorInactiveBuffEntry,
  type InspectorMissingInputEntry,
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
  const hitTarget = getHitTarget(record);
  const primaryActorId = getHitRecipientActorIds(record)[0] ?? record.actor;
  const actor = project.candidate.actors.find(entry => entry.id === primaryActorId);
  const build = actor?.build;
  const damageReq = syntheticDamageForReaction(record);
  const selected = record.damage ? findBuildHit(build, record.damage.hit) : undefined;
  const effectInstances = result?.effectInstances ?? [];
  const effectInstancesById = new Map(effectInstances.map(entry => [entry.id, entry]));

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

  // Map actual evaluated effect contributions for this hit
  const pointEffects = collectPointEffectValues(point);
  const buffsById = new Map(buffChoices.map(buff => [buff.id, buff]));
  const readoutsByBuffId = new Map<string, string[]>();
  const matchedInstanceIds = new Set<string>();

  for (const entry of pointEffects) {
    const exact = buffsById.get(entry.instanceId);
    const fallbackKey = exact ? undefined : nullSourceInstanceId(entry.instanceId);
    const candidate = fallbackKey ? buffsById.get(fallbackKey) : undefined;
    const buff = exact ?? candidate;
    if (buff) {
      const modifier = buff.modifiers.find(m => m.id === entry.modifierId);
      const targetLabel = modifier ? buffTargetLabel(modifier.target) : buffTargetLabel(entry.modifierId);
      const formatted = formatContributionAmount(modifier?.target ?? entry.modifierId, entry.value, entry.unit);
      const list = readoutsByBuffId.get(buff.id) ?? [];
      const text = `${targetLabel} ${formatted}`;
      if (!list.includes(text)) list.push(text);
      readoutsByBuffId.set(buff.id, list);
      matchedInstanceIds.add(entry.instanceId);
    }
  }

  const requiredInputs: RequiredInput[] = (point?.real?.structured?.requiredInputs ?? []).filter(item => item.requiredBy.length > 0);
  const missingFactKeys = new Set(requiredInputs.map(item => item.key));
  const applicationsById = new Map((hitTarget?.effectApplications ?? []).map(entry => [entry.instanceId, entry.active]));

  const activeBuffs: InspectorActiveBuffEntry[] = [];
  const activeBuffIcons: InspectorBuffIconSummary[] = [];
  const inactiveBuffs: InspectorInactiveBuffEntry[] = [];
  const seenActiveIds = new Set<string>();
  const calculatorReadoutMap = calculatorBuffReadouts(point?.real, buffChoices);

  for (const buff of buffChoices) {
    const readouts = readoutsByBuffId.get(buff.id) ?? [];
    const hasEngineInstance = effectInstancesById.has(buff.id);
    const label = stripSeparatorDot(buffShortName(buff));
    const sourceLabel = stripSeparatorDot([buff.source, buff.originTag].filter(Boolean).join(' '));
    const appState = applicationsById.get(buff.id);

    if (!buff.disabled && (readouts.length > 0 || buff.checked)) {
      seenActiveIds.add(buff.id);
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
      activeBuffs.push({
        id: buff.id,
        instanceId: hasEngineInstance ? buff.id : undefined,
        label,
        sourceLabel,
        readouts: readouts.length ? readouts : (buff.description ? [stripSeparatorDot(buff.description)] : []),
        canDisable: hasEngineInstance,
        explicit: buff.explicit,
        applicationState: appState,
      });
    } else if (buff.relevant) {
      let reason: InspectorInactiveBuffEntry['reason'] = 'untriggered';
      let reasonLabel = '未触发或未满足条件';
      if (buff.disabled) {
        reason = 'disabled';
        reasonLabel = '已禁用';
      } else if (buff.explicit && appState !== true) {
        reason = 'explicit';
        reasonLabel = appState === false ? '本击已设不适用' : '需显式确认适用';
      } else if (buff.fields.some(f => missingFactKeys.has(f.key)) || buff.requirements.some(r => missingFactKeys.has(r.key))) {
        reason = 'missing-input';
        reasonLabel = '缺少必要条件';
      } else if (buff.triggerSkill || buff.confirmTrigger) {
        reason = 'untriggered';
        reasonLabel = '时间轴内未触发';
      }
      inactiveBuffs.push({
        id: buff.id,
        instanceId: hasEngineInstance ? buff.id : undefined,
        label,
        sourceLabel,
        reason,
        reasonLabel,
        canEnableRevision: buff.disabled && hasEngineInstance,
        explicit: buff.explicit,
        applicationState: appState,
      });
    }
  }

  // Include any remaining engine effectValues not matched to a CalculatorBuff card (e.g. direct/custom effects)
  for (const entry of pointEffects) {
    if (matchedInstanceIds.has(entry.instanceId) || seenActiveIds.has(entry.instanceId)) continue;
    const resolved = resolveEffectInstanceTarget(project, effectInstancesById, entry.instanceId, entry.modifierId);
    if (!resolved) continue;
    seenActiveIds.add(entry.instanceId);
    activeBuffs.push({
      id: entry.instanceId,
      instanceId: entry.instanceId,
      label: resolved.label,
      sourceLabel: resolved.sourceLabel,
      readouts: [`${buffTargetLabel(resolved.targetId)} ${formatContributionAmount(resolved.targetId, entry.value, entry.unit)}`],
      canDisable: true,
      explicit: Boolean(effectInstancesById.get(entry.instanceId)?.requiresApplication),
      applicationState: applicationsById.get(entry.instanceId),
    });
  }

  // Include custom formula effects (non-structured definitions)
  for (const source of point?.formula.effects ?? []) {
    const id = `${source.definition}/${source.effect}/${source.action ?? ''}`;
    if (seenActiveIds.has(id)) continue;
    seenActiveIds.add(id);
    activeBuffs.push({
      id,
      label: stripSeparatorDot(effectLabel(project, source.definition, source.effect)),
      sourceLabel: stripSeparatorDot(definitionLabel(project, source.definition)),
      readouts: [],
      canDisable: false,
      explicit: false,
    });
  }

  // Talent inputs & hit condition controls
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

  const radiance = record.damage && selected ? calculatorHitRadiance(selected) : undefined;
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

  // Explicit effectApplications list
  const explicitApplications: InspectorExplicitApplicationEntry[] = [];
  const seenAppIds = new Set<string>();
  if (hitTarget) {
    const recipientIds = getHitRecipientActorIds(record);
    for (const inst of effectInstances) {
      if (!inst.requiresApplication || inst.disabled) continue;
      if (!inst.permanent && (record.timeMs < inst.startMs || record.timeMs >= inst.endMs)) continue;
      const owner = project.candidate.actors.find(a => a.id === inst.owner);
      const grant = owner?.build
        ? grantedBuildEffects(owner.build).find(g =>
            g.effect.identity.id === (inst.content?.rule ?? inst.effect)
            || g.effect.buff?.id === (inst.content?.rule ?? inst.effect),
          )
        : undefined;
      if (grant) {
        if (!isRecordEligibleForBuffGrant(project, inst.owner, grant, record)) continue;
      } else if (
        inst.recipient !== 'team'
        && inst.recipient !== 'target'
        && !recipientIds.includes(inst.recipient)
        && !(inst.recipient === 'self' && recipientIds.includes(inst.owner))
      ) {
        continue;
      }
      if (seenAppIds.has(inst.id)) continue;
      seenAppIds.add(inst.id);
      const ownerName = actorLabel(project, inst.owner);
      const label = grant
        ? stripSeparatorDot(resolveBuildBuffDisplayName(grant, ownerName).label)
        : stripSeparatorDot(definitionLabel(project, inst.definition));
      explicitApplications.push({
        instanceId: inst.id,
        label,
        sourceLabel: ownerName,
        active: applicationsById.get(inst.id),
      });
    }
    for (const entry of hitTarget.effectApplications ?? []) {
      if (seenAppIds.has(entry.instanceId)) continue;
      seenAppIds.add(entry.instanceId);
      const inst = effectInstancesById.get(entry.instanceId);
      explicitApplications.push({
        instanceId: entry.instanceId,
        label: inst ? stripSeparatorDot(definitionLabel(project, inst.definition)) : entry.instanceId,
        sourceLabel: inst ? actorLabel(project, inst.owner) : '已记录效果',
        active: entry.active,
      });
    }
  }

  // Custom editable facts (from hit, buffs, and already-recorded facts)
  const mainKeys = calculatorMainPageFactKeys(selected, constellation);
  mainKeys.add('targetsHit');
  const customFactMap = new Map<string, InspectorFactFieldEntry>();

  const registerFactField = (
    subject: FactSubject,
    key: string,
    type: ValueType,
    rawLabel?: string,
    max?: number,
    isMissing = false,
  ) => {
    const onOwnerOrEvent = subject.kind === 'event' || (subject.kind === 'actor' && subject.id === primaryActorId);
    if (onOwnerOrEvent && mainKeys.has(key)) return;
    if (key === 'onField' || key === 'hpRatio') return;
    const id = JSON.stringify([subject, key]);
    const existing = customFactMap.get(id);
    if (existing) {
      if (isMissing) existing.isMissing = true;
      if (max !== undefined && (existing.max === undefined || max > existing.max)) existing.max = max;
      return;
    }
    const recordedFact = hitTarget ? subjectFacts(hitTarget.facts, subject)?.[key] : undefined;
    const subjectPrefix = subject.kind === 'actor'
      ? (subject.id === primaryActorId ? '' : actorLabel(project, subject.id))
      : subject.kind === 'target' ? '目标' : subject.kind === 'team' ? '队伍' : '';
    const baseLabel = stripSeparatorDot(
      rawLabel
      ?? entityFactLabel(project.candidate.actors, key, actor)
      ?? buffFactNames[key]
      ?? inputNames[key]
      ?? key,
    );
    const label = subjectPrefix && !baseLabel.startsWith(subjectPrefix) ? `${subjectPrefix} ${baseLabel}` : baseLabel;
    customFactMap.set(id, {
      id,
      subject,
      key,
      label,
      type,
      value: recordedFact?.value,
      provenance: recordedFact?.provenance,
      ...(max !== undefined ? { max } : {}),
      ...(isMissing ? { isMissing: true } : {}),
    });
  };

  if (hitTarget) {
    if (record.damage && selected) {
      for (const field of calculatorHitFactFields(selected, record.actor, record.actor, constellation)) {
        if (field.subject) registerFactField(field.subject, field.key, field.type, field.label);
      }
    }
    for (const buff of buffChoices) {
      for (const field of buff.fields) {
        if (field.fromTrigger || !field.subject) continue;
        const max = buff.fieldMaxes?.[JSON.stringify([field.subject, field.key])]
          ?? (buff.stacks?.key === field.key ? buff.stacks.max : undefined);
        registerFactField(field.subject, field.key, field.type, field.label, max);
      }
    }
    for (const row of hitTarget.facts ?? []) {
      for (const [key, fact] of Object.entries(row.values)) {
        if (fact.provenance === 'preset' || !fact.value) continue;
        const inferredType: ValueType = fact.value.kind === 'boolean'
          ? { kind: 'boolean' }
          : fact.value.kind === 'enum'
            ? { kind: 'enum', values: [fact.value.value] }
            : { kind: 'quantity', unit: fact.value.unit };
        registerFactField(row.subject, key, inferredType);
      }
    }
  }

  const hasNumericValue = point?.value !== null && point?.value !== undefined && Number.isFinite(point.value);
  const blockingErrors = buildBlockingErrors(result, record, point, build, selected, hasNumericValue);
  const assumptions = buildAssumptionEntries(
    project,
    record,
    point,
    primaryActorId,
    actor,
    selected,
    effectInstancesById,
    buffsById,
    talentInputs,
    explicitApplications,
    captureSpec,
    personalInfusionSpec,
  );

  // Build missingInputs list only when damage failed to produce a numeric value
  const missingInputs: InspectorMissingInputEntry[] = [];
  const seenMissing = new Set<string>();
  const allFields = [...customFactMap.values()];

  if (!hasNumericValue) {
    for (const req of requiredInputs) {
      const dedup = `${req.scope}|${req.key}`;
      if (seenMissing.has(dedup)) continue;
      seenMissing.add(dedup);

      if (req.key === 'critMode') {
        missingInputs.push({ id: dedup, key: req.key, label: '暴击口径', kind: 'crit' });
        continue;
      }
      if (req.key === 'reactionMode') {
        missingInputs.push({ id: dedup, key: req.key, label: '元素反应', kind: 'reaction' });
        continue;
      }
      if (req.scope === 'capture') {
        missingInputs.push({ id: dedup, key: req.key, label: '属性捕获来源', kind: 'capture' });
        continue;
      }
      if (req.scope === 'effect-applicability') {
        const app = explicitApplications.find(a => a.instanceId === req.key);
        missingInputs.push({
          id: dedup,
          key: req.key,
          label: app ? `${app.label} 适用确认` : '显式增益适用确认',
          kind: 'effect-application',
          instanceId: req.key,
        });
        continue;
      }
      if (req.scope === 'target' && (req.key === 'level' || req.key.startsWith('resistance.') || req.key === 'defenseReduction')) {
        missingInputs.push({ id: dedup, key: req.key, label: '目标等级与抗性配置', kind: 'enemy' });
        continue;
      }

      const subject = resolveSubjectFromScope(project, record, req.scope, primaryActorId);
      if (!subject) continue;
      const talentInput = subject.kind === 'event' ? talentInputs.find(t => t.id === req.key) : undefined;
      const label = stripSeparatorDot(
        formatCalculatorDiagnostic(`计算事实尚未明确：${req.key}`, {
          actors: project.candidate.actors,
          factFields: allFields,
          requiredInputs,
        }).replace(/^需填写/, ''),
      );
      const recordedFact = hitTarget ? subjectFacts(hitTarget.facts, subject)?.[req.key] : undefined;
      registerFactField(subject, req.key, req.type, label, talentInput?.max, true);
      missingInputs.push({
        id: dedup,
        key: req.key,
        label,
        kind: 'fact',
        subject,
        valueType: req.type,
        currentValue: recordedFact?.value,
        min: talentInput?.min,
        max: talentInput?.max ?? customFactMap.get(JSON.stringify([subject, req.key]))?.max,
        integer: talentInput?.integer ?? (req.type.kind === 'quantity' && (req.type.unit === 'count' || req.type.integer)),
      });
    }
  }

  // Sort customFactFields: missing first, then recorded explicit, then rest
  const customFactFields = [...customFactMap.values()].sort((a, b) => {
    const score = (item: InspectorFactFieldEntry) => (item.isMissing ? 3 : item.provenance === 'explicit' ? 2 : item.provenance === 'recorded' ? 1 : 0);
    return score(b) - score(a) || a.label.localeCompare(b.label, 'zh-CN');
  });

  return {
    formulaTree,
    activeBuffs,
    activeBuffIcons,
    inactiveBuffs,
    missingInputs,
    blockingErrors,
    assumptions,
    talentInputs,
    hitOrdinalSpec,
    partyInfusionSpec,
    personalInfusionSpec,
    absorbedElementSpec,
    radianceSpec,
    extraEventFields,
    customFactFields,
    explicitApplications,
    captureSpec,
  };
}
