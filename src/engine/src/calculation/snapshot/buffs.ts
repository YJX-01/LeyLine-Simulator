import {
  putHitFact,
  subjectFacts,
  type Build,
  type CalculationBinding,
  type CalculationBundle,
  type CalculationFact,
  type CombatConditions,
  type DamageRequest,
  type DefinitionRef,
  type EffectDefinition,
  type FactSubject,
  type Project,
  type TimelineBuff,
  type Value,
} from '@leyline/schema';
import { projectBuffContext } from '../project/project';
import {
  bindingFactFields,
  bindingSubject,
  calculatorFactPreset,
  inactiveBuffControl,
  selectionFacts,
  stackChoice,
  type CalculatorFactField,
  type CalculatorFactSetting,
} from '../runtime/condition-presets';
import {
  buildStaticTeamFacts,
  derivedTeamFactKeys,
  effectDynamicFactDeps,
  entityHitInputKeys,
  evaluateStaticPermanentPredicate,
  formulaTemplateOf,
  isUnconditionalPermanentEffect,
} from '../runtime/effect-predicates';
import {
  buildRecipientIdentity,
  calculationEffectInstanceId,
  effectRecipientMatches,
  grantedBuildEffects,
  grantedGleamEffects,
  grantedPolarFieldEffects,
  grantedResonances,
  instanceActive,
} from '../runtime/effects';
import {
  bindingFactMaxes,
  calculatorFactValue,
  calculatorIntervals,
  hpChoice,
  hpMatches,
  setCalculatorCondition,
  setCalculatorFact,
  withCurrentConditions,
  withoutAutoExpand,
} from './conditions';

// ---------------------------------------------------------------------------
// Buff control derivation & enable/disable state
// ---------------------------------------------------------------------------

export type BuffRecipientScope = 'owner' | 'team' | 'on-field' | 'target' | 'specific';

export type BuffControlSpec = {
  fields: CalculatorFactField[];
  fieldMaxes?: Record<string, number>;
  toggleFact?: string;
  toggleSubject?: FactSubject;
  requirements: CalculatorFactSetting[];
  optionalRequirements?: CalculatorFactSetting[];
  anyRequirements?: CalculatorFactSetting[][][];
  stacks?: { key: string; max: number; subject?: FactSubject; allowZero?: boolean; defaultValue?: number };
  hp?: ReturnType<typeof hpChoice>;
};

export type BuffTriggerMeta = {
  skill?: string;
  confirm?: boolean;
  guaranteed?: boolean;
  timing?: { durationMs: number; maxLayers: number; source?: string; remainingMs?: number };
};

export type BuffRuntimeFacts = {
  derived?: Record<string, CalculationFact>;
  team?: Record<string, CalculationFact>;
  interval?: Record<string, Value>;
};

export interface CalculatorBuffEvaluationEntry {
  id: string;
  ownerId: string;
  effect: DefinitionRef;
  target: string;
  modifiers: { id: string; target: string }[];
  checked: boolean;
  explicit: boolean;
  disabled: boolean;
  relevant?: boolean;
  inherent?: boolean;
  exclusive?: { group: string; priority: number };
  trigger?: BuffTriggerMeta;
  facts?: BuffRuntimeFacts;
  controls: BuffControlSpec;
}

export type BuffEntity = Build['character'] | NonNullable<Build['weapon']> | Build['sets'][number];

type BuffFactSource = Pick<CalculatorBuffEvaluationEntry, 'ownerId' | 'facts'>;

type BuffSelection = Pick<
  CalculatorBuffEvaluationEntry,
  'id' | 'ownerId' | 'disabled' | 'explicit' | 'checked' | 'trigger' | 'facts' | 'controls'
>;

export type RuntimeBuffContext = NonNullable<ReturnType<typeof projectBuffContext>>;
export type RuntimeEffectInstance = RuntimeBuffContext['instances'] extends Map<string, (infer V)[]> ? V : never;

export type CalculatorBuffApplyErrorCode = 'STALE_CONFIRMED_BUFF' | 'INVALID_BUFF_LAYERS';

