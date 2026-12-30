import {
  definitionKey,
  isBuffModifierVisibleInView,
  type CalculationBinding,
  type CalculationBundle,
  type DefinitionRef,
  type EffectInstance,
  type FactSubject,
  type Project,
  type TimelineBuff,
  type Value,
  type ValueType,
} from '@leyline/schema';
import {
  bindingFactFields,
  calculatorFactPreset,
  compareNumericRelation,
  derivedTeamFactKeys,
  effectDynamicFactDeps,
  formulaTemplateOf,
  isUnconditionalPermanentEffect,
  reduceConditionGroup,
} from '../calculation/runtime/condition-presets';
import { resolveConfirmedBuffPredicateDefaults } from '../calculation/runtime/effect-resolution';
import {
  buildRecipientIdentity,
  calculationEffectInstanceId,
  classifyEffectRecipientScope,
  collectTeamConsumedConditionalTargets,
  effectRecipientMatches,
  grantedBuildEffects,
  grantedGleamEffects,
  grantedPolarFieldEffects,
  grantedResonances,
  isFieldHandoff,
  isGrantVisibleInView,
  isHexerei,
  suppliesMoonsign,
} from '../calculation/runtime/effects';
import {
  calculatorEffectControls,
  resolveCalculatorFactMax,
  type BuffControlSpec,
  type BuffRecipientScope,
} from '../calculation/snapshot';
import { isMultiInstanceAdditiveBuff } from './buff-intervals';
import { readActorEnergyCapacity } from './projection';

const TIMELINE_MAX_MS = 3600000;

function clampTimelineMs(ms: number): number {
  if (!Number.isFinite(ms)) return 0;
  return Math.max(0, Math.min(TIMELINE_MAX_MS, Math.round(ms)));
}

// ---------------------------------------------------------------------------
// Timeline buff core resolution
// ---------------------------------------------------------------------------

type ProjectedGlobalBuffKind = 'resonance' | 'gleam' | 'scene' | 'field';
type ProjectedBuffCategory = 'character' | 'weapon' | 'artifact' | 'scene' | 'resonance' | 'gleam';
export type TimelineBuildGrant = ReturnType<typeof grantedBuildEffects>[number];

interface TimelineBuffFactControl {
  key: string;
  type: ValueType;
  subject?: FactSubject;
  min?: number;
  max?: number;
  defaultValue?: Value;
}

const COMMON_EXCLUDED_FACT_KEYS: ReadonlySet<string> = new Set([
  'onField',
  'shielded',
  'hpRatio',
  'targetHpRatio',
  'radiance',
  'nearbyEnemies',
  'targetsHit',
  'targetsDamaged',
  'criticalTargets',
  'enemyDefeated',
  'weakPointHit',
  'absorbedElement',
  'incomingShieldElement',
  'currentEnergy',
  'triggerRoll',
  'weaponTriggeredOffField',
  'skillCooldownRemaining',
  'skillCooldownBeforeResetMs',
  'polarFieldActive',
  'stellarAttachments',
]);

const NON_COMBAT_FACT_KEYS: ReadonlySet<string> = new Set([
  'kinich.gatherInNatlanPhlogistonArea',
  'kinich.gatherDistance',
]);

function isExcludedTimelineBuffFactKey(key: string): boolean {
  return COMMON_EXCLUDED_FACT_KEYS.has(key)
    || NON_COMBAT_FACT_KEYS.has(key)
    || key.startsWith('aura.')
    || key.startsWith('enemy.');
}

export function collectActorStateKeys(project: Project, actorId: string): Set<string> {
  const keys = new Set<string>();
  for (const entry of project.actorActions ?? []) {
    const calc = entry.actions.calculation;
    if (entry.actorId !== actorId || !calc?.bundle || !calc?.stateMachine) continue;
    const smKey = definitionKey(calc.stateMachine);
    const sm = calc.bundle.stateMachines.find(item => definitionKey(item.identity) === smKey);
    for (const item of sm?.states ?? []) {
      keys.add(item.key);
    }
  }
  return keys;
}

export function collectActorSpawnedBuffKeys(project: Project, actorId: string): Set<string> {
  const keys = new Set<string>();
  for (const entry of project.actorActions ?? []) {
    if (entry.actorId !== actorId) continue;
    for (const action of entry.actions.actions) {
      for (const spec of action.spawnsBuffs ?? []) keys.add(definitionKey(spec.buff));
      for (const variant of Object.values(action.variants ?? {})) {
        for (const spec of variant.spawnsBuffs ?? []) keys.add(definitionKey(spec.buff));
      }
    }
  }
  return keys;
}

