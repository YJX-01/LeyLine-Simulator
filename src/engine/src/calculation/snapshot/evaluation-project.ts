import { findBuildHit, putHitFact, subjectFacts, type DamageRequest, type Project } from '@leyline/schema';
import { hitSupportsOrdinaryReaction } from '@leyline/schema/hit-bindings';
import {
  calculatorFactPreset,
  calculatorHitFactFields,
  calculatorHitRadiance,
  calculatorPersonalInfusion,
  derivedTeamFactKeys,
  eligibleAbsorbedElements,
  hitBaseRequiredCountFacts,
  hitPremiseFacts,
  presetCalculatorHitInputs,
  selectedHitBranchPredicate,
  type CalculatorFactSetting,
} from '../project/condition-presets';
import { evaluateSingleHit, projectBuffContext, type SingleHitEvalResult } from '../project/project';
import { clonePlain } from '../project/project-primitives';
import {
  applyCalculatorBuffs,
  effectInstanceInRuntime,
  reconcileTeammateCalculatorEffects,
  resolveBuffSelection,
} from './buff-apply';
import {
  calculatorBuffChecked,
  type CalculatorBuffEvaluationEntry,
  type RuntimeBuffContext,
} from './buff-controls';
import { resolveEvaluatedGrantChoices } from './buff-evaluate';
import {
  calculatorIntervals,
  calculatorOnFieldActor,
  readCalculatorPersonalInfusion,
  readCalculatorRadiance,
  selectionEnumFallback,
  withoutAutoExpand,
  writeCalculatorPersonalInfusion,
  writeCalculatorRadiance,
} from './conditions';

const subjectKeySig = (item: { key: string; subject?: object }) => JSON.stringify([item.subject ?? null, item.key]);
const reqSig = (req: CalculatorFactSetting) => JSON.stringify([req.subject ?? null, req.key, req.value]);

function appendUnique<T>(target: T[], additions: readonly T[], sig: (item: T) => string) {
  const seen = new Set(target.map(sig));
  for (const item of additions) {
    const s = sig(item);
    if (!seen.has(s)) {
      seen.add(s);
      target.push(item);
    }
  }
}

function mergeEntryCore(previous: CalculatorBuffEvaluationEntry, choice: CalculatorBuffEvaluationEntry) {
  previous.relevant ||= choice.relevant;
  if (choice.controls.fieldMaxes) {
    previous.controls.fieldMaxes = { ...(previous.controls.fieldMaxes ?? {}) };
    for (const [k, max] of Object.entries(choice.controls.fieldMaxes)) {
      previous.controls.fieldMaxes[k] = previous.controls.fieldMaxes[k] === undefined ? max : Math.max(previous.controls.fieldMaxes[k], max);
    }
  }
  appendUnique(previous.controls.fields, choice.controls.fields, subjectKeySig);
  previous.modifiers.push(...choice.modifiers);
  appendUnique(previous.controls.requirements, choice.controls.requirements, subjectKeySig);
  if (choice.controls.anyRequirements?.length) {
    const mergedAny = previous.controls.anyRequirements ?? [];
    appendUnique(mergedAny, choice.controls.anyRequirements, g => JSON.stringify(g));
    previous.controls.anyRequirements = mergedAny;
  }
  previous.explicit ||= choice.explicit;
  previous.disabled ||= choice.disabled;
  if (choice.exclusive && (!previous.exclusive || choice.exclusive.priority > previous.exclusive.priority)) previous.exclusive = choice.exclusive;
  if (previous.trigger || choice.trigger) {
    const prevG = Boolean(previous.trigger?.guaranteed);
    const nextG = Boolean(choice.trigger?.guaranteed);
    previous.trigger = {
      ...(previous.trigger ?? choice.trigger),
      guaranteed: (prevG || nextG) && (!previous.trigger?.skill || prevG) && (!choice.trigger?.skill || nextG),
    };
  }
  previous.controls.toggleFact ??= choice.controls.toggleFact;
  previous.controls.toggleSubject ??= choice.controls.toggleSubject;
  previous.controls.hp ??= choice.controls.hp;
  previous.controls.stacks ??= choice.controls.stacks;
  previous.checked &&= choice.checked;
  if (choice.facts?.interval) {
    previous.facts = { ...(previous.facts ?? {}), interval: { ...(previous.facts?.interval ?? {}), ...choice.facts.interval } };
  }
  previous.inherent = Boolean(previous.inherent && choice.inherent);
}