export class CalculatorBuffApplyError extends Error {
  readonly code: CalculatorBuffApplyErrorCode;

  constructor(code: CalculatorBuffApplyErrorCode, message: string) {
    super(message);
    this.name = 'CalculatorBuffApplyError';
    this.code = code;
  }
}

/** Stable lookup key for a buff fact field (`[subject, key]`). */
export function calculatorFieldKey(field: { key: string; subject?: FactSubject }): string {
  return JSON.stringify([field.subject, field.key]);
}

/** Static maximums for editable buff facts whose bounds are not encoded directly on a formula template. */
const CALCULATOR_FACT_MAXIMUMS: Readonly<Record<string, number>> = {
  'vesna.disciplineStacks': 6,
  'world.timeMinutes': 1439,
  'furina.excessFanfare': 400,
};

/** Resolve the editable numeric maximum for a buff fact field, honoring stacks, formula bounds, and constellation caps. */
export function resolveCalculatorFactMax(
  buff: Pick<CalculatorBuffEvaluationEntry, 'controls'>,
  field: { key: string; subject?: FactSubject },
  ownerConstellation?: number,
): number | undefined {
  const { stacks, fieldMaxes } = buff.controls;
  if (stacks?.key === field.key) {
    let max = stacks.max;
    if (field.key === 'odette.splendorStacks' && ownerConstellation !== undefined && ownerConstellation < 1) {
      max = Math.min(max, 4);
    }
    return max;
  }
  const scopedMax = fieldMaxes?.[calculatorFieldKey(field)];
  if (scopedMax !== undefined) return scopedMax;
  if (field.key === 'furina.fanfarePoints') {
    return ownerConstellation !== undefined && ownerConstellation < 1 ? 300 : 400;
  }
  return CALCULATOR_FACT_MAXIMUMS[field.key];
}

function isDerivedTeamFact(key: string, subject?: CalculatorFactSetting['subject']) {
  return subject?.kind === 'team' && derivedTeamFactKeys.has(key);
}

function flattenAnyTerms(binding: CalculationBinding, bundle: CalculationBundle): CalculationBinding[] {
  if (binding.kind !== 'formula') return [binding];
  const template = formulaTemplateOf(bundle, binding.formula);
  if (template?.id === 'condition-group' && !template.negate && template.operator === 'any') {
    return Object.values(binding.inputs).flatMap(term => flattenAnyTerms(term, bundle));
  }
  return [binding];
}

function extractAnyBooleanBranches(
  binding: CalculationBinding | undefined,
  bundle: CalculationBundle,
  recipient?: string,
): CalculatorFactSetting[][][] {
  if (binding?.kind !== 'formula') return [];
  const template = formulaTemplateOf(bundle, binding.formula);
  if (template?.id !== 'condition-group' || template.negate) return [];
  if (template.operator === 'all') {
    return Object.values(binding.inputs).flatMap(term => extractAnyBooleanBranches(term, bundle, recipient));
  }
  const terms = flattenAnyTerms(binding, bundle);
  const branches = terms.map(term => selectionFacts(term, bundle, true, recipient));
  return branches.length && !branches.some(branch => !branch.length) ? [branches] : [];
}

/** Read a buff-scoped fact value, falling back from explicit request facts to interval/derived runtime facts. */
export function buffFactValue(item: BuffFactSource, damage: DamageRequest, key: string, subject?: CalculatorFactSetting['subject']) {
  const explicit = calculatorFactValue(damage, key, item.ownerId, subject);
  if (explicit !== undefined) return explicit;
  if (item.facts?.interval && Object.hasOwn(item.facts.interval, key)) {
    return item.facts.interval[key].value;
  }
  if (subject?.kind === 'team') {
    const teamDerived = item.facts?.team?.[key];
    return teamDerived ? teamDerived.value?.value ?? null : undefined;
  }
  if (subject && (subject.kind !== 'actor' || subject.id !== item.ownerId)) return explicit;
  const derived = item.facts?.derived?.[key];
  return derived ? derived.value?.value ?? null : undefined;
}

