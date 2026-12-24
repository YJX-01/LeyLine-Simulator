import {
  putHitFact,
  subjectFacts,
  type CombatConditions,
  type DamageRequest,
  type Project,
  type TimelineBuff,
} from '@leyline/schema';
import {
  bindingFactFields,
  calculatorFactPreset,
  derivedTeamFactKeys,
  inactiveBuffControl,
  type CalculatorFactSetting,
} from '../project/condition-presets';
import { projectBuffContext } from '../project/project';
import {
  calculationEffectInstanceId,
  effectRecipientMatches,
  instanceActive,
} from '../runtime/effects';
import {
  buildRecipientIdentity,
  grantedBuildEffects,
  grantedGleamEffects,
  grantedPolarFieldEffects,
  grantedResonances,
} from '../runtime/grants';
import {
  CalculatorBuffApplyError,
  buffConditionsMet,
  buffFactValue,
  calculatorBuffChecked,
  calculatorEffectControls,
  type BuffControlSpec,
  type BuffSelection,
  type CalculatorBuffEvaluationEntry,
  type RuntimeBuffContext,
  type RuntimeEffectInstance,
} from './buff-controls';
import {
  calculatorFactValue,
  calculatorIntervals,
  setCalculatorFact,
  withCurrentConditions,
  withoutAutoExpand,
} from './conditions';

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
    const { controls, trigger } = item;
    const absent = (key: string, subject?: CalculatorFactSetting['subject']) =>
      buffFactValue(item, current, key, subject) === undefined;
    const isChecked = selected.has(item.id)
      ? Boolean(selected.get(item.id) && buffConditionsMet(item, current))
      : calculatorBuffChecked(item, current);
    if (isChecked) continue;
    if (trigger?.skill || trigger?.confirm || item.disabled) {
      if (trigger?.guaranteed && selected.get(item.id) === false) selected.set(item.id, false);
      continue;
    }
    const hasExplicitApplication = damage.effectApplications?.some(
      entry => entry.instanceId === item.id && entry.active != null,
    );
    if (item.explicit && !hasExplicitApplication && !selected.has(item.id)) {
      selected.set(item.id, false);
    }
    const provenance = changes.has(item.id) ? 'explicit' : 'preset';
    if (controls.toggleFact && absent(controls.toggleFact, controls.toggleSubject)) {
      setCalculatorFact(
        damage,
        {
          key: controls.toggleFact,
          subject: controls.toggleSubject,
          value: { kind: 'boolean', value: false },
        },
        item.ownerId,
        provenance,
      );
    }
    if (controls.stacks && !controls.stacks.allowZero && absent(controls.stacks.key, controls.stacks.subject)) {
      setCalculatorFact(
        damage,
        {
          key: controls.stacks.key,
          subject: controls.stacks.subject,
          value: { kind: 'quantity', unit: 'count', value: 0 },
        },
        item.ownerId,
        provenance,
      );
    }
    if (!item.explicit) {
      for (const field of controls.fields) {
        if (field.fromTrigger || field.inherited || field.key === 'hpRatio' || field.subject?.kind === 'event') {
          continue;
        }
        if (field.subject?.kind === 'team' && derivedTeamFactKeys.has(field.key)) continue;
        if (!absent(field.key, field.subject)) continue;
        setCalculatorFact(
          damage,
          {
            key: field.key,
            subject: field.subject,
            value: inactiveBuffControl(field.key, field.type) ?? calculatorFactPreset(field, actorId),
          },
          item.ownerId,
          provenance,
        );
      }
      const latest = withCurrentConditions(damage, intervals, actorId);
      const toggleHandlesDisable = Boolean(
        controls.toggleFact && buffFactValue(item, latest, controls.toggleFact, controls.toggleSubject) === false,
      );
      const allFactsDefined = controls.fields.every(
        field => field.fromTrigger
          || (field.subject?.kind === 'team' && derivedTeamFactKeys.has(field.key))
          || buffFactValue(item, latest, field.key, field.subject) !== undefined,
      );
      if (!(toggleHandlesDisable || (allFactsDefined && !buffConditionsMet(item, latest)))) {
        selected.set(item.id, false);
      }
    }
  }
  return selected;
}