function collectTimelineBuffFactControls(
  project: Project,
  buff: TimelineBuff,
  entries: readonly { grant: TimelineBuildGrant; controls: BuffControlSpec; globalKind?: ProjectedGlobalBuffKind }[],
  controlRecipientId: string,
  ownerConstellation: number | undefined,
  stackKey: string | undefined,
): TimelineBuffFactControl[] {
  const stateKeys = collectActorStateKeys(project, buff.actorId);
  const byKey = new Map<string, TimelineBuffFactControl>();

  for (const { grant, controls, globalKind } of entries) {
    const bundle = grant.entity.calculation.bundle;
    const buffRef = grant.effect.buff ?? grant.effect.identity;
    const card = globalKind ? undefined : grant.entity.metadata.calculator?.buffs?.[buffRef.id];
    const target = grant.effect.target.kind === 'attribute'
      ? grant.effect.target.attribute.id
      : grant.effect.target.port;
    if (!isBuffModifierVisibleInView(target, 'all-combat', { card, attributes: bundle.attributes })) {
      continue;
    }

    const confirmedDefaults = resolveConfirmedBuffPredicateDefaults(
      bundle.effects,
      definitionKey(buffRef),
      ref => formulaTemplateOf(bundle, ref),
      definitionKey,
      grant.effect.recipient,
    );
    const valueFieldKeys = new Set(
      bindingFactFields(grant.effect.value, buff.actorId, controlRecipientId, buff.actorId).map(entry => entry.key),
    );

    for (const field of controls.fields) {
      if (field.fromTrigger) continue;
      if (field.subject?.kind === 'event') continue;
      if (field.subject?.kind === 'team' && derivedTeamFactKeys.has(field.key)) continue;
      if (isExcludedTimelineBuffFactKey(field.key)) continue;
      if (stackKey && field.key === stackKey) continue;
      if (stateKeys.has(field.key)) continue;
      if (confirmedDefaults.has(field.key) && !valueFieldKeys.has(field.key)) continue;

      const min = field.type.kind === 'quantity' ? 0 : undefined;
      const max = field.type.kind === 'quantity'
        ? resolveCalculatorFactMax({ controls }, field, ownerConstellation)
        : undefined;

      const existing = byKey.get(field.key);
      if (existing) {
        if (min !== undefined) existing.min = existing.min === undefined ? min : Math.min(existing.min, min);
        if (max !== undefined) existing.max = existing.max === undefined ? max : Math.max(existing.max, max);
        continue;
      }

      const rawDefault = calculatorFactPreset(field, buff.actorId);
      const defaultValue: Value = rawDefault.kind === 'quantity'
        ? {
          ...rawDefault,
          value: Math.max(
            min ?? rawDefault.value,
            max !== undefined ? Math.min(max, rawDefault.value) : rawDefault.value,
          ),
        }
        : rawDefault;

      byKey.set(field.key, {
        key: field.key,
        type: field.type,
        ...(field.subject ? { subject: field.subject } : {}),
        ...(min !== undefined ? { min } : {}),
        ...(max !== undefined ? { max } : {}),
        defaultValue,
      });
    }
  }

  return [...byKey.values()];
}

interface ResolvedTimelineBuffCore {
  buff: TimelineBuff;
  grants: TimelineBuildGrant[];
  globalKind?: ProjectedGlobalBuffKind;
  scope: BuffRecipientScope;
  supportsRecipient: boolean;
  isEvent: boolean;
  isHandoff: boolean;
  explicit: boolean;
  startMs: number;
  endMs: number;
  maxDurationMs?: number;
  disabled: boolean;
  instanceIds: string[];
  stackControl?: { key: string; max: number; subject?: FactSubject; allowZero?: boolean; defaultValue?: number };
  multiMaxStacks?: number;
  factControls: TimelineBuffFactControl[];
  recipientId?: string;
}

interface ProjectedBuffSpanMeta {
  parentId?: string;
  isConfirmedRecord?: boolean;
  supportsRecipient?: boolean;
  unconfirmed?: boolean;
  requiresApplication?: boolean;
  permanent?: boolean;
  stacks?: number;
  maxStacks?: number;
  effectRef?: DefinitionRef;
}

export interface ProjectedBuffSpan {
  id: string;
  instanceIds: string[];
  recordId?: string;
  ownerId: string;
  recipientId: string;
  scope: BuffRecipientScope;
  globalKind?: ProjectedGlobalBuffKind;
  category: ProjectedBuffCategory;
  startMs: number;
  endMs: number;
  disabled: boolean;
  matchedGrant?: TimelineBuildGrant;
  sourceInstance?: EffectInstance;
  meta: ProjectedBuffSpanMeta;
}

/** Return true when a permanent grant depends on explicit activation, window facts, or dynamic non-derived facts. */
export function isPermanentConditionalGrant(grant: TimelineBuildGrant, _ownerId?: string): boolean {
  return grant.effect.trigger.kind === 'permanent' && !isUnconditionalPermanentEffect(grant.effect);
}

/** Return true when a permanent character grant is exclusively driven by owner state-track keys and not spawned as a buff. */
export function isStateTrackOwnedGrant(
  grant: TimelineBuildGrant,
  actorStateKeys: ReadonlySet<string> | undefined,
  actorSpawnedBuffKeys?: ReadonlySet<string>,
): boolean {
  if (grant.entity.kind !== 'character-definition' || !actorStateKeys?.size) return false;
  const { effect } = grant;
  if (effect.trigger.kind !== 'permanent' || effect.application === 'explicit' || effect.windowFact || effect.recipient.role === 'fact-actor') {
    return false;
  }
  const buffKey = definitionKey(effect.buff ?? effect.identity);
  if (actorSpawnedBuffKeys?.has(buffKey) || actorSpawnedBuffKeys?.has(definitionKey(effect.identity))) return false;
  const { predicate, value } = effectDynamicFactDeps(effect);
  const deps = [...predicate, ...value];
  return deps.length > 0
    && deps.every(dep => dep.key !== 'hpRatio' && (dep.scope === 'owner' || dep.scope === 'query') && actorStateKeys.has(dep.key));
}

/** Return true when a buff groups both an owner-scoped and an excludeOwner team-scoped modifier. */
function isMixedOwnerAndTeammateFieldGrants(grants: readonly TimelineBuildGrant[]): boolean {
  return grants.some(g => g.effect.recipient.role === 'owner')
    && grants.some(g => {
      const r = g.effect.recipient;
      return r.role === 'team'
        && Boolean(r.excludeOwner)
        && !r.elements?.length
        && !r.weaponTypes?.length
        && !r.moonsign
        && !r.hexerei;
    });
}

/** Aggregate recipient scope across all modifiers belonging to a single buff group. */
export function aggregateGrantScope(grants: readonly TimelineBuildGrant[]): BuffRecipientScope {
  if (isMixedOwnerAndTeammateFieldGrants(grants)) return 'specific';
  const scopes = grants.map(grant => classifyEffectRecipientScope(grant.effect, grant.entity.calculation.bundle));
  if (scopes.includes('target')) return 'target';
  if (scopes.includes('team')) return 'team';
  if (scopes.includes('on-field')) return 'on-field';
  if (scopes.includes('specific')) return 'specific';
  return 'owner';
}

