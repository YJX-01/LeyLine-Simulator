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
  type Project,
} from '@leyline/schema';
export { collectCapturedEffectInstancesByActor } from './buff-capture';
import { resolveBuffRecipientScope, type BuffRecipientScope } from '../../calculator';
import { isPermanentConditionalGrant, resolveBuildBuffDisplayName } from '../actions/timeline-quick-options';
import { clampTimeMs } from '../actions/timeline-scale';
import { resolveTimelineBuff } from '../editing/buff-edit';
import { stripSeparatorDot } from '../nle/layers';

export type ProjectedBuffScope = BuffRecipientScope;
export type ProjectedGlobalBuffKind = 'resonance' | 'gleam' | 'scene' | 'field';

export interface ProjectedBuffBar {
  id: string;
  laneId: string;
  instanceIds: string[];
  recordId?: string;
  ownerId: string;
  recipientId: string;
  scope: ProjectedBuffScope;
  globalKind?: ProjectedGlobalBuffKind;
  label: string;
  category: 'character' | 'weapon' | 'artifact' | 'scene' | 'resonance' | 'gleam';
  startMs: number;
  endMs: number;
  row: number;
  disabled: boolean;
  meta: {
    ownerName: string;
    recipientName?: string;
    parentId?: string;
    isConfirmedRecord?: boolean;
    supportsRecipient?: boolean;
    unconfirmed?: boolean;
    requiresApplication?: boolean;
    permanent?: boolean;
    stacks?: number;
    maxStacks?: number;
    effectRef?: DefinitionRef;
  };
}

type BuildGrant = ReturnType<typeof grantedBuildEffects>[number];
type ResolvedTimelineBuffResult = NonNullable<ReturnType<typeof resolveTimelineBuff>>;

function findMatchedGrants(project: Project, instance: EffectInstance): BuildGrant[] {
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
  return { threeTeamElements: elements.size >= 3, firstMoonsign: moonsignCount >= 1, fullMoonsign: moonsignCount >= 2, hexereiSecretRite: hexereiCount >= 2 };
}