/** Apply selected buff changes onto a lightweight shallow copy of the project without full Zod re-parsing. */
export function applyCalculatorBuffs(
  input: Project,
  damage: DamageRequest,
  choices: readonly CalculatorBuffEvaluationEntry[],
  changes: ReadonlyMap<string, boolean>,
  time: number,
  _recordId?: string,
  durations: ReadonlyMap<string, readonly number[]> = new Map(),
) {
  const singleHitProject = withoutAutoExpand(input);
  if (!changes.size) return { project: singleHitProject, applications: damage.effectApplications };
  const projectBuffs: TimelineBuff[] = (singleHitProject.buffs ?? []).map(entry => ({ ...entry }));
  const project: Project = {
    ...singleHitProject,
    buffs: projectBuffs,
    ...(singleHitProject.effectRevisions
      ? { effectRevisions: singleHitProject.effectRevisions.map(entry => ({ ...entry })) }
      : {}),
  };
  let applications = [...(damage.effectApplications ?? [])];
  const allocateBuffId = (): string => {
    const used = new Set<string>([...project.timeline.map(r => r.id), ...projectBuffs.map(b => b.id)]);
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
      if (!existing) throw new CalculatorBuffApplyError('STALE_CONFIRMED_BUFF', 'Confirmed buff record is stale.');
      existing.endMs = endMs;
      delete existing.disabled;
      return existing.id;
    }
    const buffId = allocateBuffId();
    projectBuffs.push({ id: buffId, actorId: ownerId, buff: { ...buffRef }, startMs, endMs });
    return buffId;
  };

  for (const option of choices) {
    const enabled = changes.get(option.id);
    if (enabled === undefined) continue;
    let id = option.id;
    const layers = enabled ? durations.get(id) : undefined;
    const existingBuff = projectBuffs.find(
      entry => calculationEffectInstanceId(entry.actorId, entry.buff, entry.id) === option.id,
    );
    const { trigger, controls } = option;
    if (layers?.length) {
      const timing = trigger?.timing;
      const invalidLayers = !timing
        || layers.length > timing.maxLayers
        || layers.some(ms => !Number.isSafeInteger(ms) || ms <= 0 || ms > timing.durationMs);
      if (invalidLayers) {
        throw new CalculatorBuffApplyError('INVALID_BUFF_LAYERS', 'Buff layer count or remaining duration is out of range.');
      }
      layers.forEach((ms, index) => {
        const buffId = upsertProjectBuff(option.ownerId, option.effect, ms, index === 0 ? timing.source : undefined);
        id = calculationEffectInstanceId(option.ownerId, option.effect, buffId);
        if (option.explicit) {
          applications = [...applications.filter(entry => entry.instanceId !== id), { instanceId: id, active: true }];
        }
      });
    } else if ((trigger?.skill || trigger?.confirm) && enabled) {
      const buffId = upsertProjectBuff(option.ownerId, option.effect, trigger.timing?.durationMs ?? 12000);
      id = calculationEffectInstanceId(option.ownerId, option.effect, buffId);
    } else if (trigger?.guaranteed && !enabled && !existingBuff) {
      const buffId = upsertProjectBuff(option.ownerId, option.effect, trigger.timing?.durationMs ?? 12000);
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
    if (option.explicit) {
      applications = [...applications.filter(entry => entry.instanceId !== id), { instanceId: id, active: enabled }];
    }
    const toggleFalse = controls.toggleFact
      && calculatorFactValue(damage, controls.toggleFact, option.ownerId, controls.toggleSubject) === false;
    const untriggered = (trigger?.skill || trigger?.confirm) && !enabled && !trigger?.guaranteed;
    if (enabled || (!option.explicit && !toggleFalse && !untriggered)) {
      const revisions = project.effectRevisions ?? [];
      const revision = revisions.find(entry => entry.instanceId === id);
      if (revision) {
        revision.disabled = !enabled;
        if (enabled && !revision.value) {
          project.effectRevisions = revisions.filter(entry => entry !== revision);
        }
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
    const observedInEvents = context.events.some(
      event => subjectFacts(event.subjectFacts, subject)?.[window]
        || event.derivedStates?.before[subject.id]?.[window]
        || event.derivedStates?.after[subject.id]?.[window],
    );
    const observedInIntervals = [...context.factIntervals, ...(context.stateFrames ?? [])].some(
      entry => entry.subject.kind === 'actor' && entry.subject.id === subject.id && entry.facts[window],
    );
    const observed = instance.owner.facts[window] || observedInEvents || observedInIntervals;
    if (!observed) return false;
  }
  return true;
}

/** Reconcile non-primary teammate defaults and conditional effects on the evaluation clone. */
export function reconcileTeammateCalculatorEffects(
  project: Project,
  damage: DamageRequest,
  primaryRecipientId: string,
  enabledPrimaryIds: ReadonlySet<string>,
  timeMs: number,
  recordId?: string,
  precomputedContext?: RuntimeBuffContext,
): void {
  const context = precomputedContext ?? projectBuffContext(project, true);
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
    if (teammateIntervals.onField === undefined && subjectFacts(damage.facts, subject)?.onField?.value == null) {
      putHitFact(damage.facts ??= [], subject, 'onField', { kind: 'boolean', value: false }, 'preset');
    }
  }

  type Entry = {
    ownerId: string;
    controls: BuffControlSpec;
    sceneId?: string;
    hasConditionOrInput: boolean;
    isUnconditionalPermanent: boolean;
  };
  const grouped = new Map<string, Entry[]>();

  for (const { id: ownerId, build } of members) {
    if (!build) continue;
    const ownerGrants = [
      ...grantedBuildEffects(build),
      ...(publicBuffs?.ownerId === ownerId ? publicBuffs.grants : []),
      ...(polarField?.ownerId === ownerId ? polarField.grants : []),
      ...(gleamGrants.get(ownerId) ?? []),
      ...(context.sceneGrants.get(ownerId) ?? []),
    ];
    for (const { entity, effect, scene } of ownerGrants) {
      const sceneInactive = scene
        && !project.sceneEffects?.some(s => s.definition.id === scene.id && s.startMs <= timeMs && timeMs < s.endMs);
      if (sceneInactive) continue;
      const instances = (context.instances.get(calculationEffectInstanceId(ownerId, effect.identity, null)) ?? [])
        .filter(
          instance => effectInstanceInRuntime(instance, context) && instanceActive(instance, position, 'before') !== false,
        );
      if (!instances.length) continue;

      for (const member of members) {
        if (member.id === primaryRecipientId) continue;
        if (effectRecipientMatches(effect.recipient, ownerId, member.id, buildRecipientIdentity(member.build)) === false) {
          continue;
        }
        const controls = calculatorEffectControls(
          effect,
          entity.calculation.bundle,
          ownerId,
          member.id,
          primaryRecipientId,
        );
        const nonDerivedPredicate = bindingFactFields(effect.predicate, ownerId, member.id, primaryRecipientId).some(
          field => !field.fromTrigger
            && field.key !== scene?.id
            && !(field.subject?.kind === 'team' && derivedTeamFactKeys.has(field.key)),
        );
        const hasValue = bindingFactFields(effect.value, ownerId, member.id, primaryRecipientId).some(
          field => !field.fromTrigger
            && field.key !== 'hpRatio'
            && field.key !== scene?.id
            && field.subject?.kind !== 'event'
            && !(field.subject?.kind === 'team' && derivedTeamFactKeys.has(field.key)),
        );
        const hasConditionOrInput = effect.application === 'explicit'
          || Boolean(effect.windowFact)
          || nonDerivedPredicate
          || Boolean(controls.hp)
          || Boolean(controls.stacks)
          || hasValue
          || effect.recipient.role === 'fact-actor';
        const isUnconditionalPermanent = effect.trigger.kind === 'permanent' && !hasConditionOrInput;
        for (const instance of instances) {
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
      if (existing) {
        existing.disabled = true;
      } else {
        project.effectRevisions = [...revisions, { instanceId, disabled: true }];
      }
      continue;
    }
    for (const { ownerId, controls, sceneId } of entries) {
      if (controls.toggleFact && controls.toggleFact !== sceneId) {
        const subj = controls.toggleSubject ?? { kind: 'actor' as const, id: ownerId };
        if (subjectFacts(damage.facts, subj)?.[controls.toggleFact]?.value == null) {
          putHitFact(damage.facts ??= [], subj, controls.toggleFact, { kind: 'boolean', value: false }, 'preset');
        }
      }
      if (controls.stacks) {
        const subj = controls.stacks.subject ?? { kind: 'actor' as const, id: ownerId };
        if (subjectFacts(damage.facts, subj)?.[controls.stacks.key]?.value == null) {
          putHitFact(
            damage.facts ??= [],
            subj,
            controls.stacks.key,
            { kind: 'quantity', unit: 'count', value: 0 },
            'preset',
          );
        }
      }
      for (const field of controls.fields) {
        if (
          field.fromTrigger
          || !field.subject
          || field.key === 'hpRatio'
          || field.key === sceneId
          || field.subject.kind === 'event'
        ) {
          continue;
        }
        if (field.subject.kind === 'team' && derivedTeamFactKeys.has(field.key)) continue;
        if (subjectFacts(damage.facts, field.subject)?.[field.key]?.value == null) {
          putHitFact(
            damage.facts ??= [],
            field.subject,
            field.key,
            calculatorFactPreset(field, primaryRecipientId),
            'preset',
          );
        }
      }
    }
  }
}