function reconcileMultiSpecRequirements(
  item: CalculatorBuffEvaluationEntry,
  specRequirements: readonly (readonly CalculatorFactSetting[])[],
  specChecked: readonly boolean[],
) {
  if (specRequirements.length < 2 || specChecked.length !== specRequirements.length) return;
  const specMaps = specRequirements.map(reqs => new Map(reqs.map(r => [reqSig(r), r])));
  const commonReqs = specRequirements[0].filter(r => specMaps.every(m => m.has(reqSig(r))));
  const commonSigs = new Set(commonReqs.map(reqSig));
  const triggerReady = !item.trigger?.confirm && (!item.trigger?.skill || Boolean(item.trigger?.guaranteed));
  if (specRequirements.some(r => r.length === commonReqs.length) && specRequirements.some(r => r.length > commonReqs.length)) {
    const optionalMap = new Map<string, CalculatorFactSetting>();
    for (const reqs of specRequirements) {
      for (const req of reqs) {
        const s = reqSig(req);
        if (!commonSigs.has(s) && !optionalMap.has(s)) optionalMap.set(s, req);
      }
    }
    item.controls.requirements = commonReqs;
    if (optionalMap.size) item.controls.optionalRequirements = [...optionalMap.values()];
    item.checked = triggerReady && specRequirements.some((r, i) => r.length === commonReqs.length && specChecked[i]);
    return;
  }
  const extras = specRequirements.map(reqs => reqs.filter(r => !commonSigs.has(reqSig(r))));
  const allSinglePositiveCount = extras.every(
    l => l.length === 1 && l[0].value.kind === 'quantity' && l[0].value.unit === 'count' && Number(l[0].value.value) >= 1,
  );
  if (!allSinglePositiveCount) return;
  const firstFieldSig = subjectKeySig(extras[0][0]);
  if (!extras.every(l => subjectKeySig(l[0]) === firstFieldSig)) return;
  const byCount = new Map<number, CalculatorFactSetting>();
  for (const [req] of extras) {
    const c = Number(req.value.value);
    if (!byCount.has(c)) byCount.set(c, req);
  }
  if (byCount.size < 2) return;
  item.controls.requirements = commonReqs;
  item.controls.anyRequirements = [...(item.controls.anyRequirements ?? []), [...byCount.entries()].sort((a, b) => b[0] - a[0]).map(([, req]) => [req])];
  item.checked = triggerReady && specChecked.some(Boolean);
}

/** Merge duplicate evaluation or display buff entries by instance ID, reconciling multi-spec requirements. */
export function mergeEvaluationChoices<T extends CalculatorBuffEvaluationEntry>(
  choices: readonly T[],
  mergeExtra?: (previous: T, incoming: T) => void,
): T[] {
  const grouped = new Map<string, T>();
  const checkedById = new Map<string, boolean[]>();
  const specsById = new Map<string, CalculatorFactSetting[][]>();
  for (const choice of choices) {
    const previous = grouped.get(choice.id);
    if (!previous) {
      grouped.set(choice.id, {
        ...choice,
        modifiers: [...choice.modifiers],
        controls: {
          ...choice.controls,
          fields: [...choice.controls.fields],
          requirements: [...choice.controls.requirements],
          ...(choice.controls.anyRequirements ? { anyRequirements: [...choice.controls.anyRequirements] } : {}),
        },
      });
      checkedById.set(choice.id, [choice.checked]);
      specsById.set(choice.id, [[...choice.controls.requirements]]);
      continue;
    }
    checkedById.get(choice.id)!.push(choice.checked);
    specsById.get(choice.id)!.push([...choice.controls.requirements]);
    mergeEntryCore(previous, choice);
    mergeExtra?.(previous, choice);
  }
  const merged = [...grouped.values()];
  for (const item of merged) {
    const specChecked = checkedById.get(item.id);
    const specRequirements = specsById.get(item.id);
    if (specChecked && specRequirements) reconcileMultiSpecRequirements(item, specRequirements, specChecked);
  }
  return merged;
}

