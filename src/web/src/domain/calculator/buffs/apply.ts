import {
  buildRecipientIdentity,
  calculationEffectInstanceId,
  effectRecipientMatches,
  grantedBuildEffects,
  grantedGleamEffects,
  grantedPolarFieldEffects,
  grantedResonances,
  instanceActive,
  inactiveBuffControl,
  projectBuffContext,
} from '@leyline/engine';
import {
  projectSchema,
  putHitFact,
  subjectFacts,
  type CombatConditions,
  type DamageRequest,
  type Project,
  type TimelineBuff,
  type Value,
} from '@leyline/schema';
import {
  bindingFactFields,
  calculatorFactPreset,
  calculatorFactValue,
  calculatorIntervals,
  derivedTeamFactKeys,
  setCalculatorFact,
  withCurrentConditions,
  type CalculatorFactSetting,
} from '../hits';
import { withoutAutoExpand } from '../hits/conditions';
import { buffFactValue, calculatorBuffChecked, buffConditionsMet, calculatorEffectControls } from './controls';
import type { BuffSelection, CalculatorBuffEvaluationEntry, RuntimeBuffContext, RuntimeEffectInstance } from './types';

/** Apply the same selection defaults to a new calculation and to the picker. */
export function resolveBuffSelection(
  choices: readonly BuffSelection[],
  damage: DamageRequest,
  intervals: CombatConditions,
  actorId: string,
  changes: ReadonlyMap<string, boolean>,
) {
  const selected = new Map(changes);
  const current = withCurrentConditions(damage, intervals, actorId);
  for (const item of choices) {
    const absent = (key: string, subject?: CalculatorFactSetting['subject']) => buffFactValue(item, current, key, subject) === undefined;
    const isChecked = selected.has(item.id)
      ? Boolean(selected.get(item.id) && buffConditionsMet(item, current))
      : calculatorBuffChecked(item, current);
    if (isChecked) continue;
    if (item.triggerSkill || item.confirmTrigger || item.disabled) {
      if (item.guaranteedTrigger && selected.get(item.id) === false) selected.set(item.id, false);
      continue;
    }
    if (item.explicit && !damage.effectApplications?.some(entry => entry.instanceId === item.id && entry.active != null) && !selected.has(item.id)) {
      selected.set(item.id, false);
    }
    const provenance = changes.has(item.id) ? 'explicit' : 'preset';
    if (item.toggleFact && absent(item.toggleFact, item.toggleSubject)) {
      setCalculatorFact(damage, { key: item.toggleFact, subject: item.toggleSubject, value: { kind: 'boolean', value: false } }, item.ownerId, provenance);
    }
    if (item.stacks && !item.stacks.allowZero && absent(item.stacks.key, item.stacks.subject)) {
      setCalculatorFact(damage, { key: item.stacks.key, subject: item.stacks.subject, value: { kind: 'quantity', unit: 'count', value: 0 } }, item.ownerId, provenance);
    }
    if (!item.explicit) {
      for (const field of 'fields' in item ? (item as Pick<CalculatorBuffEvaluationEntry, 'fields'>).fields : []) {
        if (field.fromTrigger || field.inherited || field.key === 'hpRatio' || field.subject?.kind === 'event') continue;
        if (field.subject?.kind === 'team' && derivedTeamFactKeys.has(field.key)) continue;
        if (!absent(field.key, field.subject)) continue;
        setCalculatorFact(damage, { key: field.key, subject: field.subject, value: inactiveBuffControl(field.key, field.type) ?? calculatorFactPreset(field, actorId) }, item.ownerId, provenance);
      }
      const latest = withCurrentConditions(damage, intervals, actorId);
      const toggleHandlesDisable = Boolean(item.toggleFact && buffFactValue(item, latest, item.toggleFact, item.toggleSubject) === false);
      const fields = 'fields' in item ? (item as Pick<CalculatorBuffEvaluationEntry, 'fields'>).fields : [];
      const allFactsDefined = fields.every(field => field.fromTrigger
        || (field.subject?.kind === 'team' && derivedTeamFactKeys.has(field.key))
        || buffFactValue(item, latest, field.key, field.subject) !== undefined);
      const conditionHandlesDisable = toggleHandlesDisable || (allFactsDefined && !buffConditionsMet(item, latest));
      if (!conditionHandlesDisable) selected.set(item.id, false);
    }
  }
  return selected;
}