/** Collect all build + public/global effect grants owned by `actorId` without UI display labels. */
export function collectActorTimelineGrantsCore(
  project: Project,
  actorId: string,
): { grant: TimelineBuildGrant; globalKind?: ProjectedGlobalBuffKind }[] {
  const members = project.candidate.actors;
  const owner = members.find(actor => actor.id === actorId);
  if (!owner?.build) return [];
  const entries: { grant: TimelineBuildGrant; globalKind?: ProjectedGlobalBuffKind }[] =
    grantedBuildEffects(owner.build).map(grant => ({ grant }));
  const resonances = grantedResonances(members);
  if (resonances?.ownerId === actorId) {
    for (const grant of resonances.grants) {
      entries.push({ grant, globalKind: 'resonance' });
    }
  }
  const polarField = grantedPolarFieldEffects(members);
  if (polarField?.ownerId === actorId) {
    for (const grant of polarField.grants) {
      entries.push({ grant, globalKind: 'field' });
    }
  }
  const gleamGrants = grantedGleamEffects(members).get(actorId);
  if (gleamGrants?.length) {
    for (const grant of gleamGrants) {
      entries.push({ grant, globalKind: 'gleam' });
    }
  }
  return entries;
}

/** Resolve structural metadata, scope, timing, disabled state, and stack controls for a `TimelineBuff`. */
export function resolveTimelineBuffCore(
  project: Project,
  buff: TimelineBuff,
): ResolvedTimelineBuffCore | null {
  const targetKey = definitionKey(buff.buff);
  const matchedEntries = collectActorTimelineGrantsCore(project, buff.actorId).filter(
    ({ grant }) => definitionKey(grant.effect.buff ?? grant.effect.identity) === targetKey
      || definitionKey(grant.effect.identity) === targetKey,
  );
  if (!matchedEntries.length) return null;
  const grants = matchedEntries.map(entry => entry.grant);
  const globalKind = matchedEntries.find(entry => entry.globalKind)?.globalKind;

  const scope = aggregateGrantScope(grants);
  const supportsRecipient = !globalKind
    && !isMixedOwnerAndTeammateFieldGrants(grants)
    && (scope === 'on-field' || scope === 'specific');
  const isEvent = grants.some(grant => grant.effect.trigger.kind === 'event');
  const isPermanent = !isEvent;
  const isHandoff = grants.some(grant => isFieldHandoff(grant.effect));
  const explicit = grants.some(grant => grant.effect.application === 'explicit');
  const intervalDurations = grants.flatMap(grant =>
    grant.effect.lifetime.kind === 'interval' ? [grant.effect.lifetime.durationMs] : [],
  );
  const maxDurationMs = intervalDurations.length ? Math.max(...intervalDurations) : undefined;
  const startMs = clampTimelineMs(buff.startMs);
  const endMs = clampTimelineMs(Math.max(startMs + 1, buff.endMs));

  const instanceIds: string[] = [];
  const intervalInstanceIds: string[] = [];
  for (const grant of grants) {
    const buffRef = grant.effect.buff ?? grant.effect.identity;
    const count = grant.effect.stacking.policy === 'add' && grant.effect.stacking.maxStacks > 1
      ? Math.min(grant.effect.stacking.maxStacks, Math.max(1, buff.stacks ?? 1))
      : 1;
    for (let idx = 0; idx < count; idx++) {
      const sourceId = idx === 0 ? buff.id : `${buff.id}#${idx + 1}`;
      const id = calculationEffectInstanceId(buff.actorId, buffRef, sourceId);
      if (!instanceIds.includes(id)) {
        instanceIds.push(id);
      }
      if (!intervalInstanceIds.includes(id)) {
        intervalInstanceIds.push(id);
      }
    }
    if (isPermanent || (isHandoff && grant.effect.windowFact)) {
      const nullId = calculationEffectInstanceId(buff.actorId, buffRef, null);
      if (!instanceIds.includes(nullId)) {
        instanceIds.push(nullId);
      }
    }
  }

  const revisionsById = new Map((project.effectRevisions ?? []).map(rev => [rev.instanceId, rev]));
  const revisionDisabled = intervalInstanceIds.length > 0
    && intervalInstanceIds.every(id => revisionsById.get(id)?.disabled === true);
  const disabled = Boolean(buff.disabled || revisionDisabled);

  const recipientId = buff.recipientId !== undefined
    && project.candidate.actors.some(actor => actor.id === buff.recipientId)
    ? buff.recipientId
    : undefined;
  const controlRecipientId = recipientId ?? buff.actorId;
  const owner = project.candidate.actors.find(actor => actor.id === buff.actorId);
  const ownerConstellation = owner?.build?.constellation;
  let stackControl: ResolvedTimelineBuffCore['stackControl'];
  const grantControls = matchedEntries.map(({ grant, globalKind: entryGlobalKind }) => {
    const controls = calculatorEffectControls(
      grant.effect,
      grant.entity.calculation.bundle,
      buff.actorId,
      controlRecipientId,
      buff.actorId,
      ownerConstellation,
    );
    if (!stackControl && controls.stacks) {
      stackControl = controls.stacks;
    }
    return { grant, controls, globalKind: entryGlobalKind };
  });
  const multiAdditive = !stackControl ? isMultiInstanceAdditiveBuff(grants, buff.actorId) : { multi: false as const };
  const multiMaxStacks = multiAdditive.multi ? multiAdditive.maxStacks : undefined;
  const factControls = collectTimelineBuffFactControls(
    project,
    buff,
    grantControls,
    controlRecipientId,
    ownerConstellation,
    stackControl?.key,
  );

  return {
    buff,
    grants,
    ...(globalKind ? { globalKind } : {}),
    scope,
    supportsRecipient,
    isEvent,
    isHandoff,
    explicit,
    startMs,
    endMs,
    maxDurationMs,
    disabled,
    instanceIds,
    stackControl,
    ...(multiMaxStacks !== undefined ? { multiMaxStacks } : {}),
    factControls,
    recipientId,
  };
}