/** Check whether a buff card's required facts, HP threshold, and stack count are currently satisfied. */
export function buffConditionsMet(item: Pick<CalculatorBuffEvaluationEntry, 'controls'> & BuffFactSource, damage: DamageRequest) {
  const { requirements, anyRequirements, stacks, hp } = item.controls;
  return requirements.every(({ key, value, subject }) => buffFactValue(item, damage, key, subject) === value.value)
    && (!anyRequirements?.length || anyRequirements.every(group =>
      group.some(branch => branch.every(({ key, value, subject }) => buffFactValue(item, damage, key, subject) === value.value))))
    && (!hp || hpMatches(hp, buffFactValue(item, damage, 'hpRatio', hp.subject)))
    && (!stacks || stacks.allowZero || Number(buffFactValue(item, damage, stacks.key, stacks.subject)) > 0);
}

/** Determine whether a buff option is currently active given optional selection override and conditions. */
export function calculatorBuffChecked(item: BuffSelection, damage: DamageRequest, selection?: boolean) {
  const enabled = selection ?? (
    !item.disabled && (item.trigger?.guaranteed || (!item.trigger?.skill && !item.trigger?.confirm && item.checked))
  );
  return Boolean(enabled) && buffConditionsMet(item, damage);
}

function addUniqueBooleanRequirement(
  requirements: CalculatorFactSetting[],
  key: string,
  subject: CalculatorFactSetting['subject'],
  owner: string,
) {
  const normalize = (value: CalculatorFactSetting['subject']) => JSON.stringify(value ?? { kind: 'actor', id: owner });
  const subjectSig = normalize(subject);
  if (!requirements.some(entry => entry.key === key && normalize(entry.subject) === subjectSig)) {
    requirements.push({ key, subject, value: { kind: 'boolean', value: true } });
  }
}

/** Derive editable fields, activation toggle facts, requirements, stack controls, and HP controls for an effect. */
export function calculatorEffectControls(
  effect: EffectDefinition,
  bundle: CalculationBundle,
  owner: string,
  recipient: string,
  contributor: string,
  ownerConstellation?: number,
): BuffControlSpec {
  const predicate = effect.predicate;
  const toggleSubject = predicate?.kind === 'fact' && predicate.type.kind === 'boolean' && predicate.at !== 'source-event'
    && !derivedTeamFactKeys.has(predicate.key)
    && (predicate.scope !== 'owner' || !['onField', 'shielded'].includes(predicate.key))
    ? bindingSubject(predicate.scope, owner, recipient, contributor)
    : undefined;
  const toggleFact = predicate?.kind === 'fact' && toggleSubject && !isDerivedTeamFact(predicate.key, toggleSubject)
    ? predicate.key
    : undefined;
  const requirements = selectionFacts(predicate, bundle, true, recipient);
  const anyRequirements = extractAnyBooleanBranches(predicate, bundle, recipient);
  const fields = [
    ...bindingFactFields(predicate, owner, recipient, contributor),
    ...bindingFactFields(effect.value, owner, recipient, contributor),
  ];
  const target = effect.target.kind === 'attribute' ? effect.target.attribute.id : effect.target.port;
  if (toggleFact && toggleSubject) addUniqueBooleanRequirement(requirements, toggleFact, toggleSubject, owner);
  if (
    (target.startsWith('attribute.aimCharge') || effect.buff?.id === 'chasca.c6.fatal-round-crit')
    && predicate?.kind === 'fact'
    && predicate.type.kind === 'boolean'
    && (predicate.scope === 'query' || predicate.scope === 'recipient')
  ) {
    const field = fields.find(entry => entry.key === predicate.key);
    if (field?.subject) addUniqueBooleanRequirement(requirements, field.key, field.subject, owner);
  }
  if (effect.windowFact) {
    fields.push({
      fromTrigger: true,
      key: effect.windowFact,
      type: { kind: 'boolean' },
      subject: { kind: 'actor', id: owner },
    });
  }
  const fieldMaxes = bindingFactMaxes(predicate, bundle, owner, recipient, contributor);
  for (const [id, max] of Object.entries(bindingFactMaxes(effect.value, bundle, owner, recipient, contributor))) {
    fieldMaxes[id] = fieldMaxes[id] === undefined ? max : Math.max(fieldMaxes[id], max);
  }
  let stacks = stackChoice(effect.value, bundle, recipient) ?? stackChoice(predicate, bundle, recipient);
  if (stacks?.key === 'odette.splendorStacks' && ownerConstellation !== undefined && ownerConstellation < 1) {
    const max = Math.min(stacks.max, 4);
    stacks = { ...stacks, max, ...(stacks.defaultValue !== undefined ? { defaultValue: Math.min(stacks.defaultValue, max) } : {}) };
  }
  if (ownerConstellation !== undefined) {
    for (const field of fields) {
      if (field.key === 'furina.fanfarePoints') fieldMaxes[calculatorFieldKey(field)] = ownerConstellation < 1 ? 300 : 400;
    }
  }
  return {
    fields,
    ...(Object.keys(fieldMaxes).length ? { fieldMaxes } : {}),
    ...(toggleFact ? { toggleFact, toggleSubject } : {}),
    requirements,
    ...(anyRequirements.length ? { anyRequirements } : {}),
    ...(stacks ? { stacks } : {}),
    ...(hpChoice(predicate, bundle, recipient) ?? hpChoice(effect.value, bundle, recipient)
      ? { hp: hpChoice(predicate, bundle, recipient) ?? hpChoice(effect.value, bundle, recipient) }
      : {}),
  };
}