/** Apply the selected effects to the calculator copy with their source records and event order. */
export function applyCalculatorBuffs(
  input: Project,
  damage: DamageRequest,
  choices: readonly CalculatorBuffEvaluationEntry[],
  changes: ReadonlyMap<string, boolean>,
  time: number,
  recordId?: string,
  durations: ReadonlyMap<string, readonly number[]> = new Map(),
) {
  const singleHitProject = withoutAutoExpand(input);
  if (!changes.size) return { project: singleHitProject, applications: damage.effectApplications };
  const project = projectSchema.parse(singleHitProject);
  const projectBuffs: TimelineBuff[] = (project.buffs ??= []);
  let applications = [...damage.effectApplications ?? []];
  const allocateBuffId = (): string => {
    const used = new Set<string>([
      ...project.timeline.map(record => record.id),
      ...projectBuffs.map(buff => buff.id),
    ]);
    let index = projectBuffs.length + 1;
    while (used.has(`buff-${index}`)) index++;
    return `buff-${index}`;
  };
  const upsertProjectBuff = (
    ownerId: string,
    buffRef: CalculatorBuffEvaluationEntry['effect'],
    durationMs: number,
    existingBuffId?: string,
  ): string => {
    const startMs = Math.max(0, Math.min(3599999, Math.round(time)));
    const endMs = Math.max(startMs + 1, Math.min(3600000, startMs + Math.max(1, Math.round(durationMs))));
    if (existingBuffId) {
      const existing = projectBuffs.find(entry => entry.id === existingBuffId);
      if (!existing) throw new Error('已确认的增益记录已失效。');
      existing.endMs = endMs;
      delete existing.disabled;
      return existing.id;
    }
    const buffId = allocateBuffId();
    const entry: TimelineBuff = {
      id: buffId,
      actorId: ownerId,
      buff: { ...buffRef },
      startMs,
      endMs,
    };
    projectBuffs.push(entry);
    return buffId;
  };
  for (const option of choices) {
    const enabled = changes.get(option.id);
    if (enabled === undefined) continue;
    let id = option.id;
    const layers = enabled ? durations.get(id) : undefined;
    const existingBuff = projectBuffs.find(entry =>
      calculationEffectInstanceId(entry.actorId, entry.buff, entry.id) === option.id,
    );
    if (layers?.length) {
      const timing = option.timing;
      if (!timing || layers.length > timing.maxLayers || layers.some(ms => !Number.isSafeInteger(ms) || ms <= 0 || ms > timing.durationMs)) {
        throw new Error('请按增益的时长和层数范围填写剩余时间。');
      }
      layers.forEach((ms, index) => {
        const buffId = upsertProjectBuff(option.ownerId, option.effect, ms, index === 0 ? timing.source : undefined);
        id = calculationEffectInstanceId(option.ownerId, option.effect, buffId);
        if (option.explicit) applications = [...applications.filter(entry => entry.instanceId !== id), { instanceId: id, active: true }];
      });
    } else if ((option.triggerSkill || option.confirmTrigger) && enabled) {
      const durationMs = option.timing?.durationMs ?? 12000;
      const buffId = upsertProjectBuff(option.ownerId, option.effect, durationMs);
      id = calculationEffectInstanceId(option.ownerId, option.effect, buffId);
    } else if (option.guaranteedTrigger && !enabled && !existingBuff) {
      const durationMs = option.timing?.durationMs ?? 12000;
      const buffId = upsertProjectBuff(option.ownerId, option.effect, durationMs);
      const created = projectBuffs.find(entry => entry.id === buffId);
      if (created) created.disabled = true;
      continue;
    } else if (existingBuff && !enabled) {
      if (existingBuff.parentId) {
        existingBuff.disabled = true;
      } else {
        const idx = projectBuffs.indexOf(existingBuff);
        if (idx >= 0) projectBuffs.splice(idx, 1);
        applications = applications.filter(entry => entry.instanceId !== option.id);
        if (project.effectRevisions?.length) {
          const kept = project.effectRevisions.filter(entry => entry.instanceId !== option.id);
          project.effectRevisions = kept.length ? kept : undefined;
        }
      }
      continue;
    } else if (existingBuff && enabled && existingBuff.disabled) {
      delete existingBuff.disabled;
    }
    if (option.explicit) applications = [...applications.filter(entry => entry.instanceId !== id), { instanceId: id, active: enabled }];
    const toggleFalse = option.toggleFact && calculatorFactValue(damage, option.toggleFact, option.ownerId, option.toggleSubject) === false;
    const untriggered = (option.triggerSkill || option.confirmTrigger) && !enabled && !option.guaranteedTrigger;
    if (enabled || !option.explicit && !toggleFalse && !untriggered) {
      const revisions = project.effectRevisions ?? [];
      const revision = revisions.find(entry => entry.instanceId === id);
      if (revision) {
        revision.disabled = !enabled;
        if (enabled && !revision.value) project.effectRevisions = revisions.filter(entry => entry !== revision);
      } else if (!enabled) {
        project.effectRevisions = [...revisions, { instanceId: id, disabled: true }];
      }
    }
  }
  return { project, applications: applications.length ? applications : undefined };
}