// ---------------------------------------------------------------------------
// Global & per-actor timeline buff span projection
// ---------------------------------------------------------------------------

function globalKindCategory(kind: ProjectedGlobalBuffKind): ProjectedBuffCategory {
  if (kind === 'resonance') return 'resonance';
  if (kind === 'gleam') return 'gleam';
  return 'scene';
}

function findMatchedGrants(project: Project, instance: EffectInstance): TimelineBuildGrant[] {
  const owner = project.candidate.actors.find(actor => actor.id === instance.owner);
  if (!owner?.build) return [];
  const entityId = instance.content?.entity;
  const ruleId = instance.content?.rule ?? instance.effect;
  const modifierIds = new Set(instance.modifiers?.map(m => m.definition) ?? [ruleId]);
  return grantedBuildEffects(owner.build).filter(grant =>
    modifierIds.has(grant.effect.identity.id)
    || grant.effect.identity.id === ruleId
    || grant.effect.buff?.id === ruleId
    || (entityId && grant.entity.id === entityId && grant.effect.identity.id === instance.effect),
  );
}

export function buildStaticTeamFacts(actors: Project['candidate']['actors']): Record<string, boolean> {
  const elements = new Set<string>();
  let moonsignCount = 0;
  let hexereiCount = 0;
  for (const actor of actors) {
    const el = actor.build?.character.identity.element ?? actor.element;
    if (el) elements.add(el);
    if (actor.build && suppliesMoonsign(actor.build)) moonsignCount++;
    if (actor.build && isHexerei(actor.build)) hexereiCount++;
  }
  return {
    threeTeamElements: elements.size >= 3,
    firstMoonsign: moonsignCount >= 1,
    fullMoonsign: moonsignCount >= 2,
    hexereiSecretRite: hexereiCount >= 2,
  };
}

function evaluateStaticNumericInput(
  input: CalculationBinding | undefined,
  ownerId: string,
  project: Project,
): number | undefined {
  if (!input) return undefined;
  const actors = project.candidate.actors;
  const owner = actors.find(actor => actor.id === ownerId);
  if (input.kind === 'actor-state') {
    if (input.actor.role !== 'owner' || !owner?.build) return undefined;
    if (input.property === 'constellation') return owner.build.constellation;
    return input.property === 'ascension' ? owner.build.ascension : undefined;
  }
  if (input.kind === 'attribute' && input.actor.role === 'owner' && input.key.id === 'attribute.energyCapacity') return readActorEnergyCapacity(project, owner);
  if (input.kind === 'team-count') {
    const ownerElement = owner?.build?.character.identity.element ?? owner?.element;
    const relative = input.elements === 'owner';
    if (relative && !ownerElement) return undefined;
    const distinct = new Set<string>();
    let count = 0;
    for (const actor of actors) {
      if (input.excludeOwner && actor.id === ownerId) continue;
      const el = actor.build?.character.identity.element ?? actor.element;
      const self = relative && actor.id === ownerId;
      if (!self && !el) return undefined;
      const matches = relative ? self || el === ownerElement : el !== undefined && input.elements.includes(el);
      if (matches === (input.match === 'include')) {
        distinct.add(el ?? actor.id);
        count = input.distinctElements ? distinct.size : count + 1;
      }
      if (input.cap !== undefined && count >= input.cap) return input.cap;
    }
    return count;
  }
  if (input.kind === 'team-region') {
    let count = 0;
    for (const actor of actors) {
      if (input.excludeOwner && actor.id === ownerId) continue;
      const region = actor.build?.character.identity.region;
      if (region === undefined) return undefined;
      if ((region === input.region) !== (input.match === 'exclude')) count++;
    }
    return count;
  }
  return undefined;
}

/** Statically evaluate team/constellation/energy permanent predicates for timeline visibility filtering. */
function evaluateStaticPermanentPredicate(
  binding: CalculationBinding | undefined,
  bundle: CalculationBundle,
  ownerId: string,
  project: Project,
  teamFacts: Record<string, boolean>,
): boolean | undefined {
  if (!binding) return true;
  if (binding.kind === 'fact') {
    return binding.scope === 'team' && derivedTeamFactKeys.has(binding.key) ? teamFacts[binding.key] : undefined;
  }
  if (binding.kind !== 'formula') return undefined;
  const template = formulaTemplateOf(bundle, binding.formula);
  if (!template) return undefined;
  if (template.id === 'condition-group') {
    const terms = Object.values(binding.inputs).map(term =>
      evaluateStaticPermanentPredicate(term, bundle, ownerId, project, teamFacts),
    );
    return reduceConditionGroup(template.operator, template.negate, terms);
  }
  if ((template.id === 'threshold-condition' || template.id === 'quantity-condition') && template.threshold !== undefined) {
    const num = evaluateStaticNumericInput(binding.inputs[template.input], ownerId, project);
    return num === undefined ? undefined : compareNumericRelation(num, template.relation, template.threshold);
  }
  return undefined;
}

function collectGlobalGrantsByInstance(project: Project): Map<string, TimelineBuildGrant[]> {
  const map = new Map<string, TimelineBuildGrant[]>();
  const add = (ownerId: string, grant: TimelineBuildGrant) => {
    const ids = new Set([grant.effect.identity.id, ...(grant.effect.buff ? [grant.effect.buff.id] : [])]);
    for (const id of ids) {
      const key = `${ownerId}|${id}`;
      const list = map.get(key) ?? [];
      if (!list.includes(grant)) list.push(grant);
      map.set(key, list);
    }
  };
  const actors = project.candidate.actors;
  const resonances = grantedResonances(actors);
  if (resonances) {
    for (const g of resonances.grants) add(resonances.ownerId, g);
  }
  const polarField = grantedPolarFieldEffects(actors);
  if (polarField) {
    for (const g of polarField.grants) add(polarField.ownerId, g);
  }
  for (const [ownerId, grants] of grantedGleamEffects(actors)) {
    for (const g of grants) add(ownerId, g);
  }
  return map;
}

