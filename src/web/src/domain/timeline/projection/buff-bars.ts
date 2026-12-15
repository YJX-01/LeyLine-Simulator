import {
  buildRecipientIdentity,
  collectTeamConsumedConditionalTargets,
  compareNumericRelation,
  derivedTeamFactKeys,
  effectRecipientMatches,
  formulaTemplateOf,
  grantedBuildEffects,
  grantedGleamEffects,
  grantedPolarFieldEffects,
  grantedResonances,
  isGrantVisibleInView,
  isHexerei,
  reduceConditionGroup,
  suppliesMoonsign,
} from '@leyline/engine';
import {
  definitionKey,
  isBuffModifierVisibleInView,
  type CalculationBinding,
  type CalculationBundle,
  type DefinitionRef,
  type EffectInstance,
  type Element,
  type Project,
} from '@leyline/schema';
export { collectCapturedEffectInstancesByActor } from './buff-capture';
import {
  resolveBuffRecipientScope,
  type BuffRecipientScope,
} from '../../calculator';
import { isPermanentConditionalGrant, resolveBuildBuffDisplayName } from '../actions/timeline-quick-options';
import { clampTimeMs } from '../actions/timeline-scale';
import { resolveTimelineBuff } from '../editing/buff-edit';
import { stripSeparatorDot } from '../nle/layers';

export type ProjectedBuffScope = BuffRecipientScope;
export type ProjectedGlobalBuffKind = 'resonance' | 'gleam' | 'scene' | 'field';

export interface ProjectedBuffBar {
  id: string;
  laneId: string;
  instanceId: string;
  instanceIds: string[];
  recordId?: string;
  parentId?: string;
  isConfirmedRecord?: boolean;
  supportsRecipient?: boolean;
  ownerId: string;
  ownerName: string;
  ownerElement?: Element;
  recipientId: string;
  recipientName?: string;
  scope: ProjectedBuffScope;
  globalKind?: ProjectedGlobalBuffKind;
  globalLabel?: string;
  label: string;
  category: 'character' | 'weapon' | 'artifact' | 'scene' | 'resonance' | 'gleam';
  startMs: number;
  endMs: number;
  row: number;
  active: boolean;
  disabled: boolean;
  unconfirmed: boolean;
  requiresApplication: boolean;
  snapshot: boolean;
  permanent?: boolean;
  stacks?: number;
  maxStacks?: number;
  remainingMs?: number;
  effectRef?: DefinitionRef;
}

export interface MergeBuffInstancesOptions {
  durationMs?: number;
  showPermanent?: boolean;
}

function findMatchedGrants(project: Project, instance: EffectInstance) {
  const owner = project.candidate.actors.find(actor => actor.id === instance.owner);
  if (!owner?.build) return [];
  const entityId = instance.content?.entity;
  const ruleId = instance.content?.rule ?? instance.effect;
  const modifierIds = new Set(instance.modifiers?.map(m => m.definition) ?? [ruleId]);
  const grants = grantedBuildEffects(owner.build);
  return grants.filter(grant =>
    modifierIds.has(grant.effect.identity.id)
    || grant.effect.identity.id === ruleId
    || grant.effect.buff?.id === ruleId
    || (entityId && grant.entity.id === entityId && grant.effect.identity.id === instance.effect),
  );
}