function evaluateStaticNumericInput(input: CalculationBinding | undefined, ownerId: string, actors: Project['candidate']['actors']): number | undefined {
  if (!input) return undefined;
  const owner = actors.find(actor => actor.id === ownerId);
  if (input.kind === 'actor-state') {
    if (input.actor.role !== 'owner' || !owner?.build) return undefined;
    return input.property === 'constellation' ? owner.build.constellation : input.property === 'ascension' ? owner.build.ascension : undefined;
  }
  if (input.kind === 'attribute' && input.actor.role === 'owner' && input.key.id === 'attribute.energyCapacity') {
    const burst = owner?.build?.character.talents.find(talent => talent.category === 'burst');
    const cap = burst?.energyCapacity;
    if (cap === 0) return 0;
    return cap ? burst?.parameters.find(p => p.id === cap.parameter)?.values[0] : undefined;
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

function evaluateStaticPermanentPredicate(
  binding: CalculationBinding | undefined,
  bundle: CalculationBundle,
  ownerId: string,
  actors: Project['candidate']['actors'],
  teamFacts: Record<string, boolean>,
): boolean | undefined {
  if (!binding) return true;
  if (binding.kind === 'fact') return binding.scope === 'team' && derivedTeamFactKeys.has(binding.key) ? teamFacts[binding.key] : undefined;
  if (binding.kind !== 'formula') return undefined;
  const template = formulaTemplateOf(bundle, binding.formula);
  if (!template) return undefined;
  if (template.id === 'condition-group') {
    const terms = Object.values(binding.inputs).map(term =>
      evaluateStaticPermanentPredicate(term, bundle, ownerId, actors, teamFacts),
    );
    return reduceConditionGroup(template.operator, template.negate, terms);
  }
  if ((template.id === 'threshold-condition' || template.id === 'quantity-condition') && template.threshold !== undefined) {
    const num = evaluateStaticNumericInput(binding.inputs[template.input], ownerId, actors);
    return num === undefined ? undefined : compareNumericRelation(num, template.relation, template.threshold);
  }
  return undefined;
}

function collectGlobalGrantsByInstance(project: Project): Map<string, BuildGrant[]> {
  const map = new Map<string, BuildGrant[]>();
  const add = (ownerId: string, grant: BuildGrant) => {
    for (const key of new Set([`${ownerId}|${grant.effect.identity.id}`, ...(grant.effect.buff ? [`${ownerId}|${grant.effect.buff.id}`] : [])])) {
      const list = map.get(key) ?? [];
      if (!list.includes(grant)) list.push(grant);
      map.set(key, list);
    }
  };
  const actors = project.candidate.actors;
  const resonances = grantedResonances(actors);
  if (resonances) for (const g of resonances.grants) add(resonances.ownerId, g);
  const polarField = grantedPolarFieldEffects(actors);
  if (polarField) for (const g of polarField.grants) add(polarField.ownerId, g);
  for (const [ownerId, grants] of grantedGleamEffects(actors)) for (const g of grants) add(ownerId, g);
  return map;
}

function isGlobalEffectInstance(project: Project, instance: EffectInstance): boolean {
  if (instance.globalKind) return true;
  const entityId = instance.content?.entity;
  return Boolean(project.sceneEffects?.some(entry => entry.definition.id === entityId || entry.definition.id === instance.definition));
}

function resolveEffectCategory(project: Project, instance: EffectInstance, matched?: BuildGrant): {
  category: ProjectedBuffBar['category'];
  label: string;
  ownerName: string;
  effectRef?: DefinitionRef;
} {
  const owner = project.candidate.actors.find(actor => actor.id === instance.owner);
  const ownerName = owner?.name ?? owner?.build?.character.identity.name ?? instance.owner;
  const entityId = instance.content?.entity;

  if (instance.globalKind === 'resonance') {
    return {
      category: 'resonance',
      label: stripSeparatorDot(instance.globalLabel || instance.effect),
      ownerName: '元素共鸣',
      effectRef: { namespace: 'builtin', id: instance.content?.rule ?? instance.effect },
    };
  }
  if (instance.globalKind === 'gleam') {
    return {
      category: 'gleam',
      label: stripSeparatorDot(instance.globalLabel || instance.effect),
      ownerName: '月兆满辉',
      effectRef: { namespace: 'builtin', id: instance.content?.rule ?? instance.effect },
    };
  }
  if (instance.globalKind === 'field') {
    const isSuperconduct = instance.effect === 'reaction.superconduct.physical-resistance';
    return {
      category: 'scene',
      label: stripSeparatorDot(instance.globalLabel || '极星辉域'),
      ownerName: isSuperconduct ? '超导' : '星超导',
      effectRef: {
        namespace: 'builtin',
        id: isSuperconduct ? 'reaction.superconduct.physical-resistance' : 'reaction.stellar-conduct.polar-field',
      },
    };
  }
  if (instance.globalKind === 'scene') {
    return {
      category: 'scene',
      label: stripSeparatorDot(instance.globalLabel || instance.effect),
      ownerName: '场景效果',
      effectRef: { namespace: 'builtin', id: instance.content?.rule ?? instance.effect },
    };
  }

  if (owner?.build) {
    if (matched) {
      const info = resolveBuildBuffDisplayName(matched, ownerName);
      return {
        category: info.originKind === 'set' ? 'artifact' : info.originKind,
        label: stripSeparatorDot(info.label),
        ownerName,
        effectRef: matched.effect.buff ?? matched.effect.identity,
      };
    }
    if (entityId) {
      if (owner.build.character.id === entityId) return { category: 'character', label: `${ownerName} 增益`, ownerName };
      if (owner.build.weapon?.id === entityId) return { category: 'weapon', label: stripSeparatorDot(owner.build.weapon.name), ownerName };
      const set = owner.build.sets.find(entry => entry.id === entityId);
      if (set) return { category: 'artifact', label: stripSeparatorDot(set.name), ownerName };
    }
  }
  const scene = project.sceneEffects?.find(entry => entry.definition.id === entityId || entry.definition.id === instance.definition);
  if (scene) return { category: 'scene', label: stripSeparatorDot(scene.definition.name), ownerName: '场景效果' };
  const fallbackCategory = instance.slot === 'weapon' ? 'weapon' : instance.slot === 'artifact' ? 'artifact' : 'character';
  return { category: fallbackCategory, label: stripSeparatorDot(instance.effect), ownerName };
}

function isTargetDebuffInstance(instance: EffectInstance, matched?: BuildGrant): boolean {
  return instance.recipient === 'target'
    || matched?.effect.recipient.role === 'target'
    || instance.attribute.startsWith('target.')
    || Boolean(instance.modifiers?.some(mod => mod.attribute.startsWith('target.')));
}

function isMixedOwnerAndTeammateFieldGrants(matchedList: readonly BuildGrant[]): boolean {
  return matchedList.some(g => g.effect.recipient.role === 'owner')
    && matchedList.some(g => {
      const r = g.effect.recipient;
      return r.role === 'team' && Boolean(r.excludeOwner) && !r.elements?.length && !r.weaponTypes?.length && !r.moonsign && !r.hexerei;
    });
}

function resolveInstanceScope(
  instance: EffectInstance,
  matchedList: readonly BuildGrant[] = [],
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
  const timed = bars.filter(bar => !bar.meta.permanent).sort((a, b) => a.startMs - b.startMs || b.endMs - a.endMs || a.label.localeCompare(b.label));
  const permanent = bars.filter(bar => bar.meta.permanent).sort((a, b) => a.category.localeCompare(b.category) || a.label.localeCompare(b.label));
  const rowEnds: number[] = [];
  const preferredRowByBuffKey = new Map<string, number>();

  for (const bar of timed) {
    const buffKey = `${bar.ownerId}|${bar.recipientId}|${bar.meta.effectRef ? definitionKey(bar.meta.effectRef) : bar.label}`;
    const preferred = preferredRowByBuffKey.get(buffKey);
    let row = preferred !== undefined && rowEnds[preferred] <= bar.startMs ? preferred : rowEnds.findIndex(end => end <= bar.startMs);
    if (row === -1) { row = rowEnds.length; rowEnds.push(bar.endMs); } else rowEnds[row] = bar.endMs;
    bar.row = row;
    preferredRowByBuffKey.set(buffKey, row);
  }
  let nextPermanentRow = rowEnds.length;
  for (const bar of permanent) bar.row = nextPermanentRow++;
  return { bars: [...timed, ...permanent], rowCount: Math.max(1, nextPermanentRow) };
}

function isGlobalInstanceCombatVisible(instance: EffectInstance, consumedConditionalTargets: ReadonlySet<string>): boolean {
  const toCanonical = (attr: string) => attr === 'base-flat' || attr.startsWith('attribute.') || attr.startsWith('target.') ? attr : `attribute.${attr}`;
  const targets = instance.modifiers?.length ? instance.modifiers.map(m => toCanonical(m.attribute)) : [toCanonical(instance.attribute)];
  return targets.some(target => isBuffModifierVisibleInView(target, 'timeline-combat', { consumedConditionalTargets }));
}

function readBuffStacks(resolved: ResolvedTimelineBuffResult | null, buffEntry?: NonNullable<Project['buffs']>[number]) {
  if (!resolved?.stackControl) return { stacks: undefined, maxStacks: undefined };
  const stored = buffEntry?.facts?.[resolved.stackControl.key];
  return {
    stacks: stored?.kind === 'quantity' ? stored.value : (resolved.stackControl.defaultValue ?? resolved.stackControl.max),
    maxStacks: resolved.stackControl.max,
  };
}

function mergeIntoExistingBar(
  last: ProjectedBuffBar,
  endMs: number,
  instanceId: string,
  disabled: boolean,
  unconfirmed: boolean,
  requiresApplication: boolean,
): void {
  last.endMs = Math.max(last.endMs, endMs);
  if (!last.instanceIds.includes(instanceId)) last.instanceIds.push(instanceId);
  last.disabled = last.disabled && disabled;
  if (unconfirmed) last.meta.unconfirmed = true;
  if (requiresApplication) last.meta.requiresApplication = true;
}

/** Projects team-wide global effects (resonances, moonsign gleam, scene effects) onto the top-level Global Buffs lane. */
export function projectGlobalBuffBars(
  project: Project,
  instances: readonly EffectInstance[],
  _capturedAnyInstances: ReadonlySet<string>,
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
          const modifierIds = instance.modifiers?.length ? instance.modifiers.map(m => m.definition) : [instance.content?.rule ?? instance.effect];
          const matchedGlobal = modifierIds.flatMap(id => globalGrantsByKey.get(`${instance.owner}|${id}`) ?? []);
          if (matchedGlobal.length && !matchedGlobal.some(grant => {
            if (isPermanentConditionalGrant(grant, instance.owner)) return false;
            const verdict = evaluateStaticPermanentPredicate(
              grant.effect.predicate,
              grant.entity.calculation.bundle,
              instance.owner,
              project.candidate.actors,
              staticTeamFacts,
            );
            return verdict !== false;
          })) return false;
        }
        return isConfirmed || isGlobalInstanceCombatVisible(instance, consumedConditionalTargets);
      }
      if ((instance.action && !isConfirmed && !timelineIdSet.has(instance.action)) || instance.endMs <= instance.startMs) return false;
      return isConfirmed || isGlobalInstanceCombatVisible(instance, consumedConditionalTargets);
    })
    .sort((a, b) => (a.permanent ? 1 : 0) - (b.permanent ? 1 : 0) || a.startMs - b.startMs || a.endMs - b.endMs || a.id.localeCompare(b.id));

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
    const disabled = buffEntry ? Boolean(buffEntry.disabled || buffMeta?.disabled || revDisabled) : Boolean(revDisabled ?? instance.disabled);
    const { stacks, maxStacks } = readBuffStacks(buffMeta, buffEntry);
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
      mergeIntoExistingBar(last, endMs, instance.id, disabled, Boolean(instance.unconfirmed), Boolean(instance.requiresApplication));
    } else {
      list.push({
        id: buffEntry ? `global::buff-${buffEntry.id}` : `global::${instance.id}`,
        laneId: 'global', instanceIds: [instance.id],
        ...(buffEntry ? { recordId: buffEntry.id } : {}),
        ownerId: buffEntry?.actorId ?? instance.owner,
        recipientId: scope === 'target' ? 'target' : 'team',
        scope, globalKind, label: buffMeta?.globalLabel ?? info.label, category: info.category,
        startMs, endMs, row: 0, disabled,
        meta: {
          ownerName: info.ownerName,
          ...(buffEntry?.parentId ? { parentId: buffEntry.parentId } : {}),
          ...(isConfirmedRecord ? { isConfirmedRecord: true } : {}),
          ...(instance.unconfirmed ? { unconfirmed: true } : {}),
          ...(instance.requiresApplication ? { requiresApplication: true } : {}),
          ...(isPermanent ? { permanent: true } : {}),
          ...(stacks !== undefined ? { stacks } : {}),
          ...(maxStacks !== undefined ? { maxStacks } : {}),
          effectRef: buffEntry?.buff ?? info.effectRef,
        },
      });
    }
    grouped.set(key, list);
  }

  for (const buff of project.buffs ?? []) {
    if (representedSources.has(buff.id)) continue;
    const resolved = resolveTimelineBuff(project, buff);
    if (!resolved?.globalKind) continue;
    const { stacks, maxStacks } = readBuffStacks(resolved, buff);
    const category: ProjectedBuffBar['category'] = resolved.globalKind === 'resonance' ? 'resonance' : resolved.globalKind === 'gleam' ? 'gleam' : 'scene';
    const ownerName = resolved.globalKind === 'resonance'
      ? '元素共鸣'
      : resolved.globalKind === 'gleam'
        ? '月兆满辉'
        : resolved.globalKind === 'field' ? '星超导' : '场景效果';
    grouped.set(`buff|${buff.id}`, [{
      id: `global::buff-${buff.id}`, laneId: 'global', instanceIds: resolved.instanceIds, recordId: buff.id,
      ownerId: resolved.ownerId, recipientId: resolved.scope === 'target' ? 'target' : 'team',
      scope: resolved.scope, globalKind: resolved.globalKind, label: stripSeparatorDot(resolved.globalLabel ?? buff.buff.id),
      category, startMs: resolved.startMs, endMs: resolved.endMs, row: 0, disabled: resolved.disabled,
      meta: {
        ownerName, isConfirmedRecord: true,
        ...(buff.parentId ? { parentId: buff.parentId } : {}),
        ...(resolved.explicit ? { requiresApplication: true } : {}),
        ...(stacks !== undefined ? { stacks } : {}),
        ...(maxStacks !== undefined ? { maxStacks } : {}),
        effectRef: resolved.ref,
      },
    }]);
  }
  return packBuffBarRows([...grouped.values()].flat());
}