function isGlobalEffectInstance(project: Project, instance: EffectInstance): boolean {
  if (instance.globalKind) return true;
  const entityId = instance.content?.entity;
  return Boolean(
    project.sceneEffects?.some(entry => entry.definition.id === entityId || entry.definition.id === instance.definition),
  );
}

function isTargetDebuffInstance(instance: EffectInstance, matched?: TimelineBuildGrant): boolean {
  return instance.recipient === 'target'
    || matched?.effect.recipient.role === 'target'
    || instance.attribute.startsWith('target.')
    || Boolean(instance.modifiers?.some(mod => mod.attribute.startsWith('target.')));
}

function resolveInstanceScope(
  instance: EffectInstance,
  matchedList: readonly TimelineBuildGrant[] = [],
  buffEntry?: TimelineBuff,
): BuffRecipientScope {
  const matched = matchedList[0];
  if (isTargetDebuffInstance(instance, matched)) return 'target';
  if (isMixedOwnerAndTeammateFieldGrants(matchedList) && !buffEntry?.recipientId) return 'specific';
  if (matched) return classifyEffectRecipientScope(matched.effect, matched.entity.calculation.bundle);
  if (buffEntry?.recipientId) return 'specific';
  if (instance.recipient === 'team') return 'team';
  if (instance.recipient !== 'self' && instance.recipient !== instance.owner) return 'specific';
  return 'owner';
}

function resolveInstanceCategory(
  project: Project,
  instance: EffectInstance,
  matched?: TimelineBuildGrant,
): { category: ProjectedBuffCategory; effectRef?: DefinitionRef } {
  if (instance.globalKind) {
    if (instance.globalKind === 'field') {
      const isSuperconduct = instance.effect === 'reaction.superconduct.physical-resistance';
      return {
        category: 'scene',
        effectRef: {
          namespace: 'builtin',
          id: isSuperconduct ? 'reaction.superconduct.physical-resistance' : 'reaction.stellar-conduct.polar-field',
        },
      };
    }
    return {
      category: globalKindCategory(instance.globalKind),
      effectRef: { namespace: 'builtin', id: instance.content?.rule ?? instance.effect },
    };
  }
  if (matched) {
    const category: ProjectedBuffCategory = matched.entity.kind === 'weapon-definition'
      ? 'weapon'
      : matched.entity.kind === 'artifact-set-definition' || matched.set
        ? 'artifact'
        : 'character';
    return { category, effectRef: matched.effect.buff ?? matched.effect.identity };
  }
  const entityId = instance.content?.entity;
  const owner = project.candidate.actors.find(actor => actor.id === instance.owner);
  if (owner?.build && entityId) {
    if (owner.build.character.id === entityId) return { category: 'character' };
    if (owner.build.weapon?.id === entityId) return { category: 'weapon' };
    if (owner.build.sets.some(entry => entry.id === entityId)) return { category: 'artifact' };
  }
  if (project.sceneEffects?.some(entry => entry.definition.id === entityId || entry.definition.id === instance.definition)) {
    return { category: 'scene' };
  }
  return { category: instance.slot === 'weapon' ? 'weapon' : instance.slot === 'artifact' ? 'artifact' : 'character' };
}

function isGlobalInstanceCombatVisible(
  instance: EffectInstance,
  consumedConditionalTargets: ReadonlySet<string>,
): boolean {
  const toCanonical = (attr: string) =>
    attr === 'base-flat' || attr.startsWith('attribute.') || attr.startsWith('target.') ? attr : `attribute.${attr}`;
  const targets = instance.modifiers?.length
    ? instance.modifiers.map(m => toCanonical(m.attribute))
    : [toCanonical(instance.attribute)];
  return targets.some(target => isBuffModifierVisibleInView(target, 'timeline-combat', { consumedConditionalTargets }));
}

function readBuffStacks(resolved: ResolvedTimelineBuffCore | null, buffEntry?: TimelineBuff) {
  if (resolved?.stackControl) {
    const stored = buffEntry?.facts?.[resolved.stackControl.key];
    return {
      stacks: stored?.kind === 'quantity' ? stored.value : (resolved.stackControl.defaultValue ?? resolved.stackControl.max),
      maxStacks: resolved.stackControl.max,
    };
  }
  if (resolved?.multiMaxStacks !== undefined) {
    return {
      stacks: Math.min(resolved.multiMaxStacks, Math.max(1, buffEntry?.stacks ?? 1)),
      maxStacks: resolved.multiMaxStacks,
    };
  }
  return { stacks: undefined, maxStacks: undefined };
}

function compareEffectInstances(a: EffectInstance, b: EffectInstance): number {
  return (a.permanent ? 1 : 0) - (b.permanent ? 1 : 0)
    || a.startMs - b.startMs
    || a.endMs - b.endMs
    || a.id.localeCompare(b.id);
}

function resolveSpanTimingAndState(
  instance: EffectInstance,
  buffEntry: TimelineBuff | undefined,
  buffMeta: ResolvedTimelineBuffCore | null,
  revisionDisabledById: ReadonlyMap<string, boolean>,
  safeDurationMs: number,
) {
  const isConfirmedRecord = Boolean(buffEntry);
  const isPermanent = Boolean(instance.permanent && !buffEntry);
  const startMs = isPermanent ? 0 : clampTimelineMs(buffEntry ? buffEntry.startMs : instance.startMs);
  const endMs = isPermanent
    ? safeDurationMs
    : clampTimelineMs(buffEntry ? Math.max(startMs + 1, buffEntry.endMs) : instance.endMs);
  const revDisabled = revisionDisabledById.get(instance.id);
  const disabled = buffEntry
    ? Boolean(buffEntry.disabled || buffMeta?.disabled || revDisabled)
    : Boolean(revDisabled ?? instance.disabled);
  const { stacks, maxStacks } = readBuffStacks(buffMeta, buffEntry);
  return { isConfirmedRecord, isPermanent, startMs, endMs, disabled, stacks, maxStacks };
}