/** Determine whether a buff runtime instance is present and observable in the current context. */
export function effectInstanceInRuntime(instance: RuntimeEffectInstance, context: RuntimeBuffContext): boolean {
  if (instance.definition.trigger.kind !== 'permanent' && !instance.source && !instance.buffInterval) return false;
  const window = instance.definition.windowFact;
  if (!instance.source && window) {
    const subject = { kind: 'actor' as const, id: instance.owner.id };
    const observed = instance.owner.facts[window] || context.events.some(event =>
      subjectFacts(event.subjectFacts, subject)?.[window] || event.derivedStates?.before[subject.id]?.[window] || event.derivedStates?.after[subject.id]?.[window])
      || [...context.factIntervals, ...(context.stateFrames ?? [])].some(entry =>
        entry.subject.kind === 'actor' && entry.subject.id === subject.id && entry.facts[window]);
    if (!observed) return false;
  }
  return true;
}

/**
 * Reconcile actor condition defaults and conditional/stacked/explicit effects matching non-primary teammates
 * on the evaluation clone so teammate attribute reads never trigger missing-fact or stale-switch errors.
 */
export function reconcileTeammateCalculatorEffects(
  project: Project,
  damage: DamageRequest,
  primaryRecipientId: string,
  enabledPrimaryIds: ReadonlySet<string>,
  timeMs: number,
  recordId?: string,
): void {
  const context = projectBuffContext(project, true);
  if (!context) return;
  const members = project.candidate.actors;
  const order = project.timeline.find(record => record.id === recordId)?.order ?? Infinity;
  const position = { id: recordId ?? '', timeMs, order };
  const publicBuffs = grantedResonances(members);
  const polarField = grantedPolarFieldEffects(members);
  const gleamGrants = grantedGleamEffects(members);

  for (const member of members) {
    if (member.id === primaryRecipientId) continue;
    const teammateIntervals = calculatorIntervals(project, member.id, timeMs, recordId);
    const subject = { kind: 'actor' as const, id: member.id };
    const existing = subjectFacts(damage.facts, subject);
    if (teammateIntervals.onField === undefined && existing?.onField?.value == null) {
      putHitFact(damage.facts ??= [], subject, 'onField', { kind: 'boolean', value: false }, 'preset');
    }
  }

  interface TeammateEffectEntry {
    ownerId: string;
    controls: ReturnType<typeof calculatorEffectControls>;
    sceneId?: string;
    hasConditionOrInput: boolean;
    isUnconditionalPermanent: boolean;
  }
  const grouped = new Map<string, TeammateEffectEntry[]>();

  for (const { id: ownerId, build } of members) {
    if (!build) continue;
    for (const { entity, effect, scene } of [
      ...grantedBuildEffects(build),
      ...(publicBuffs?.ownerId === ownerId ? publicBuffs.grants : []),
      ...(polarField?.ownerId === ownerId ? polarField.grants : []),
      ...(gleamGrants.get(ownerId) ?? []),
      ...(context.sceneGrants.get(ownerId) ?? []),
    ]) {
      const interval = scene && project.sceneEffects?.find(s => s.definition.id === scene.id && s.startMs <= timeMs && timeMs < s.endMs);
      if (scene && !interval) continue;
      const instances = (context.instances.get(calculationEffectInstanceId(ownerId, effect.identity, null)) ?? [])
        .filter(instance => effectInstanceInRuntime(instance, context)
          && instanceActive(instance, position, 'before') !== false);
      if (!instances.length) continue;

      for (const member of members) {
        if (member.id === primaryRecipientId) continue;
        if (effectRecipientMatches(effect.recipient, ownerId, member.id, buildRecipientIdentity(member.build)) === false) continue;
        const controls = calculatorEffectControls(effect, entity.calculation.bundle, ownerId, member.id, primaryRecipientId);
        const nonDerivedPredicateFields = bindingFactFields(effect.predicate, ownerId, member.id, primaryRecipientId)
          .filter(field => !field.fromTrigger && field.key !== scene?.id && !(field.subject?.kind === 'team' && derivedTeamFactKeys.has(field.key)));
        const valueFields = bindingFactFields(effect.value, ownerId, member.id, primaryRecipientId)
          .filter(field => !field.fromTrigger && field.key !== 'hpRatio' && field.key !== scene?.id && field.subject?.kind !== 'event'
            && !(field.subject?.kind === 'team' && derivedTeamFactKeys.has(field.key)));
        for (const instance of instances) {
          const hasConditionOrInput = effect.application === 'explicit'
            || Boolean(effect.windowFact)
            || nonDerivedPredicateFields.length > 0
            || Boolean(controls.hp)
            || Boolean(controls.stacks)
            || valueFields.length > 0
            || effect.recipient.role === 'fact-actor';
          const isUnconditionalPermanent = effect.trigger.kind === 'permanent' && !hasConditionOrInput;
          const list = grouped.get(instance.id) ?? [];
          list.push({ ownerId, controls, sceneId: scene?.id, hasConditionOrInput, isUnconditionalPermanent });
          grouped.set(instance.id, list);
        }
      }
    }
  }

  for (const [instanceId, entries] of grouped) {
    if (!entries.some(entry => entry.hasConditionOrInput)) continue;
    if (!enabledPrimaryIds.has(instanceId) && !entries.some(entry => entry.isUnconditionalPermanent)) {
      const revisions = project.effectRevisions ?? [];
      const existing = revisions.find(entry => entry.instanceId === instanceId);
      if (existing) existing.disabled = true;
      else project.effectRevisions = [...revisions, { instanceId, disabled: true }];
      continue;
    }
    for (const { ownerId, controls, sceneId } of entries) {
      if (controls.toggleFact && controls.toggleFact !== sceneId) {
        const targetSubject = controls.toggleSubject ?? { kind: 'actor' as const, id: ownerId };
        if (subjectFacts(damage.facts, targetSubject)?.[controls.toggleFact]?.value == null) {
          putHitFact(damage.facts ??= [], targetSubject, controls.toggleFact, { kind: 'boolean', value: false }, 'preset');
        }
      }
      if (controls.stacks) {
        const stackSubject = controls.stacks.subject ?? { kind: 'actor' as const, id: ownerId };
        if (subjectFacts(damage.facts, stackSubject)?.[controls.stacks.key]?.value == null) {
          putHitFact(damage.facts ??= [], stackSubject, controls.stacks.key, { kind: 'quantity', unit: 'count', value: 0 }, 'preset');
        }
      }
      for (const field of controls.fields) {
        if (field.fromTrigger || !field.subject || field.key === 'hpRatio' || field.key === sceneId || field.subject.kind === 'event') continue;
        if (field.subject.kind === 'team' && derivedTeamFactKeys.has(field.key)) continue;
        if (subjectFacts(damage.facts, field.subject)?.[field.key]?.value == null) {
          putHitFact(damage.facts ??= [], field.subject, field.key, calculatorFactPreset(field, primaryRecipientId), 'preset');
        }
      }
    }
  }
}