function appendUnrepresentedActorBuffs(
  project: Project,
  laneActorId: string,
  representedSources: ReadonlySet<string>,
  grouped: Map<string, ProjectedBuffBar[]>,
  isOwnedLane: (ownerId: string) => boolean,
  actorNameOf: (id: string | undefined) => string | undefined,
): void {
  for (const buff of project.buffs ?? []) {
    if (representedSources.has(buff.id)) continue;
    const resolved = resolveTimelineBuff(project, buff);
    if (resolved?.globalKind) continue;
    if (!resolved) {
      if ((buff.recipientId ?? buff.actorId) !== laneActorId) continue;
      const startMs = clampTimeMs(buff.startMs);
      grouped.set(`buff|${buff.id}`, [{
        id: `${laneActorId}::buff-${buff.id}`, laneId: laneActorId, instanceIds: [], recordId: buff.id,
        ownerId: buff.actorId, recipientId: buff.recipientId ?? laneActorId,
        scope: buff.recipientId ? 'specific' : 'owner', label: stripSeparatorDot(buff.buff.id), category: 'character',
        startMs, endMs: clampTimeMs(Math.max(startMs + 1, buff.endMs)), row: 0, disabled: Boolean(buff.disabled),
        meta: {
          ownerName: actorNameOf(buff.actorId) ?? buff.actorId,
          ...(buff.recipientId ? { recipientName: actorNameOf(buff.recipientId), supportsRecipient: true } : {}),
          ...(buff.parentId ? { parentId: buff.parentId } : {}),
          isConfirmedRecord: true, effectRef: buff.buff,
        },
      }]);
      continue;
    }

    const recipientLaneScope = resolved.supportsRecipient || Boolean(resolved.recipientId);
    const targetLaneId = recipientLaneScope ? (resolved.recipientId ?? resolved.ownerId) : resolved.ownerId;
    if (recipientLaneScope ? targetLaneId !== laneActorId : !isOwnedLane(resolved.ownerId)) continue;

    const ownerName = actorNameOf(resolved.ownerId) ?? resolved.ownerId;
    const info = resolveBuildBuffDisplayName(resolved.grants[0], ownerName);
    const { stacks, maxStacks } = readBuffStacks(resolved, buff);
    const effectiveRecipientId = resolved.recipientId ?? laneActorId;
    grouped.set(`buff|${buff.id}`, [{
      id: `${laneActorId}::buff-${buff.id}`, laneId: laneActorId, instanceIds: resolved.instanceIds, recordId: buff.id,
      ownerId: resolved.ownerId, recipientId: effectiveRecipientId, scope: resolved.scope,
      label: stripSeparatorDot(info.label), category: info.originKind === 'set' ? 'artifact' : info.originKind,
      startMs: resolved.startMs, endMs: resolved.endMs, row: 0, disabled: resolved.disabled,
      meta: {
        ownerName, isConfirmedRecord: true,
        ...(recipientLaneScope ? { recipientName: actorNameOf(effectiveRecipientId) } : {}),
        ...(buff.parentId ? { parentId: buff.parentId } : {}),
        ...(resolved.supportsRecipient ? { supportsRecipient: true } : {}),
        ...(resolved.explicit ? { requiresApplication: true } : {}),
        ...(stacks !== undefined ? { stacks } : {}),
        ...(maxStacks !== undefined ? { maxStacks } : {}),
        effectRef: resolved.ref,
      },
    }]);
  }
}