function mergeIntoExistingSpan(
  last: ProjectedBuffSpan,
  endMs: number,
  instance: EffectInstance,
  disabled: boolean,
): void {
  last.endMs = Math.max(last.endMs, endMs);
  if (!last.instanceIds.includes(instance.id)) {
    last.instanceIds.push(instance.id);
  }
  last.disabled = last.disabled && disabled;
  if (instance.unconfirmed) last.meta.unconfirmed = true;
  if (instance.requiresApplication) last.meta.requiresApplication = true;
}

function buildUnrepresentedMeta(
  buff: TimelineBuff,
  resolved: ResolvedTimelineBuffCore,
  supportsRecipient?: boolean,
): ProjectedBuffSpanMeta {
  const { stacks, maxStacks } = readBuffStacks(resolved, buff);
  return {
    isConfirmedRecord: true,
    ...(buff.parentId ? { parentId: buff.parentId } : {}),
    ...(supportsRecipient ? { supportsRecipient: true } : {}),
    ...(resolved.explicit ? { requiresApplication: true } : {}),
    ...(stacks !== undefined ? { stacks } : {}),
    ...(maxStacks !== undefined ? { maxStacks } : {}),
    effectRef: buff.buff,
  };
}

function buildBuffLookups(project: Project) {
  return {
    buffById: new Map((project.buffs ?? []).map(buff => [buff.id, buff])),
    timelineById: new Map(project.timeline.map(record => [record.id, record])),
    revisionDisabledById: new Map((project.effectRevisions ?? []).map(rev => [rev.instanceId, rev.disabled])),
    consumedConditionalTargets: collectTeamConsumedConditionalTargets(project.candidate.actors),
    staticTeamFacts: buildStaticTeamFacts(project.candidate.actors),
  };
}

function filterUnconditionalPermanentGrants(
  grants: readonly TimelineBuildGrant[],
  ownerId: string,
  project: Project,
  staticTeamFacts: Record<string, boolean>,
): TimelineBuildGrant[] {
  return grants.filter(
    grant => !isPermanentConditionalGrant(grant, ownerId)
      && evaluateStaticPermanentPredicate(
        grant.effect.predicate,
        grant.entity.calculation.bundle,
        ownerId,
        project,
        staticTeamFacts,
      ) !== false,
  );
}

/** Project label-free, row-free team-wide global buff spans (resonances, gleam, polar field, scene effects). */
export function projectGlobalBuffSpans(
  project: Project,
  instances: readonly EffectInstance[],
  durationMs: number,
  showPermanent = false,
): ProjectedBuffSpan[] {
  const safeDurationMs = clampTimelineMs(Math.max(1000, durationMs));
  const grouped = new Map<string, ProjectedBuffSpan[]>();
  const representedSources = new Set<string>();
  const {
    buffById,
    timelineById,
    revisionDisabledById,
    consumedConditionalTargets,
    staticTeamFacts,
  } = buildBuffLookups(project);
  const globalGrantsByKey = collectGlobalGrantsByInstance(project);

  const relevant = instances
    .filter(instance => {
      if (!isGlobalEffectInstance(project, instance)) return false;
      if (instance.permanent) {
        if (!showPermanent || instance.requiresApplication) return false;
        const modifierIds = instance.modifiers?.length
          ? instance.modifiers.map(m => m.definition)
          : [instance.content?.rule ?? instance.effect];
        const matchedGlobal = modifierIds.flatMap(id => globalGrantsByKey.get(`${instance.owner}|${id}`) ?? []);
        if (matchedGlobal.length > 0) {
          return filterUnconditionalPermanentGrants(matchedGlobal, instance.owner, project, staticTeamFacts)
            .some(grant => isGrantVisibleInView(grant, 'timeline-combat', consumedConditionalTargets));
        }
        return isGlobalInstanceCombatVisible(instance, consumedConditionalTargets);
      }
      const isConfirmed = Boolean(instance.action && buffById.has(instance.action));
      if ((instance.action && !isConfirmed && !timelineById.has(instance.action)) || instance.endMs <= instance.startMs) {
        return false;
      }
      return isConfirmed || isGlobalInstanceCombatVisible(instance, consumedConditionalTargets);
    })
    .sort(compareEffectInstances);

  for (const instance of relevant) {
    const buffEntry = instance.action ? buffById.get(instance.action) : undefined;
    const buffMeta = buffEntry ? resolveTimelineBuffCore(project, buffEntry) : null;
    if (buffEntry) representedSources.add(buffEntry.id);
    const globalKind: ProjectedGlobalBuffKind = buffMeta?.globalKind ?? instance.globalKind ?? 'scene';
    const cat = resolveInstanceCategory(project, instance);
    const scope: BuffRecipientScope = buffMeta ? buffMeta.scope : (isTargetDebuffInstance(instance) ? 'target' : 'team');
    const state = resolveSpanTimingAndState(instance, buffEntry, buffMeta, revisionDisabledById, safeDurationMs);
    const effectKey = buffEntry?.buff.id ?? cat.effectRef?.id ?? instance.effect;
    const key = buffEntry
      ? `buff|${buffEntry.id}`
      : [
        globalKind,
        effectKey,
        instance.globalLabel ?? '',
        scope,
        state.isPermanent ? 'perm' : (instance.action ?? `${state.startMs}-${state.endMs}`),
        state.disabled ? 'off' : 'on',
      ].join('|');

    const list = grouped.get(key) ?? [];
    const last = list[list.length - 1];
    if (
      last
      && (state.isPermanent || (!buffEntry && state.startMs <= last.endMs + 20) || (buffEntry && last.recordId === buffEntry.id))
    ) {
      mergeIntoExistingSpan(last, state.endMs, instance, state.disabled);
    } else {
      list.push({
        id: buffEntry ? `global::buff-${buffEntry.id}` : `global::${instance.id}`,
        instanceIds: [instance.id],
        ...(buffEntry ? { recordId: buffEntry.id } : {}),
        ownerId: buffEntry?.actorId ?? instance.owner,
        recipientId: scope === 'target' ? 'target' : 'team',
        scope,
        globalKind,
        category: cat.category,
        startMs: state.startMs,
        endMs: state.endMs,
        disabled: state.disabled,
        sourceInstance: instance,
        meta: {
          ...(buffEntry?.parentId ? { parentId: buffEntry.parentId } : {}),
          ...(state.isConfirmedRecord ? { isConfirmedRecord: true } : {}),
          ...(instance.unconfirmed ? { unconfirmed: true } : {}),
          ...(instance.requiresApplication ? { requiresApplication: true } : {}),
          ...(state.isPermanent ? { permanent: true } : {}),
          ...(state.stacks !== undefined ? { stacks: state.stacks } : {}),
          ...(state.maxStacks !== undefined ? { maxStacks: state.maxStacks } : {}),
          effectRef: buffEntry?.buff ?? cat.effectRef,
        },
      });
    }
    grouped.set(key, list);
  }

  for (const buff of project.buffs ?? []) {
    if (representedSources.has(buff.id)) continue;
    const resolved = resolveTimelineBuffCore(project, buff);
    if (!resolved?.globalKind) continue;
    grouped.set(`buff|${buff.id}`, [{
      id: `global::buff-${buff.id}`,
      instanceIds: resolved.instanceIds,
      recordId: buff.id,
      ownerId: buff.actorId,
      recipientId: resolved.scope === 'target' ? 'target' : 'team',
      scope: resolved.scope,
      globalKind: resolved.globalKind,
      category: globalKindCategory(resolved.globalKind),
      startMs: resolved.startMs,
      endMs: resolved.endMs,
      disabled: resolved.disabled,
      matchedGrant: resolved.grants[0],
      meta: buildUnrepresentedMeta(buff, resolved),
    }]);
  }
  return [...grouped.values()].flat();
}