function buildStaticTeamFacts(actors: Project['candidate']['actors']): Record<string, boolean> {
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
  actors: Project['candidate']['actors'],
): number | undefined {
  if (!input) return undefined;
  const owner = actors.find(actor => actor.id === ownerId);
  if (input.kind === 'actor-state') {
    if (input.actor.role !== 'owner' || !owner?.build) return undefined;
    if (input.property === 'constellation') return owner.build.constellation;
    if (input.property === 'ascension') return owner.build.ascension;
    return undefined;
  }
  if (input.kind === 'attribute' && input.actor.role === 'owner' && input.key.id === 'attribute.energyCapacity') {
    const burst = owner?.build?.character.talents.find(talent => talent.category === 'burst');
    const capacity = burst?.energyCapacity;
    if (capacity === 0) return 0;
    if (capacity) {
      return burst?.parameters.find(parameter => parameter.id === capacity.parameter)?.values[0];
    }
    return undefined;
  }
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
      const matches = input.elements === 'owner'
        ? self || el === ownerElement
        : el !== undefined && input.elements.includes(el);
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

/**
 * Evaluate static team-composition / build-rank predicates for permanent timeline bars.
 * Returns `false` only when the current team/build definitively fails the static premise;
 * runtime-dependent predicates return `undefined` (and are handled by `isPermanentConditionalGrant`).
 */
function evaluateStaticPermanentPredicate(
  binding: CalculationBinding | undefined,
  bundle: CalculationBundle,
  ownerId: string,
  actors: Project['candidate']['actors'],
  teamFacts: Record<string, boolean>,
): boolean | undefined {
  if (!binding) return true;
  if (binding.kind === 'fact') {
    if (binding.scope === 'team' && derivedTeamFactKeys.has(binding.key)) {
      return teamFacts[binding.key];
    }
    return undefined;
  }
  if (binding.kind !== 'formula') return undefined;
  const template = formulaTemplateOf(bundle, binding.formula);
  if (!template) return undefined;
  if (template.id === 'condition-group') {
    const results = Object.values(binding.inputs).map(term =>
      evaluateStaticPermanentPredicate(term, bundle, ownerId, actors, teamFacts),
    );
    return reduceConditionGroup(template.operator, template.negate, results);
  }
  if ((template.id === 'threshold-condition' || template.id === 'quantity-condition') && template.threshold !== undefined) {
    const num = evaluateStaticNumericInput(binding.inputs[template.input], ownerId, actors);
    return num === undefined ? undefined : compareNumericRelation(num, template.relation, template.threshold);
  }
  return undefined;
}

function collectGlobalGrantsByInstance(
  project: Project,
): Map<string, ReturnType<typeof grantedBuildEffects>[number][]> {
  const map = new Map<string, ReturnType<typeof grantedBuildEffects>[number][]>();
  const add = (ownerId: string, grant: ReturnType<typeof grantedBuildEffects>[number]) => {
    const keys = new Set<string>([
      `${ownerId}|${grant.effect.identity.id}`,
      ...(grant.effect.buff ? [`${ownerId}|${grant.effect.buff.id}`] : []),
    ]);
    for (const key of keys) {
      const list = map.get(key) ?? [];
      if (!list.includes(grant)) list.push(grant);
      map.set(key, list);
    }
  };
  const actors = project.candidate.actors;
  const resonances = grantedResonances(actors);
  if (resonances) {
    for (const grant of resonances.grants) add(resonances.ownerId, grant);
  }
  const polarField = grantedPolarFieldEffects(actors);
  if (polarField) {
    for (const grant of polarField.grants) add(polarField.ownerId, grant);
  }
  for (const [ownerId, grants] of grantedGleamEffects(actors)) {
    for (const grant of grants) add(ownerId, grant);
  }
  return map;
}

function isGlobalEffectInstance(project: Project, instance: EffectInstance): boolean {
  if (instance.globalKind) return true;
  const entityId = instance.content?.entity;
  return Boolean(
    project.sceneEffects?.some(
      entry => entry.definition.id === entityId || entry.definition.id === instance.definition,
    ),
  );
}

function resolveEffectCategory(
  project: Project,
  instance: EffectInstance,
  matched?: ReturnType<typeof grantedBuildEffects>[number],
): {
  category: ProjectedBuffBar['category'];
  label: string;
  ownerName: string;
  ownerElement?: Element;
  effectRef?: DefinitionRef;
} {
  const owner = project.candidate.actors.find(actor => actor.id === instance.owner);
  const ownerName = owner?.name ?? owner?.build?.character.identity.name ?? instance.owner;
  const ownerElement = owner?.build?.character.identity.element ?? owner?.element;
  const entityId = instance.content?.entity;

  if (instance.globalKind === 'resonance') {
    const label = stripSeparatorDot(instance.globalLabel || instance.effect);
    return { category: 'resonance', label, ownerName: '元素共鸣', effectRef: { namespace: 'builtin', id: instance.content?.rule ?? instance.effect } };
  }
  if (instance.globalKind === 'gleam') {
    const label = stripSeparatorDot(instance.globalLabel || instance.effect);
    return { category: 'gleam', label, ownerName: '月兆满辉', effectRef: { namespace: 'builtin', id: instance.content?.rule ?? instance.effect } };
  }
  if (instance.globalKind === 'field') {
    const label = stripSeparatorDot(instance.globalLabel || '极星辉域');
    const isSuperconduct = instance.effect === 'reaction.superconduct.physical-resistance';
    return {
      category: 'scene',
      label,
      ownerName: isSuperconduct ? '超导' : '星超导',
      effectRef: { namespace: 'builtin', id: isSuperconduct ? 'reaction.superconduct.physical-resistance' : 'reaction.stellar-conduct.polar-field' },
    };
  }
  if (instance.globalKind === 'scene') {
    const label = stripSeparatorDot(instance.globalLabel || instance.effect);
    return { category: 'scene', label, ownerName: '场景效果', effectRef: { namespace: 'builtin', id: instance.content?.rule ?? instance.effect } };
  }

  if (owner?.build) {
    if (matched) {
      const info = resolveBuildBuffDisplayName(matched, ownerName);
      return {
        category: info.originKind === 'set' ? 'artifact' : info.originKind,
        label: stripSeparatorDot(info.label),
        ownerName,
        ownerElement,
        effectRef: matched.effect.buff ?? matched.effect.identity,
      };
    }
    if (entityId) {
      if (owner.build.character.id === entityId) {
        return { category: 'character', label: `${ownerName} 增益`, ownerName, ownerElement };
      }
      if (owner.build.weapon?.id === entityId) {
        return { category: 'weapon', label: stripSeparatorDot(owner.build.weapon.name), ownerName, ownerElement };
      }
      const set = owner.build.sets.find(entry => entry.id === entityId);
      if (set) {
        return { category: 'artifact', label: stripSeparatorDot(set.name), ownerName, ownerElement };
      }
    }
  }
  const scene = project.sceneEffects?.find(entry => entry.definition.id === entityId || entry.definition.id === instance.definition);
  if (scene) return { category: 'scene', label: stripSeparatorDot(scene.definition.name), ownerName: '场景效果' };
  return {
    category: instance.slot === 'weapon' ? 'weapon' : instance.slot === 'artifact' ? 'artifact' : 'character',
    label: stripSeparatorDot(instance.effect),
    ownerName,
    ownerElement,
  };
}

function isTargetDebuffInstance(
  instance: EffectInstance,
  matched?: ReturnType<typeof grantedBuildEffects>[number],
): boolean {
  if (instance.recipient === 'target') return true;
  if (matched?.effect.recipient.role === 'target') return true;
  if (instance.attribute.startsWith('target.')) return true;
  return Boolean(instance.modifiers?.some(mod => mod.attribute.startsWith('target.')));
}

function isMixedOwnerAndTeammateFieldGrants(
  matchedList: readonly ReturnType<typeof grantedBuildEffects>[number][],
): boolean {
  return matchedList.some(grant => grant.effect.recipient.role === 'owner')
    && matchedList.some(grant => {
      const r = grant.effect.recipient;
      return r.role === 'team' && Boolean(r.excludeOwner)
        && !r.elements?.length && !r.weaponTypes?.length && !r.moonsign && !r.hexerei;
    });
}

function resolveInstanceScope(
  instance: EffectInstance,
  matchedList: readonly ReturnType<typeof grantedBuildEffects>[number][] = [],
  buffEntry?: NonNullable<Project['buffs']>[number],
): ProjectedBuffScope {
  const matched = matchedList[0];
  if (isTargetDebuffInstance(instance, matched)) return 'target';
  if (isMixedOwnerAndTeammateFieldGrants(matchedList) && !buffEntry?.recipientId) return 'specific';
  if (matched) return resolveBuffRecipientScope(matched.effect, matched.entity.calculation.bundle);
  if (buffEntry?.recipientId) return 'specific';
  if (instance.recipient === 'team') return 'team';
  if (instance.recipient !== 'self' && instance.recipient !== instance.owner) return 'specific';
  return 'owner';
}

function packBuffBarRows(bars: ProjectedBuffBar[]): { bars: ProjectedBuffBar[]; rowCount: number } {
  const timed = bars
    .filter(bar => !bar.permanent)
    .sort((a, b) => a.startMs - b.startMs || b.endMs - a.endMs || a.label.localeCompare(b.label));
  const permanent = bars
    .filter(bar => bar.permanent)
    .sort((a, b) => a.category.localeCompare(b.category) || a.label.localeCompare(b.label));

  const rowEnds: number[] = [];
  const preferredRowByBuffKey = new Map<string, number>();

  for (const bar of timed) {
    const buffKey = `${bar.ownerId}|${bar.recipientId}|${bar.effectRef ? definitionKey(bar.effectRef) : bar.label}`;
    const preferred = preferredRowByBuffKey.get(buffKey);
    let row = -1;
    if (preferred !== undefined && rowEnds[preferred] <= bar.startMs) {
      row = preferred;
    } else {
      row = rowEnds.findIndex(end => end <= bar.startMs);
    }
    if (row === -1) {
      row = rowEnds.length;
      rowEnds.push(bar.endMs);
    } else {
      rowEnds[row] = bar.endMs;
    }
    bar.row = row;
    preferredRowByBuffKey.set(buffKey, row);
  }

  let nextPermanentRow = rowEnds.length;
  for (const bar of permanent) {
    bar.row = nextPermanentRow++;
  }

  return {
    bars: [...timed, ...permanent],
    rowCount: Math.max(1, nextPermanentRow),
  };
}

function toCanonicalTargetId(attribute: string): string {
  if (attribute === 'base-flat' || attribute.startsWith('attribute.') || attribute.startsWith('target.')) {
    return attribute;
  }
  return `attribute.${attribute}`;
}

function isGlobalInstanceCombatVisible(
  instance: EffectInstance,
  consumedConditionalTargets: ReadonlySet<string>,
): boolean {
  const targets = instance.modifiers?.length
    ? instance.modifiers.map(modifier => toCanonicalTargetId(modifier.attribute))
    : [toCanonicalTargetId(instance.attribute)];
  return targets.some(target =>
    isBuffModifierVisibleInView(target, 'timeline-combat', { consumedConditionalTargets }),
  );
}

/**
 * Projects team-wide global effects (resonances, moonsign gleam, scene effects)
 * onto the top-level Global Buffs lane.
 */
export function projectGlobalBuffBars(
  project: Project,
  instances: readonly EffectInstance[],
  capturedAnyInstances: ReadonlySet<string>,
  durationMs: number,
  showPermanent = false,
): { bars: ProjectedBuffBar[]; rowCount: number } {
  const safeDurationMs = clampTimeMs(Math.max(1000, durationMs));
  const grouped = new Map<string, ProjectedBuffBar[]>();
  const projectBuffById = new Map((project.buffs ?? []).map(buff => [buff.id, buff]));
  const timelineIdSet = new Set(project.timeline.map(record => record.id));
  const revisionDisabledById = new Map((project.effectRevisions ?? []).map(rev => [rev.instanceId, rev.disabled]));
  const representedSources = new Set<string>();
  const consumedConditionalTargets = collectTeamConsumedConditionalTargets(project.candidate.actors);
  const globalGrantsByKey = collectGlobalGrantsByInstance(project);
  const staticTeamFacts = buildStaticTeamFacts(project.candidate.actors);

  const relevant = instances
    .filter(instance => {
      if (!isGlobalEffectInstance(project, instance)) return false;
      const isConfirmed = Boolean(instance.action && projectBuffById.has(instance.action));
      if (instance.permanent) {
        if (!showPermanent || instance.requiresApplication) return false;
        if (!isConfirmed) {
          const ruleId = instance.content?.rule ?? instance.effect;
          const modifierIds = instance.modifiers?.length
            ? instance.modifiers.map(modifier => modifier.definition)
            : [ruleId];
          const matchedGlobal = modifierIds.flatMap(id => globalGrantsByKey.get(`${instance.owner}|${id}`) ?? []);
          if (matchedGlobal.length) {
            const activeStatic = matchedGlobal.filter(grant =>
              !isPermanentConditionalGrant(grant, instance.owner)
              && evaluateStaticPermanentPredicate(
                grant.effect.predicate,
                grant.entity.calculation.bundle,
                instance.owner,
                project.candidate.actors,
                staticTeamFacts,
              ) !== false,
            );
            if (!activeStatic.length) return false;
          }
        }
        return isConfirmed || isGlobalInstanceCombatVisible(instance, consumedConditionalTargets);
      }
      if (instance.action && !isConfirmed && !timelineIdSet.has(instance.action)) return false;
      if (instance.endMs <= instance.startMs) return false;
      return isConfirmed || isGlobalInstanceCombatVisible(instance, consumedConditionalTargets);
    })
    .sort((a, b) =>
      (a.permanent ? 1 : 0) - (b.permanent ? 1 : 0)
      || a.startMs - b.startMs
      || a.endMs - b.endMs
      || a.id.localeCompare(b.id),
    );

  for (const instance of relevant) {
    const buffEntry = instance.action ? projectBuffById.get(instance.action) : undefined;
    const buffMeta = buffEntry ? resolveTimelineBuff(project, buffEntry) : null;
    if (buffEntry) representedSources.add(buffEntry.id);
    const isConfirmedRecord = Boolean(buffEntry);
    const globalKind: ProjectedGlobalBuffKind = buffMeta?.globalKind ?? instance.globalKind ?? 'scene';
    const info = resolveEffectCategory(project, instance);
    const scope: ProjectedBuffScope = buffMeta ? buffMeta.scope : (isTargetDebuffInstance(instance) ? 'target' : 'team');
    const isPermanent = !isConfirmedRecord && Boolean(instance.permanent);
    const startMs = isPermanent ? 0 : clampTimeMs(buffEntry ? buffEntry.startMs : instance.startMs);
    const endMs = isPermanent ? safeDurationMs : clampTimeMs(buffEntry ? Math.max(startMs + 1, buffEntry.endMs) : instance.endMs);
    const revDisabled = revisionDisabledById.get(instance.id);
    const disabled = buffEntry
      ? Boolean(buffEntry.disabled || buffMeta?.disabled || revDisabled)
      : Boolean(revDisabled ?? instance.disabled);
    const unconfirmed = Boolean(instance.unconfirmed);
    const requiresApplication = Boolean(instance.requiresApplication);
    const hasSnapshot = false;
    let stacks: number | undefined;
    let maxStacks: number | undefined;
    if (buffMeta?.stackControl) {
      maxStacks = buffMeta.stackControl.max;
      const stored = buffEntry?.facts?.[buffMeta.stackControl.key];
      stacks = stored?.kind === 'quantity'
        ? stored.value
        : (buffMeta.stackControl.defaultValue ?? maxStacks);
    }
    const key = buffEntry
      ? `buff|${buffEntry.id}`
      : [
        globalKind,
        info.label,
        scope,
        isPermanent ? 'perm' : (instance.action ?? `${startMs}-${endMs}`),
        disabled ? 'off' : 'on',
      ].join('|');

    const list = grouped.get(key) ?? [];
    const last = list[list.length - 1];
    if (last && (isPermanent || (!buffEntry && startMs <= last.endMs + 20) || (buffEntry && last.recordId === buffEntry.id))) {
      last.endMs = Math.max(last.endMs, endMs);
      if (!last.instanceIds.includes(instance.id)) last.instanceIds.push(instance.id);
      last.disabled = last.disabled && disabled;
      last.unconfirmed = last.unconfirmed || unconfirmed;
      last.requiresApplication = last.requiresApplication || requiresApplication;
      last.active = !last.disabled && !last.unconfirmed;
      last.snapshot = last.snapshot || hasSnapshot;
      last.remainingMs = last.endMs - last.startMs;
    } else {
      list.push({
        id: buffEntry ? `global::buff-${buffEntry.id}` : `global::${instance.id}`,
        laneId: 'global',
        instanceId: instance.id,
        instanceIds: [instance.id],
        ...(buffEntry ? { recordId: buffEntry.id } : {}),
        ...(buffEntry?.parentId ? { parentId: buffEntry.parentId } : {}),
        isConfirmedRecord,
        ownerId: buffEntry?.actorId ?? instance.owner,
        ownerName: info.ownerName,
        recipientId: scope === 'target' ? 'target' : 'team',
        scope,
        globalKind,
        globalLabel: buffMeta?.globalLabel ?? instance.globalLabel ?? info.label,
        label: buffMeta?.globalLabel ?? info.label,
        category: info.category,
        startMs,
        endMs,
        row: 0,
        active: !disabled && !unconfirmed,
        disabled,
        unconfirmed,
        requiresApplication,
        snapshot: hasSnapshot,
        ...(isPermanent ? { permanent: true } : {}),
        ...(stacks !== undefined ? { stacks } : {}),
        ...(maxStacks !== undefined ? { maxStacks } : {}),
        remainingMs: endMs - startMs,
        effectRef: buffEntry?.buff ?? info.effectRef,
      });
    }
    grouped.set(key, list);
  }

  // Project confirmed global project.buffs entries (including before evaluation finishes or while disabled).
  for (const buff of project.buffs ?? []) {
    if (representedSources.has(buff.id)) continue;
    const resolved = resolveTimelineBuff(project, buff);
    if (!resolved?.globalKind) continue;
    const storedStack = resolved.stackControl ? buff.facts?.[resolved.stackControl.key] : undefined;
    const stacks = resolved.stackControl
      ? (storedStack?.kind === 'quantity' ? storedStack.value : (resolved.stackControl.defaultValue ?? resolved.stackControl.max))
      : undefined;
    const hasSnapshot = false;
    const category: ProjectedBuffBar['category'] = resolved.globalKind === 'resonance'
      ? 'resonance'
      : resolved.globalKind === 'gleam'
        ? 'gleam'
        : 'scene';
    const ownerName = resolved.globalKind === 'resonance'
      ? '元素共鸣'
      : resolved.globalKind === 'gleam'
        ? '月兆满辉'
        : resolved.globalKind === 'field'
          ? '星超导'
          : '场景效果';
    const label = stripSeparatorDot(resolved.globalLabel ?? buff.buff.id);
    grouped.set(`buff|${buff.id}`, [{
      id: `global::buff-${buff.id}`,
      laneId: 'global',
      instanceId: resolved.instanceIds[0] ?? `buff-${buff.id}`,
      instanceIds: resolved.instanceIds,
      recordId: buff.id,
      ...(buff.parentId ? { parentId: buff.parentId } : {}),
      isConfirmedRecord: true,
      ownerId: resolved.ownerId,
      ownerName,
      recipientId: resolved.scope === 'target' ? 'target' : 'team',
      scope: resolved.scope,
      globalKind: resolved.globalKind,
      globalLabel: label,
      label,
      category,
      startMs: resolved.startMs,
      endMs: resolved.endMs,
      row: 0,
      active: !resolved.disabled,
      disabled: resolved.disabled,
      unconfirmed: false,
      requiresApplication: resolved.explicit,
      snapshot: hasSnapshot,
      ...(stacks !== undefined ? { stacks } : {}),
      ...(resolved.stackControl ? { maxStacks: resolved.stackControl.max } : {}),
      remainingMs: resolved.endMs - resolved.startMs,
      effectRef: resolved.ref,
    }]);
  }

  return packBuffBarRows([...grouped.values()].flat());
}

/**
 * Projects character/equipment buffs according to the unified timeline rule:
 * - `owner`, `team`, and single-actor `target` debuffs project onto their provider (`ownerId`) lane.
 * - `on-field` and `specific` buffs project directly onto their explicit recipient (`recipientId`) lane.
 * - Global effects (resonances, gleam, scenes) are excluded here and rendered in the top Global Buffs lane.
 * - Permanent unconditional effects are included as full-span bars only when `showPermanent` is true.
 */
export function mergeBuffInstances(
  project: Project,
  instances: readonly EffectInstance[],
  laneActorId: string,
  capturedInstances: ReadonlySet<string>,
  capturedAnyInstances: ReadonlySet<string> = capturedInstances,
  options: MergeBuffInstancesOptions = {},
): { bars: ProjectedBuffBar[]; rowCount: number } {
  const showPermanent = Boolean(options.showPermanent);
  const safeDurationMs = clampTimeMs(Math.max(1000, options.durationMs ?? 15000));
  const actorIds = new Set(project.candidate.actors.map(actor => actor.id));
  const firstActorId = project.candidate.actors[0]?.id;
  const laneActor = project.candidate.actors.find(actor => actor.id === laneActorId);
  const laneIdentity = buildRecipientIdentity(laneActor?.build);
  const timelineById = new Map(project.timeline.map(entry => [entry.id, entry]));
  const buffById = new Map((project.buffs ?? []).map(entry => [entry.id, entry]));
  const consumedConditionalTargets = collectTeamConsumedConditionalTargets(project.candidate.actors);

  const isOwnedLane = (ownerId: string): boolean => {
    if (actorIds.has(ownerId)) return ownerId === laneActorId;
    return Boolean(firstActorId && laneActorId === firstActorId);
  };

  const actorNameOf = (id: string | undefined): string | undefined => {
    if (!id) return undefined;
    const actor = project.candidate.actors.find(entry => entry.id === id);
    return actor?.name ?? actor?.build?.character.identity.name ?? id;
  };

  const staticTeamFacts = buildStaticTeamFacts(project.candidate.actors);
  const stateKeysByActor = new Map<string, Set<string>>();
  for (const state of project.actionStates ?? []) {
    const smKey = definitionKey(state.actions.calculation.stateMachine);
    const sm = state.actions.calculation.bundle.stateMachines.find(entry => definitionKey(entry.identity) === smKey);
    stateKeysByActor.set(state.actorId, new Set((sm?.states ?? []).map(item => item.key)));
  }
  const revisionDisabledById = new Map((project.effectRevisions ?? []).map(rev => [rev.instanceId, rev.disabled]));
  const relevant: {
    instance: EffectInstance;
    scope: ProjectedBuffScope;
    isMixedField?: boolean;
    matched?: ReturnType<typeof grantedBuildEffects>[number];
    buffEntry?: NonNullable<Project['buffs']>[number];
  }[] = [];

  for (const instance of instances) {
    if (isGlobalEffectInstance(project, instance)) continue;
    const buffEntry = instance.action ? buffById.get(instance.action) : undefined;
    const ownerId = buffEntry?.actorId ?? instance.owner;
    const matchedList = findMatchedGrants(project, instance);
    const matched = matchedList[0];

    if (instance.permanent) {
      if (!showPermanent || instance.requiresApplication || !matched) continue;
      const ownerStateKeys = stateKeysByActor.get(ownerId);
      const activeStatic = matchedList.filter(grant => {
        const isStateDrivenPassive = !grant.effect.predicate
          && grant.effect.application !== 'explicit'
          && !grant.effect.windowFact
          && Boolean(ownerStateKeys?.size);
        return (!isPermanentConditionalGrant(grant, ownerId) || isStateDrivenPassive)
          && evaluateStaticPermanentPredicate(
            grant.effect.predicate,
            grant.entity.calculation.bundle,
            ownerId,
            project.candidate.actors,
            staticTeamFacts,
          ) !== false;
      });
      if (!activeStatic.length) continue;
      if (!activeStatic.some(grant => isGrantVisibleInView(grant, 'timeline-combat', consumedConditionalTargets))) continue;
      const primaryStatic = activeStatic[0];
      const scope = resolveInstanceScope(instance, activeStatic, buffEntry);
      if (scope === 'specific') {
        const matchesLane = effectRecipientMatches(
          primaryStatic.effect.recipient,
          ownerId,
          laneActorId,
          laneIdentity,
        );
        if (matchesLane === false) continue;
      } else if (!isOwnedLane(ownerId)) {
        continue;
      }
      relevant.push({ instance, scope, matched: primaryStatic, buffEntry });
      continue;
    }

    if (instance.action && !buffEntry && !timelineById.has(instance.action)) continue;
    if (instance.endMs <= instance.startMs) continue;
    const scope = resolveInstanceScope(instance, matchedList, buffEntry);
    const isMixedField = isMixedOwnerAndTeammateFieldGrants(matchedList);
    const recipientLaneScope = (!isMixedField && (scope === 'on-field' || scope === 'specific')) || Boolean(buffEntry?.recipientId);
    if (recipientLaneScope) {
      const targetActorId = buffEntry?.recipientId
        ?? (actorIds.has(instance.recipient) ? instance.recipient : ownerId);
      if (targetActorId !== laneActorId) continue;
    } else if (!isOwnedLane(ownerId)) {
      continue;
    }
    relevant.push({ instance, scope, isMixedField, matched, buffEntry });
  }

  relevant.sort((a, b) =>
    (a.instance.permanent ? 1 : 0) - (b.instance.permanent ? 1 : 0)
    || a.instance.startMs - b.instance.startMs
    || a.instance.endMs - b.instance.endMs
    || a.instance.id.localeCompare(b.instance.id),
  );

  const representedSources = new Set<string>();
  const grouped = new Map<string, ProjectedBuffBar[]>();
  for (const { instance, scope, isMixedField, matched, buffEntry } of relevant) {
    if (instance.action) representedSources.add(instance.action);
    const isPermanent = Boolean(instance.permanent && !buffEntry);
    const buffId = matched?.effect.buff?.id ?? instance.content?.rule ?? instance.effect;
    const key = buffEntry
      ? `buff|${buffEntry.id}`
      : [
          instance.owner,
          instance.slot,
          instance.content?.entity ?? instance.definition,
          buffId,
          scope,
          isPermanent ? 'perm' : 'evt',
          instance.disabled ? 'off' : 'on',
        ].join('|');
    const info = resolveEffectCategory(project, instance, matched);
    const startMs = isPermanent ? 0 : clampTimeMs(buffEntry ? buffEntry.startMs : instance.startMs);
    const endMs = isPermanent ? safeDurationMs : clampTimeMs(buffEntry ? Math.max(startMs + 1, buffEntry.endMs) : instance.endMs);
    const sourceRecord = !buffEntry && instance.action ? timelineById.get(instance.action) : undefined;
    const sourceRecordId = buffEntry?.id ?? sourceRecord?.id;
    const isConfirmedRecord = Boolean(buffEntry);
    const buffMeta = buffEntry ? resolveTimelineBuff(project, buffEntry) : null;
    const hasSnapshot = false;
    const revDisabled = revisionDisabledById.get(instance.id);
    const disabled = buffEntry
      ? Boolean(buffEntry.disabled || buffMeta?.disabled || revDisabled)
      : Boolean(revDisabled ?? instance.disabled);
    const unconfirmed = Boolean(instance.unconfirmed);
    const requiresApplication = Boolean(instance.requiresApplication);

    let stacks: number | undefined;
    let maxStacks: number | undefined;
    if (buffMeta?.stackControl) {
      maxStacks = buffMeta.stackControl.max;
      const stored = buffEntry?.facts?.[buffMeta.stackControl.key];
      stacks = stored?.kind === 'quantity'
        ? stored.value
        : (buffMeta.stackControl.defaultValue ?? maxStacks);
    }

    const list = grouped.get(key) ?? [];
    const last = list[list.length - 1];
    if (last && (isPermanent || (startMs <= last.endMs + 20 && last.recordId === sourceRecordId))) {
      last.endMs = Math.max(last.endMs, endMs);
      if (!last.instanceIds.includes(instance.id)) last.instanceIds.push(instance.id);
      last.disabled = last.disabled && disabled;
      last.unconfirmed = last.unconfirmed || unconfirmed;
      last.requiresApplication = last.requiresApplication || requiresApplication;
      last.active = !last.disabled && !last.unconfirmed;
      last.snapshot = last.snapshot || hasSnapshot;
      last.remainingMs = last.endMs - last.startMs;
    } else {
      const explicitRecipientId = buffMeta?.recipientId ?? buffEntry?.recipientId;
      const effectiveRecipientId = explicitRecipientId ?? laneActorId;
      const supportsRecipient = Boolean(
        isConfirmedRecord && (buffMeta?.supportsRecipient ?? (!isMixedField && (scope === 'on-field' || scope === 'specific'))),
      );
      list.push({
        id: buffEntry ? `${laneActorId}::buff-${buffEntry.id}` : `${laneActorId}::${instance.id}`,
        laneId: laneActorId,
        instanceId: instance.id,
        instanceIds: [instance.id],
        recordId: sourceRecordId,
        ...(buffEntry?.parentId ? { parentId: buffEntry.parentId } : {}),
        isConfirmedRecord,
        supportsRecipient,
        ownerId: buffEntry?.actorId ?? instance.owner,
        ownerName: info.ownerName,
        ...(info.ownerElement ? { ownerElement: info.ownerElement } : {}),
        recipientId: effectiveRecipientId,
        ...(explicitRecipientId || scope === 'on-field' || scope === 'specific'
          ? { recipientName: actorNameOf(effectiveRecipientId) }
          : {}),
        scope,
        label: info.label,
        category: info.category,
        startMs,
        endMs,
        row: 0,
        active: !disabled && !unconfirmed,
        disabled,
        unconfirmed,
        requiresApplication,
        snapshot: hasSnapshot,
        ...(isPermanent ? { permanent: true } : {}),
        ...(stacks !== undefined ? { stacks } : {}),
        ...(maxStacks !== undefined ? { maxStacks } : {}),
        remainingMs: endMs - startMs,
        effectRef: info.effectRef ?? buffEntry?.buff,
      });
    }
    grouped.set(key, list);
  }

  // Project project.buffs entries belonging to this lane (including before evaluation finishes or when disabled).
  for (const buff of project.buffs ?? []) {
    if (representedSources.has(buff.id)) continue;
    const resolved = resolveTimelineBuff(project, buff);
    if (resolved?.globalKind) continue;
    if (!resolved) {
      const targetLaneId = buff.recipientId ?? buff.actorId;
      if (targetLaneId !== laneActorId) continue;
      const owner = project.candidate.actors.find(actor => actor.id === buff.actorId);
      const ownerName = owner?.name ?? owner?.build?.character.identity.name ?? buff.actorId;
      const ownerElement = owner?.build?.character.identity.element ?? owner?.element;
      const startMs = clampTimeMs(buff.startMs);
      const endMs = clampTimeMs(Math.max(startMs + 1, buff.endMs));
      const disabled = Boolean(buff.disabled);
      grouped.set(`buff|${buff.id}`, [{
        id: `${laneActorId}::buff-${buff.id}`,
        laneId: laneActorId,
        instanceId: `buff-${buff.id}`,
        instanceIds: [],
        recordId: buff.id,
        ...(buff.parentId ? { parentId: buff.parentId } : {}),
        isConfirmedRecord: true,
        supportsRecipient: Boolean(buff.recipientId),
        ownerId: buff.actorId,
        ownerName,
        ...(ownerElement ? { ownerElement } : {}),
        recipientId: buff.recipientId ?? laneActorId,
        ...(buff.recipientId ? { recipientName: actorNameOf(buff.recipientId) } : {}),
        scope: buff.recipientId ? 'specific' : 'owner',
        label: stripSeparatorDot(buff.buff.id),
        category: 'character',
        startMs,
        endMs,
        row: 0,
        active: !disabled,
        disabled,
        unconfirmed: false,
        requiresApplication: false,
        snapshot: false,
        remainingMs: endMs - startMs,
        effectRef: buff.buff,
      }]);
      continue;
    }

    const scope: ProjectedBuffScope = resolved.scope;
    const recipientLaneScope = resolved.supportsRecipient || Boolean(resolved.recipientId);
    const targetLaneId = recipientLaneScope ? (resolved.recipientId ?? resolved.ownerId) : resolved.ownerId;
    if (recipientLaneScope ? targetLaneId !== laneActorId : !isOwnedLane(resolved.ownerId)) continue;

    const owner = project.candidate.actors.find(actor => actor.id === resolved.ownerId);
    const ownerName = owner?.name ?? owner?.build?.character.identity.name ?? resolved.ownerId;
    const ownerElement = owner?.build?.character.identity.element ?? owner?.element;
    const primaryGrant = resolved.grants[0];
    const info = resolveBuildBuffDisplayName(primaryGrant, ownerName);

    const storedStack = resolved.stackControl
      ? buff.facts?.[resolved.stackControl.key]
      : undefined;
    const stacks = resolved.stackControl
      ? (storedStack?.kind === 'quantity' ? storedStack.value : (resolved.stackControl.defaultValue ?? resolved.stackControl.max))
      : undefined;
    const hasSnapshot = false;
    const primaryInstanceId = resolved.instanceIds[0] ?? `buff-${buff.id}`;

    const effectiveRecipientId = resolved.recipientId ?? laneActorId;
    grouped.set(`buff|${buff.id}`, [{
      id: `${laneActorId}::buff-${buff.id}`,
      laneId: laneActorId,
      instanceId: primaryInstanceId,
      instanceIds: resolved.instanceIds,
      recordId: buff.id,
      ...(buff.parentId ? { parentId: buff.parentId } : {}),
      isConfirmedRecord: true,
      supportsRecipient: resolved.supportsRecipient,
      ownerId: resolved.ownerId,
      ownerName,
      ...(ownerElement ? { ownerElement } : {}),
      recipientId: effectiveRecipientId,
      ...(recipientLaneScope ? { recipientName: actorNameOf(effectiveRecipientId) } : {}),
      scope,
      label: stripSeparatorDot(info.label),
      category: info.originKind === 'set' ? 'artifact' : info.originKind,
      startMs: resolved.startMs,
      endMs: resolved.endMs,
      row: 0,
      active: !resolved.disabled,
      disabled: resolved.disabled,
      unconfirmed: false,
      requiresApplication: resolved.explicit,
      snapshot: hasSnapshot,
      ...(stacks !== undefined ? { stacks } : {}),
      ...(resolved.stackControl ? { maxStacks: resolved.stackControl.max } : {}),
      remainingMs: resolved.endMs - resolved.startMs,
      effectRef: resolved.ref,
    }]);
  }

  return packBuffBarRows([...grouped.values()].flat());
}