/** Apply the card's editable defaults before evaluating its activation requirements. */
export function enableCalculatorBuff(
  item: Pick<CalculatorBuffEvaluationEntry, 'ownerId' | 'controls' | 'facts'>,
  damage: DamageRequest,
  intervals: CombatConditions,
  actorId: string,
) {
  const { fields, requirements, optionalRequirements, anyRequirements, hp, stacks } = item.controls;
  const current = withCurrentConditions(damage, intervals, actorId);
  const applyRequirement = (setting: CalculatorFactSetting) => {
    if (!isDerivedTeamFact(setting.key, setting.subject)) setCalculatorFact(damage, setting, item.ownerId);
  };
  for (const field of fields) {
    if (field.fromTrigger || isDerivedTeamFact(field.key, field.subject)) continue;
    const subject = field.subject ?? { kind: 'actor', id: actorId };
    const existing = subjectFacts(damage.facts, subject)?.[field.key];
    if (existing?.value != null && existing.provenance === 'preset') {
      setCalculatorFact(damage, { ...field, value: existing.value }, actorId, 'explicit');
      continue;
    }
    if (field.inherited || buffFactValue(item, current, field.key, field.subject) != null) continue;
    setCalculatorFact(damage, { ...field, value: calculatorFactPreset(field, actorId) }, actorId);
  }
  for (const setting of requirements) applyRequirement(setting);
  for (const setting of optionalRequirements ?? []) applyRequirement(setting);
  for (const group of anyRequirements ?? []) {
    const matchedBranch = group.find(
      branch => branch.every(({ key, value, subject }) => buffFactValue(item, current, key, subject) === value.value),
    );
    if (matchedBranch) {
      for (const setting of matchedBranch) {
        const subject = setting.subject ?? { kind: 'actor', id: item.ownerId };
        if (subjectFacts(damage.facts, subject)?.[setting.key]?.provenance === 'preset') applyRequirement(setting);
      }
      continue;
    }
    const compatible = group.find(branch => branch.every(({ key, value, subject }) => {
      if (!['onField', 'hpRatio', 'shielded'].includes(key)) return true;
      const val = buffFactValue(item, current, key, subject);
      return val == null || val === value.value;
    })) ?? group[0];
    for (const setting of compatible) applyRequirement(setting);
  }
  if (hp) {
    const hpSubject = hp.subject ?? { kind: 'actor', id: item.ownerId };
    const existing = subjectFacts(damage.facts, hpSubject)?.hpRatio;
    if (!hpMatches(hp, calculatorFactValue(current, 'hpRatio', item.ownerId, hp.subject))) {
      setCalculatorCondition(damage, hpSubject.id, 'hpRatio', hp.preset);
    } else if (existing?.provenance === 'preset' && existing.value?.kind === 'quantity') {
      setCalculatorFact(damage, { key: 'hpRatio', subject: hpSubject, value: existing.value }, item.ownerId, 'explicit');
    }
  }
  if (stacks) {
    const currentStacks = calculatorFactValue(damage, stacks.key, item.ownerId, stacks.subject);
    const satisfied = stacks.allowZero ? currentStacks != null && Number(currentStacks) >= 0 : Number(currentStacks) > 0;
    if (!satisfied) {
      setCalculatorFact(damage, {
        key: stacks.key,
        subject: stacks.subject,
        value: { kind: 'quantity', unit: 'count', value: stacks.defaultValue ?? stacks.max },
      }, item.ownerId);
    }
  }
}