/** Collect and merge pure evaluation buff entries for a hit or reaction query without UI presentation decoration. */
export function evaluateCalculatorBuffChoices(
  project: Project,
  sourceId: string,
  damage: DamageRequest,
  timeMs: number,
  recordId?: string,
  intervals = calculatorIntervals(project, sourceId, timeMs, recordId),
  precomputedContext?: RuntimeBuffContext,
): CalculatorBuffEvaluationEntry[] {
  const batch = resolveEvaluatedGrantChoices(project, sourceId, damage, timeMs, recordId, intervals, precomputedContext);
  return batch ? mergeEvaluationChoices(batch.grants.flatMap(item => item.items.map(entry => entry.entry))) : [];
}

function cloneMutableProject(input: Project): Project {
  const base = withoutAutoExpand(input);
  return {
    ...base,
    timeline: base.timeline.map(record => ({
      ...record,
      ...(record.damage ? { damage: clonePlain(record.damage) } : {}),
      ...(record.reactionEvent ? { reactionEvent: clonePlain(record.reactionEvent) } : {}),
    })),
    ...(base.buffs ? { buffs: base.buffs.map(buff => ({ ...buff })) } : {}),
    ...(base.effectRevisions ? { effectRevisions: base.effectRevisions.map(rev => ({ ...rev })) } : {}),
  };
}

/** Evaluate one headline using the candidate loadout and the same encounter and hit. */
export function calculatorCritProject(project: Project, recordId: string, mode: 'critical' | 'expected'): Project {
  const hit = project.timeline.find(record => record.id === recordId);
  if (!hit) return project;
  let variant = hit;
  if (hit.damage && hit.damage.crit !== mode) {
    const build = project.candidate.actors.find(actor => actor.id === hit.actor)?.build;
    if (findBuildHit(build, hit.damage.hit)?.hit.critical === 'always') return project;
    variant = { ...hit, damage: { ...hit.damage, crit: mode } };
  } else if (hit.reactionEvent) {
    const reaction = hit.reactionEvent;
    if (mode === 'expected' && reaction.jointCrit || reaction.contributors.every(owner => owner.crit === mode)) return project;
    variant = { ...hit, reactionEvent: { ...reaction, jointCrit: undefined, contributors: reaction.contributors.map(owner => ({ ...owner, crit: mode })) } };
  }
  if (variant === hit) return project;
  return { ...project, timeline: project.timeline.map(record => record === hit ? variant : record) };
}

function pruneStaleEffectRevisions(project: Project, context?: RuntimeBuffContext) {
  if (!project.effectRevisions?.length) return;
  const ctx = context ?? projectBuffContext(project, true);
  if (!ctx) return;
  const validIds = new Set<string>();
  for (const group of ctx.instances.values()) {
    for (const instance of group) if (effectInstanceInRuntime(instance, ctx)) validIds.add(instance.id);
  }
  const kept = project.effectRevisions.filter(entry => validIds.has(entry.instanceId));
  project.effectRevisions = kept.length ? kept : undefined;
}

function pruneStaleEffectApplications(damage: DamageRequest, choices: readonly CalculatorBuffEvaluationEntry[]) {
  if (!damage.effectApplications?.length) return;
  const applicable = new Set(choices.filter(option => option.explicit && !option.trigger?.skill && !option.trigger?.confirm).map(option => option.id));
  const kept = damage.effectApplications.filter(entry => applicable.has(entry.instanceId));
  damage.effectApplications = kept.length ? kept : undefined;
}

function presetEnabledBuffFields(choices: readonly CalculatorBuffEvaluationEntry[], damage: DamageRequest, actorId: string) {
  for (const choice of choices) {
    if (choice.disabled || !calculatorBuffChecked(choice, damage)) continue;
    for (const field of choice.controls.fields) {
      if (field.fromTrigger || field.inherited || !field.subject) continue;
      if (field.subject.kind === 'team' && derivedTeamFactKeys.has(field.key)) continue;
      if (field.subject.kind === 'event' && ['critMode', 'reactionMode'].includes(field.key)) continue;
      if (subjectFacts(damage.facts, field.subject)?.[field.key]?.value != null) continue;
      putHitFact(damage.facts ??= [], field.subject, field.key, calculatorFactPreset(field, actorId), 'preset');
    }
  }
}