/** Projects character/equipment buffs onto provider (`ownerId`) or recipient (`recipientId`) lanes. */
export function mergeBuffInstances(
  project: Project,
  instances: readonly EffectInstance[],
  laneActorId: string,
  _capturedInstances: ReadonlySet<string>,
  _capturedAnyInstances: ReadonlySet<string> = _capturedInstances,
  options: { durationMs?: number; showPermanent?: boolean } = {},
): { bars: ProjectedBuffBar[]; rowCount: number } {
  const showPermanent = Boolean(options.showPermanent);
  const safeDurationMs = clampTimeMs(Math.max(1000, options.durationMs ?? 15000));
  const actorIds = new Set(project.candidate.actors.map(actor => actor.id));
  const firstActorId = project.candidate.actors[0]?.id;
  const laneIdentity = buildRecipientIdentity(project.candidate.actors.find(actor => actor.id === laneActorId)?.build);
  const timelineById = new Map(project.timeline.map(entry => [entry.id, entry]));
  const buffById = new Map((project.buffs ?? []).map(entry => [entry.id, entry]));
  const consumedConditionalTargets = collectTeamConsumedConditionalTargets(project.candidate.actors);
  const isOwnedLane = (ownerId: string) => actorIds.has(ownerId) ? ownerId === laneActorId : Boolean(firstActorId && laneActorId === firstActorId);
  const actorNameOf = (id: string | undefined) => {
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
    matched?: BuildGrant;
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
        const predicateVerdict = evaluateStaticPermanentPredicate(
          grant.effect.predicate,
          grant.entity.calculation.bundle,
          ownerId,
          project.candidate.actors,
          staticTeamFacts,
        );
        return (!isPermanentConditionalGrant(grant, ownerId) || isStateDrivenPassive) && predicateVerdict !== false;
      });
      if (!activeStatic.length || !activeStatic.some(grant => isGrantVisibleInView(grant, 'timeline-combat', consumedConditionalTargets))) continue;
      const scope = resolveInstanceScope(instance, activeStatic, buffEntry);
      const matchesLane = scope === 'specific'
        ? effectRecipientMatches(activeStatic[0].effect.recipient, ownerId, laneActorId, laneIdentity) !== false
        : isOwnedLane(ownerId);
      if (!matchesLane) continue;
      relevant.push({ instance, scope, matched: activeStatic[0], buffEntry });
      continue;
    }

    if ((instance.action && !buffEntry && !timelineById.has(instance.action)) || instance.endMs <= instance.startMs) continue;
    const scope = resolveInstanceScope(instance, matchedList, buffEntry);
    const isMixedField = isMixedOwnerAndTeammateFieldGrants(matchedList);
    const recipientLaneScope = (!isMixedField && (scope === 'on-field' || scope === 'specific')) || Boolean(buffEntry?.recipientId);
    const targetLaneId = buffEntry?.recipientId ?? (actorIds.has(instance.recipient) ? instance.recipient : ownerId);
    if (recipientLaneScope ? targetLaneId !== laneActorId : !isOwnedLane(ownerId)) continue;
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
    const sourceRecordId = buffEntry?.id ?? (!buffEntry && instance.action ? timelineById.get(instance.action)?.id : undefined);
    const isConfirmedRecord = Boolean(buffEntry);
    const buffMeta = buffEntry ? resolveTimelineBuff(project, buffEntry) : null;
    const revDisabled = revisionDisabledById.get(instance.id);
    const disabled = buffEntry ? Boolean(buffEntry.disabled || buffMeta?.disabled || revDisabled) : Boolean(revDisabled ?? instance.disabled);
    const { stacks, maxStacks } = readBuffStacks(buffMeta, buffEntry);

    const list = grouped.get(key) ?? [];
    const last = list[list.length - 1];
    if (last && (isPermanent || (startMs <= last.endMs + 20 && last.recordId === sourceRecordId))) {
      mergeIntoExistingBar(last, endMs, instance.id, disabled, Boolean(instance.unconfirmed), Boolean(instance.requiresApplication));
    } else {
      const explicitRecipientId = buffMeta?.recipientId ?? buffEntry?.recipientId;
      const effectiveRecipientId = explicitRecipientId ?? laneActorId;
      const supportsRecipient = Boolean(
        isConfirmedRecord && (buffMeta?.supportsRecipient ?? (!isMixedField && (scope === 'on-field' || scope === 'specific'))),
      );
      list.push({
        id: buffEntry ? `${laneActorId}::buff-${buffEntry.id}` : `${laneActorId}::${instance.id}`,
        laneId: laneActorId, instanceIds: [instance.id], recordId: sourceRecordId,
        ownerId: buffEntry?.actorId ?? instance.owner, recipientId: effectiveRecipientId,
        scope, label: info.label, category: info.category, startMs, endMs, row: 0, disabled,
        meta: {
          ownerName: info.ownerName,
          ...(explicitRecipientId || scope === 'on-field' || scope === 'specific' ? { recipientName: actorNameOf(effectiveRecipientId) } : {}),
          ...(buffEntry?.parentId ? { parentId: buffEntry.parentId } : {}),
          ...(isConfirmedRecord ? { isConfirmedRecord: true } : {}),
          ...(supportsRecipient ? { supportsRecipient: true } : {}),
          ...(instance.unconfirmed ? { unconfirmed: true } : {}),
          ...(instance.requiresApplication ? { requiresApplication: true } : {}),
          ...(isPermanent ? { permanent: true } : {}),
          ...(stacks !== undefined ? { stacks } : {}),
          ...(maxStacks !== undefined ? { maxStacks } : {}),
          effectRef: info.effectRef ?? buffEntry?.buff,
        },
      });
    }
    grouped.set(key, list);
  }

  appendUnrepresentedActorBuffs(project, laneActorId, representedSources, grouped, isOwnedLane, actorNameOf);
  return packBuffBarRows([...grouped.values()].flat());
}