function appendUnrepresentedActorSpans(
  project: Project,
  laneActorId: string,
  representedSources: ReadonlySet<string>,
  grouped: Map<string, ProjectedBuffSpan[]>,
  isOwnedLane: (ownerId: string) => boolean,
): void {
  for (const buff of project.buffs ?? []) {
    if (representedSources.has(buff.id)) continue;
    const resolved = resolveTimelineBuffCore(project, buff);
    if (resolved?.globalKind) continue;
    if (!resolved) {
      if ((buff.recipientId ?? buff.actorId) !== laneActorId) continue;
      const startMs = clampTimelineMs(buff.startMs);
      grouped.set(`buff|${buff.id}`, [{
        id: `${laneActorId}::buff-${buff.id}`,
        instanceIds: [],
        recordId: buff.id,
        ownerId: buff.actorId,
        recipientId: buff.recipientId ?? laneActorId,
        scope: buff.recipientId ? 'specific' : 'owner',
        category: 'character',
        startMs,
        endMs: clampTimelineMs(Math.max(startMs + 1, buff.endMs)),
        disabled: Boolean(buff.disabled),
        meta: {
          ...(buff.recipientId ? { supportsRecipient: true } : {}),
          ...(buff.parentId ? { parentId: buff.parentId } : {}),
          isConfirmedRecord: true,
          effectRef: buff.buff,
        },
      }]);
      continue;
    }

    const recipientLaneScope = resolved.supportsRecipient || Boolean(resolved.recipientId);
    const targetLaneId = recipientLaneScope ? (resolved.recipientId ?? buff.actorId) : buff.actorId;
    if (recipientLaneScope ? targetLaneId !== laneActorId : !isOwnedLane(buff.actorId)) continue;

    const firstGrant = resolved.grants[0];
    const category: ProjectedBuffCategory = firstGrant.entity.kind === 'weapon-definition'
      ? 'weapon'
      : firstGrant.entity.kind === 'artifact-set-definition' || firstGrant.set
        ? 'artifact'
        : 'character';
    const effectiveRecipientId = resolved.recipientId ?? laneActorId;
    grouped.set(`buff|${buff.id}`, [{
      id: `${laneActorId}::buff-${buff.id}`,
      instanceIds: resolved.instanceIds,
      recordId: buff.id,
      ownerId: buff.actorId,
      recipientId: effectiveRecipientId,
      scope: resolved.scope,
      category,
      startMs: resolved.startMs,
      endMs: resolved.endMs,
      disabled: resolved.disabled,
      matchedGrant: firstGrant,
      meta: buildUnrepresentedMeta(buff, resolved, resolved.supportsRecipient),
    }]);
  }
}