function presetActorDefaults(damage: DamageRequest, targetActorId: string, intervals: ReturnType<typeof calculatorIntervals>, onFieldDefault: boolean) {
  const target = { kind: 'actor' as const, id: targetActorId };
  if (intervals.onField === undefined && subjectFacts(damage.facts, target)?.onField?.value == null) {
    putHitFact(damage.facts ??= [], target, 'onField', { kind: 'boolean', value: onFieldDefault }, 'preset');
  }
}

function applyHitPremiseDefaults(
  project: Project,
  damage: DamageRequest,
  selected: NonNullable<ReturnType<typeof findBuildHit>>,
  actorId: string,
  build: Project['candidate']['actors'][number]['build'],
  timeMs: number,
  recordId: string | undefined,
  intervals: ReturnType<typeof calculatorIntervals>,
  existingRecord: Project['timeline'][number] | undefined,
  inputDamage: DamageRequest,
) {
  presetCalculatorHitInputs(damage, selected.talent?.inputs ?? [], existingRecord?.facts);

  const radiance = calculatorHitRadiance(selected);
  if (radiance) {
    const existing = subjectFacts(damage.facts, { kind: 'actor', id: actorId })?.radiance;
    const current = readCalculatorRadiance(damage, actorId);
    if (!current || !radiance.validOptions.includes(current) || existing?.provenance === 'preset') {
      writeCalculatorRadiance(damage, actorId, radiance.defaultValue, 'preset');
    }
  }

  for (const setting of hitPremiseFacts(selectedHitBranchPredicate(selected), selected.entity.calculation.bundle, {
    constellation: build?.constellation ?? 0, ascension: build?.ascension ?? 6, hitInputs: selected.talent?.inputs, recipient: actorId,
  })) {
    if (radiance && setting.key === 'radiance') continue;
    const subject = setting.subject ?? { kind: 'actor' as const, id: actorId };
    const existing = subjectFacts(damage.facts, subject)?.[setting.key];
    if (existing?.value == null || existing.provenance === 'preset') putHitFact(damage.facts ??= [], subject, setting.key, setting.value, 'preset');
  }

  for (const setting of hitBaseRequiredCountFacts(selected, actorId, build?.constellation ?? 0)) {
    const subject = setting.subject ?? { kind: 'actor' as const, id: actorId };
    const existing = subjectFacts(damage.facts, subject)?.[setting.key];
    const currentValue = typeof existing?.value?.value === 'number' ? existing.value.value : undefined;
    if (existing?.value == null || (existing.provenance === 'preset' && (currentValue === undefined || currentValue < 1))) {
      putHitFact(damage.facts ??= [], subject, setting.key, setting.value, 'preset');
    }
  }

  const infusion = calculatorPersonalInfusion(selected, build?.constellation ?? 0, actorId);
  if (infusion) {
    const existing = subjectFacts(damage.facts, { kind: 'actor', id: actorId })?.[infusion.key];
    if (readCalculatorPersonalInfusion(damage, actorId, infusion.key) === undefined || existing?.provenance === 'preset') {
      writeCalculatorPersonalInfusion(damage, actorId, infusion.key, infusion.defaultValue, 'preset');
    }
  }

  const dealer = selected.hit.coordinated ? calculatorOnFieldActor(project, damage, timeMs, recordId) : undefined;
  const dealerId = dealer?.id ?? actorId;
  if (dealer && dealer.id !== actorId) {
    presetActorDefaults(damage, actorId, intervals, false);
    presetActorDefaults(damage, dealer.id, calculatorIntervals(project, dealer.id, timeMs, recordId), true);
  } else {
    presetActorDefaults(damage, actorId, intervals, true);
  }

  const hitFields = calculatorHitFactFields(selected, actorId, dealerId, build?.constellation ?? 0);
  if (selected.entity.id === 'chasca' && selected.hit.elementBy === 'absorbedElement') {
    const subject = { kind: 'event' } as const;
    const prior = subjectFacts(inputDamage.facts, subject)?.absorbedElement ?? existingRecord?.facts?.absorbedElement;
    const eligible = eligibleAbsorbedElements(project.candidate.actors, actorId);
    const chosen = prior?.value?.kind === 'enum' ? prior.value.value : undefined;
    const provenance = prior?.value?.kind === 'enum' ? prior.provenance : 'preset';
    putHitFact(damage.facts ??= [], subject, 'absorbedElement', { kind: 'enum', value: eligible.find(e => e === chosen) ?? (provenance === 'preset' ? eligible[0] ?? 'none' : 'none') }, provenance);
  }
  for (const branch of Object.values(selected.hit.damage)) {
    for (const setting of selectionEnumFallback(branch.predicate, selected.entity.calculation.bundle, hitFields, damage.facts, dealerId)) {
      const subject = setting.subject ?? { kind: 'actor' as const, id: dealerId };
      if (subjectFacts(damage.facts, subject)?.[setting.key]?.value == null) putHitFact(damage.facts ??= [], subject, setting.key, setting.value, 'preset');
    }
  }
  for (const field of hitFields) {
    if (!field.subject || (field.subject.kind === 'team' && derivedTeamFactKeys.has(field.key))) continue;
    if (field.subject.kind === 'event' && ['critMode', 'reactionMode'].includes(field.key)) continue;
    if (subjectFacts(damage.facts, field.subject)?.[field.key]?.value != null) continue;
    putHitFact(damage.facts ??= [], field.subject, field.key, calculatorFactPreset(field, actorId), 'preset');
  }
}