const protectedActorConditions = new Set(['onField', 'hpRatio', 'shielded']);
const genericCombatFactKeys = new Set(['targetHpRatio', 'nearbyEnemies', 'targetsHit', 'targetsDamaged', 'critMode', 'reactionMode']);

/** Return true for shared combat/team conditions that should not bind unrelated buff cards into one toggle group. */
export function isGenericBuffFact(key: string, subject?: FactSubject): boolean {
  return protectedActorConditions.has(key)
    || genericCombatFactKeys.has(key)
    || derivedTeamFactKeys.has(key)
    || isDerivedTeamFact(key, subject);
}

function allCardRequirements(controls: BuffControlSpec): CalculatorFactSetting[] {
  return [...controls.requirements, ...(controls.optionalRequirements ?? []), ...(controls.anyRequirements?.flat(2) ?? [])];
}

/** Reset a buff's exclusive requirements/stacks when unchecked unless kept by hit facts or other active buffs. */
export function disableCalculatorBuff(
  item: Pick<CalculatorBuffEvaluationEntry, 'id' | 'ownerId' | 'controls'>,
  damage: DamageRequest,
  intervals: CombatConditions,
  actorId: string,
  allChoices: readonly CalculatorBuffEvaluationEntry[],
  changes: ReadonlyMap<string, boolean>,
  initialCheckedIds: ReadonlySet<string>,
  hitFacts: readonly CalculatorFactSetting[],
  excludedIds: ReadonlySet<string> = new Set([item.id]),
) {
  const current = withCurrentConditions(damage, intervals, actorId);
  const factKey = (key: string, subject: CalculatorFactSetting['subject'] | undefined, defaultOwner: string) =>
    JSON.stringify([subject ?? { kind: 'actor', id: defaultOwner }, key]);

  const protectedFacts = new Set<string>(hitFacts.map(hitFact => factKey(hitFact.key, hitFact.subject, actorId)));
  for (const other of allChoices) {
    if (excludedIds.has(other.id)) continue;
    const explicit = changes.get(other.id);
    if (explicit === false) continue;
    if (explicit !== true && !(initialCheckedIds.has(other.id) && calculatorBuffChecked(other, current, explicit))) continue;
    if (other.controls.toggleFact) protectedFacts.add(factKey(other.controls.toggleFact, other.controls.toggleSubject, other.ownerId));
    for (const req of allCardRequirements(other.controls)) protectedFacts.add(factKey(req.key, req.subject, other.ownerId));
    if (other.controls.stacks) protectedFacts.add(factKey(other.controls.stacks.key, other.controls.stacks.subject, other.ownerId));
  }

  const resetSetting = (key: string, subject: CalculatorFactSetting['subject'] | undefined, type: 'boolean' | 'quantity' | 'enum') => {
    if (protectedActorConditions.has(key) || isDerivedTeamFact(key, subject)) return;
    const id = factKey(key, subject, item.ownerId);
    if (protectedFacts.has(id)) return;
    if (type === 'boolean') {
      setCalculatorFact(damage, { key, subject, value: { kind: 'boolean', value: false } }, item.ownerId);
    } else if (type === 'quantity') {
      setCalculatorFact(damage, { key, subject, value: { kind: 'quantity', unit: 'count', value: 0 } }, item.ownerId);
    } else {
      const field = item.controls.fields.find(f => factKey(f.key, f.subject, item.ownerId) === id);
      if (field?.type.kind !== 'enum' || !field.type.values.includes('none')) return;
      setCalculatorFact(damage, { key, subject, value: { kind: 'enum', value: 'none' } }, item.ownerId);
    }
  };

  if (item.controls.toggleFact) resetSetting(item.controls.toggleFact, item.controls.toggleSubject, 'boolean');
  for (const req of allCardRequirements(item.controls)) {
    if (req.value.kind === 'boolean') resetSetting(req.key, req.subject, 'boolean');
    else if (req.value.kind === 'quantity' && req.value.unit === 'count') resetSetting(req.key, req.subject, 'quantity');
    else if (req.value.kind === 'enum') resetSetting(req.key, req.subject, 'enum');
  }
  if (item.controls.stacks) resetSetting(item.controls.stacks.key, item.controls.stacks.subject, 'quantity');
}