/** Project label-free, row-free character/equipment buff spans for one actor lane. */
export function projectActorBuffSpans(
  project: Project,
  instances: readonly EffectInstance[],
  laneActorId: string,
  options: { durationMs?: number; showPermanent?: boolean } = {},
): ProjectedBuffSpan[] {
  const showPermanent = Boolean(options.showPermanent);
  const safeDurationMs = clampTimelineMs(Math.max(1000, options.durationMs ?? 15000));
  const actorIds = new Set(project.candidate.actors.map(actor => actor.id));
  const firstActorId = project.candidate.actors[0]?.id;
  const laneIdentity = buildRecipientIdentity(project.candidate.actors.find(actor => actor.id === laneActorId)?.build);
  const {
    buffById,
    timelineById,
    revisionDisabledById,
    consumedConditionalTargets,
    staticTeamFacts,
  } = buildBuffLookups(project);
  const isOwnedLane = (ownerId: string) =>
    actorIds.has(ownerId) ? ownerId === laneActorId : Boolean(firstActorId && laneActorId === firstActorId);

  const relevant: {
    instance: EffectInstance;
    scope: BuffRecipientScope;
    isMixedField?: boolean;
    matched?: TimelineBuildGrant;
    buffEntry?: TimelineBuff;
  }[] = [];

  for (const instance of instances) {
    if (isGlobalEffectInstance(project, instance)) continue;
    const buffEntry = instance.action ? buffById.get(instance.action) : undefined;
    const ownerId = buffEntry?.actorId ?? instance.owner;
    const matchedList = findMatchedGrants(project, instance);

    if (instance.permanent) {
      if (!showPermanent || instance.requiresApplication || !matchedList.length) continue;
      const activeStatic = filterUnconditionalPermanentGrants(matchedList, ownerId, project, staticTeamFacts);
      if (
        !activeStatic.length
        || !activeStatic.some(grant => isGrantVisibleInView(grant, 'timeline-combat', consumedConditionalTargets))
      ) {
        continue;
      }
      const scope = resolveInstanceScope(instance, activeStatic, buffEntry);
      const matchesLane = scope === 'specific'
        ? effectRecipientMatches(activeStatic[0].effect.recipient, ownerId, laneActorId, laneIdentity) !== false
        : isOwnedLane(ownerId);
      if (!matchesLane) continue;
      relevant.push({ instance, scope, matched: activeStatic[0], buffEntry });
      continue;
    }

    if ((instance.action && !buffEntry && !timelineById.has(instance.action)) || instance.endMs <= instance.startMs) {
      continue;
    }
    const scope = resolveInstanceScope(instance, matchedList, buffEntry);
    const isMixedField = isMixedOwnerAndTeammateFieldGrants(matchedList);
    const recipientLaneScope = (!isMixedField && (scope === 'on-field' || scope === 'specific'))
      || Boolean(buffEntry?.recipientId);
    const targetLaneId = buffEntry?.recipientId ?? (actorIds.has(instance.recipient) ? instance.recipient : ownerId);
    if (recipientLaneScope ? targetLaneId !== laneActorId : !isOwnedLane(ownerId)) continue;
    relevant.push({ instance, scope, isMixedField, matched: matchedList[0], buffEntry });
  }

  relevant.sort((a, b) => compareEffectInstances(a.instance, b.instance));

  const representedSources = new Set<string>();
  const grouped = new Map<string, ProjectedBuffSpan[]>();
  for (const { instance, scope, isMixedField, matched, buffEntry } of relevant) {
    if (instance.action) representedSources.add(instance.action);
    const buffMeta = buffEntry ? resolveTimelineBuffCore(project, buffEntry) : null;
    const state = resolveSpanTimingAndState(instance, buffEntry, buffMeta, revisionDisabledById, safeDurationMs);
    const buffId = matched?.effect.buff?.id ?? instance.content?.rule ?? instance.effect;
    const key = buffEntry
      ? `buff|${buffEntry.id}`
      : [
        instance.owner,
        instance.slot,
        instance.content?.entity ?? instance.definition,
        buffId,
        scope,
        state.isPermanent ? 'perm' : 'evt',
        instance.disabled ? 'off' : 'on',
      ].join('|');
    const cat = resolveInstanceCategory(project, instance, matched);
    const sourceRecordId = buffEntry?.id
      ?? (!buffEntry && instance.action ? timelineById.get(instance.action)?.id : undefined);

    const list = grouped.get(key) ?? [];
    const last = list[list.length - 1];
    if (
      last
      && (state.isPermanent || (buffEntry && last.recordId === buffEntry.id) || (!buffEntry && state.startMs <= last.endMs + 20 && last.recordId === sourceRecordId))
    ) {
      mergeIntoExistingSpan(last, state.endMs, instance, state.disabled);
    } else {
      const explicitRecipientId = buffMeta?.recipientId ?? buffEntry?.recipientId;
      const effectiveRecipientId = explicitRecipientId ?? laneActorId;
      const supportsRecipient = Boolean(
        state.isConfirmedRecord
        && (buffMeta?.supportsRecipient ?? (!isMixedField && (scope === 'on-field' || scope === 'specific'))),
      );
      list.push({
        id: buffEntry ? `${laneActorId}::buff-${buffEntry.id}` : `${laneActorId}::${instance.id}`,
        instanceIds: [instance.id],
        recordId: sourceRecordId,
        ownerId: buffEntry?.actorId ?? instance.owner,
        recipientId: effectiveRecipientId,
        scope,
        category: cat.category,
        startMs: state.startMs,
        endMs: state.endMs,
        disabled: state.disabled,
        ...(matched ? { matchedGrant: matched } : {}),
        sourceInstance: instance,
        meta: {
          ...(buffEntry?.parentId ? { parentId: buffEntry.parentId } : {}),
          ...(state.isConfirmedRecord ? { isConfirmedRecord: true } : {}),
          ...(supportsRecipient ? { supportsRecipient: true } : {}),
          ...(instance.unconfirmed ? { unconfirmed: true } : {}),
          ...(instance.requiresApplication ? { requiresApplication: true } : {}),
          ...(state.isPermanent ? { permanent: true } : {}),
          ...(state.stacks !== undefined ? { stacks: state.stacks } : {}),
          ...(state.maxStacks !== undefined ? { maxStacks: state.maxStacks } : {}),
          effectRef: cat.effectRef ?? buffEntry?.buff,
        },
      });
    }
    grouped.set(key, list);
  }

  appendUnrepresentedActorSpans(project, laneActorId, representedSources, grouped, isOwnedLane);
  return [...grouped.values()].flat();
}