function applyChangesAndRefresh(
  project: Project, damage: DamageRequest, choices: readonly CalculatorBuffEvaluationEntry[],
  changes: ReadonlyMap<string, boolean>, actorId: string, timeMs: number, recordId: string | undefined,
  intervals: ReturnType<typeof calculatorIntervals>, syncRecordDamage: boolean, context?: RuntimeBuffContext,
) {
  if (!changes.size) return { project, choices: [...choices], context };
  const applied = applyCalculatorBuffs(project, damage, choices, changes, timeMs, recordId);
  damage.effectApplications = applied.applications;
  if (syncRecordDamage && recordId) {
    const target = applied.project.timeline.find(entry => entry.id === recordId);
    if (target) target.damage = damage;
  }
  const nextContext = projectBuffContext(applied.project, true);
  return {
    project: applied.project,
    choices: evaluateCalculatorBuffChoices(applied.project, actorId, damage, timeMs, recordId, intervals, nextContext),
    context: nextContext,
  };
}

function finalizeBuffPresetAndTeammates(
  project: Project, damage: DamageRequest, choices: readonly CalculatorBuffEvaluationEntry[],
  primaryRecipientId: string, timeMs: number, recordId: string, precomputedContext?: RuntimeBuffContext,
) {
  presetEnabledBuffFields(choices, damage, primaryRecipientId);
  const enabledPrimaryIds = new Set(choices.filter(c => !c.disabled && calculatorBuffChecked(c, damage)).map(c => c.id));
  reconcileTeammateCalculatorEffects(project, damage, primaryRecipientId, enabledPrimaryIds, timeMs, recordId, precomputedContext);
}