/** Return the null-source instance ID counterpart for an event-triggered effect instance ID. */
export function nullSourceInstanceId(instanceId: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(instanceId);
    if (!Array.isArray(parsed) || parsed.length !== 4 || parsed[3] === null) return undefined;
    return JSON.stringify([parsed[0], parsed[1], parsed[2], null]);
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// Buff selection resolution, application & teammate reconciliation
// ---------------------------------------------------------------------------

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
  if (!changes.size) return { project: singleHitProject, applications: damage.effectApplications, buffsChanged: false };
  const projectBuffs: TimelineBuff[] = (singleHitProject.buffs ?? []).map(entry => ({ ...entry }));
  let buffsChanged = false;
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
      if (existing.endMs !== endMs || existing.disabled !== undefined) buffsChanged = true;
      existing.endMs = endMs;
      delete existing.disabled;
      return existing.id;
    }
    const buffId = allocateBuffId();
    projectBuffs.push({ id: buffId, actorId: ownerId, buff: { ...buffRef }, startMs, endMs });
    buffsChanged = true;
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
        if (!existingBuff.disabled) buffsChanged = true;
        existingBuff.disabled = true;
      } else {
        const idx = projectBuffs.indexOf(existingBuff);
        if (idx >= 0) {
          projectBuffs.splice(idx, 1);
          buffsChanged = true;
        }
        applications = applications.filter(entry => entry.instanceId !== option.id);
        if (project.effectRevisions?.length) {
          const kept = project.effectRevisions.filter(entry => entry.instanceId !== option.id);
          project.effectRevisions = kept.length ? kept : undefined;
        }
      }
      continue;
    } else if (existingBuff && enabled && existingBuff.disabled) {
      delete existingBuff.disabled;
      buffsChanged = true;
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
  return { project, applications: applications.length ? applications : undefined, buffsChanged };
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
    const observedInIntervals = context.factIntervals.some(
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
  const staticTeamFacts = buildStaticTeamFacts(members);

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
        const hitInputKeys = scene ? undefined : entityHitInputKeys(entity);
        const depOptions = scene ? { excludeKeys: new Set([scene.id]), hitInputKeys } : { hitInputKeys };
        const { predicate, value } = effectDynamicFactDeps(effect, depOptions);
        const hasConditionOrInput = effect.application === 'explicit'
          || Boolean(effect.windowFact)
          || effect.recipient.role === 'fact-actor'
          || predicate.length > 0
          || value.length > 0
          || Boolean(controls.hp)
          || Boolean(controls.stacks);
        const staticPredicateMet = effect.trigger.kind !== 'permanent'
          || evaluateStaticPermanentPredicate(effect.predicate, entity.calculation.bundle, ownerId, project, staticTeamFacts) !== false;
        const isUnconditionalPermanent = isUnconditionalPermanentEffect(effect, depOptions) && staticPredicateMet && !controls.hp && !controls.stacks;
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