function prepareReactionEvaluation(project: Project, record: Project['timeline'][number]): Project {
  const ctx = projectBuffContext(project, true);
  pruneStaleEffectRevisions(project, ctx);
  if (!record.reactionEvent) return project;
  const reactionDamage: DamageRequest = {
    hit: { definition: { group: 'characters', namespace: 'builtin', id: '' }, hitId: '' },
    crit: record.reactionEvent.contributors[0]?.crit ?? 'critical',
    reaction: 'none',
    ...(record.reactionEvent.facts ? { facts: clonePlain(record.reactionEvent.facts) } : {}),
    ...(record.reactionEvent.effectApplications ? { effectApplications: clonePlain(record.reactionEvent.effectApplications) } : {}),
  };
  const intervals = calculatorIntervals(project, record.actor, record.timeMs, record.id);
  presetActorDefaults(reactionDamage, record.actor, intervals, true);
  let choices = evaluateCalculatorBuffChoices(project, record.actor, reactionDamage, record.timeMs, record.id, intervals, ctx);
  pruneStaleEffectApplications(reactionDamage, choices);
  const selectedChanges = resolveBuffSelection(choices, reactionDamage, intervals, record.actor, new Map());
  const next = applyChangesAndRefresh(project, reactionDamage, choices, selectedChanges, record.actor, record.timeMs, record.id, intervals, false, ctx);
  project = next.project;
  choices = next.choices;
  finalizeBuffPresetAndTeammates(project, reactionDamage, choices, record.actor, record.timeMs, record.id, next.context);
  const targetRecord = project.timeline.find(entry => entry.id === record.id);
  if (targetRecord?.reactionEvent) {
    if (reactionDamage.facts?.length) targetRecord.reactionEvent.facts = reactionDamage.facts; else delete targetRecord.reactionEvent.facts;
    if (reactionDamage.effectApplications?.length) targetRecord.reactionEvent.effectApplications = reactionDamage.effectApplications; else delete targetRecord.reactionEvent.effectApplications;
  }
  return project;
}

function sanitizeExplicitCapture(
  project: Project, hitRecord: Project['timeline'][number] | undefined, damage: DamageRequest,
  actorId: string, ownerBuild: Project['candidate']['actors'][number]['build'], selected: ReturnType<typeof findBuildHit>,
) {
  if (!hitRecord || !damage.capture?.recordId) return;
  const snapshot = selected?.hit.snapshot;
  const allowedCapture = (entry: Project['timeline'][number]) => Boolean(snapshot)
    && entry.actor === actorId
    && (snapshot?.sourceKind === 'capture-only' ? entry.kind === 'capture'
      : snapshot?.sourceKind === 'action-or-capture' ? entry.kind === 'capture' || entry.kind === 'action' : true)
    && (entry.kind === 'damage' ? findBuildHit(ownerBuild, entry.damage?.hit)?.talent?.id : entry.skillId) === snapshot?.sourceSkillId;
  const current = project.timeline.find(entry => entry.id === damage.capture?.recordId);
  const ordered = current && (current.timeMs < hitRecord.timeMs || (current.timeMs === hitRecord.timeMs
    && (current.order < hitRecord.order || (current.id === hitRecord.id && (damage.capture.phase ?? 'before') === 'before'))));
  if (!current || !ordered || !allowedCapture(current)) delete damage.capture;
  else damage.capture.phase ??= 'before';
}

function reconcileState(inputProject: Project, actorId: string, inputDamage: DamageRequest, timeMs = 0, recordId?: string, precloned = false) {
  let project = precloned ? inputProject : cloneMutableProject(inputProject);
  const damage: DamageRequest = precloned ? inputDamage : clonePlain(inputDamage);
  const build = project.candidate.actors.find(entry => entry.id === actorId)?.build;
  const selected = findBuildHit(build, damage.hit);
  const intervals = calculatorIntervals(project, actorId, timeMs, recordId);
  if (!selected) return { project, damage, choices: [] as CalculatorBuffEvaluationEntry[], intervals, context: undefined as RuntimeBuffContext | undefined };

  project.timeline = project.timeline.filter(entry =>
    !entry.id.startsWith('calc-window-')
    && (!entry.id.startsWith('calc-cast-') || (entry.actor === actorId && entry.skillId === selected.talent?.id)));
  damage.crit = selected.hit.critical === 'always' ? 'critical' : (damage.crit ?? 'critical');
  damage.reaction = hitSupportsOrdinaryReaction(selected.hit) ? (damage.reaction ?? 'none') : 'none';
  if (selected.hit.selection?.repetitions) damage.hitOrdinal = Math.min(Math.max(1, damage.hitOrdinal ?? 1), selected.hit.selection.repetitions);
  else delete damage.hitOrdinal;

  const existingRecord = recordId ? project.timeline.find(entry => entry.id === recordId) : undefined;
  applyHitPremiseDefaults(project, damage, selected, actorId, build, timeMs, recordId, intervals, existingRecord, inputDamage);
  if (existingRecord) existingRecord.damage = damage;

  const context = projectBuffContext(project, true);
  pruneStaleEffectRevisions(project, context);
  const choices = evaluateCalculatorBuffChoices(project, actorId, damage, timeMs, recordId, intervals, context);
  pruneStaleEffectApplications(damage, choices);

  const selectedChanges = resolveBuffSelection(choices, damage, intervals, actorId, new Map());
  let activeContext = context;
  if (selectedChanges.size) {
    const applied = applyCalculatorBuffs(project, damage, choices, selectedChanges, timeMs, recordId);
    const buffsChanged = (applied.project.buffs?.length ?? 0) !== (project.buffs?.length ?? 0);
    project = applied.project;
    damage.effectApplications = applied.applications;
    if (existingRecord) {
      const updatedRecord = project.timeline.find(entry => entry.id === recordId);
      if (updatedRecord) updatedRecord.damage = damage;
    }
    if (buffsChanged) activeContext = undefined;
  }
  return { project, damage, choices, intervals, context: activeContext };
}

/** Reconcile hit inputs, premise facts, stale revisions/applications, and default buff selection for a single damage query. */
export function reconcileCalculatorHitState(inputProject: Project, actorId: string, inputDamage: DamageRequest, timeMs = 0, recordId?: string): { project: Project; damage: DamageRequest } {
  const { project, damage } = reconcileState(inputProject, actorId, inputDamage, timeMs, recordId);
  return { project, damage };
}

/** Reconcile single-hit calculator built-in assumptions onto a lightweight project clone before evaluation. */
export function prepareCalculatorEvaluationProject(inputProject: Project, _actorId: string, recordId: string): Project {
  let project = cloneMutableProject(inputProject);
  const record = project.timeline.find(entry => entry.id === recordId);
  if (!record?.damage?.hit.hitId) {
    return record ? prepareReactionEvaluation(project, record) : (pruneStaleEffectRevisions(project), project);
  }

  const reconciled = reconcileState(project, record.actor, record.damage, record.timeMs, record.id, true);
  project = reconciled.project;
  const damage = reconciled.damage;
  const intervals = reconciled.intervals;
  let choices = reconciled.choices;
  let activeContext = reconciled.context;

  const guaranteed = new Map<string, boolean>();
  for (const choice of choices) {
    if (choice.trigger?.guaranteed && calculatorBuffChecked(choice, damage)) guaranteed.set(choice.id, true);
  }
  if (guaranteed.size) {
    const afterGuaranteed = applyChangesAndRefresh(project, damage, choices, guaranteed, record.actor, record.timeMs, record.id, intervals, true, activeContext);
    project = afterGuaranteed.project;
    choices = afterGuaranteed.choices;
    activeContext = afterGuaranteed.context;
    const postSelected = resolveBuffSelection(choices, damage, intervals, record.actor, new Map());
    const afterPost = applyChangesAndRefresh(project, damage, choices, postSelected, record.actor, record.timeMs, record.id, intervals, false, activeContext);
    project = afterPost.project;
    choices = afterPost.choices;
    activeContext = afterPost.context;
  }

  const ownerBuild = project.candidate.actors.find(entry => entry.id === record.actor)?.build;
  const selected = findBuildHit(ownerBuild, damage.hit);
  const dealer = selected?.hit.coordinated ? calculatorOnFieldActor(project, damage, record.timeMs, record.id) : undefined;
  finalizeBuffPresetAndTeammates(project, damage, choices, dealer?.id ?? record.actor, record.timeMs, record.id, activeContext);

  const hitRecord = project.timeline.find(entry => entry.id === record.id);
  if (hitRecord) hitRecord.damage = damage;
  sanitizeExplicitCapture(project, hitRecord, damage, record.actor, ownerBuild, selected);
  return project;
}

/** Direct single-point calculator evaluation backed by `@leyline/engine`'s lightweight `evaluateSingleHit`. */
export function evaluateCalculatorSingleHit(
  inputProject: Project,
  actorId: string,
  recordId: string,
  critMode?: 'critical' | 'expected',
  includeEffects = false,
): SingleHitEvalResult {
  const prepared = prepareCalculatorEvaluationProject(inputProject, actorId, recordId);
  const target = critMode ? calculatorCritProject(prepared, recordId, critMode) : prepared;
  return evaluateSingleHit({ project: target, actorId, recordId, includeEffects });
}
