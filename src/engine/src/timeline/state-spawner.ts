import {
  createTalentRankReader,
  definitionKey,
  findBuildHit,
  resolveStateOverrideSpans,
  subjectFacts,
  talentParameterAt,
  type Build,
  type CalculationBinding,
  type CalculationBundle,
  type CalculationEvent,
  type Project,
  type StateMachineDefinition,
  type StateOverride,
  type StateVariable,
  type Value,
} from '@leyline/schema';
import { resolveRecordedAction, type CharacterActionEntry } from '../calculation/project/actions';
import { clonePlain, compareTimelineRecords } from '../calculation/project/project-primitives';
import {
  compareNumericRelation,
  formulaTemplateOf,
  reduceConditionGroup,
} from '../calculation/runtime/effect-predicates';
import { eventMatches } from '../calculation/runtime/effects';

type TimelineRecord = Project['timeline'][number];
type Transition = StateMachineDefinition['transitions'][number];
type StateDuration = NonNullable<StateVariable['duration']>;
type TalentRankReader = ReturnType<typeof createTalentRankReader>;

const MAX_TIMELINE_MS = 3_600_000;
const OVERRIDE_HORIZON_FLOOR_MS = 600_000;

const stringPairKey = (a: string, b: string): string => `${a.length}:${a}|${b}`;
const setDedupeKey = (actor: string, stateKey: string, parentId: string, startMs: number, value: Value): string =>
  `${actor.length}:${actor}|${stateKey.length}:${stateKey}|${parentId.length}:${parentId}|${startMs}|${JSON.stringify(value)}`;
const numericDedupeKey = (actor: string, stateKey: string, parentId: string, startMs: number): string =>
  `${actor.length}:${actor}|${stateKey.length}:${stateKey}|${parentId.length}:${parentId}|${startMs}`;

function normalizeStateOverride(entry: StateOverride): StateOverride {
  return {
    id: entry.id,
    actor: entry.actor,
    stateKey: entry.stateKey,
    startMs: entry.startMs,
    ...(entry.endMs !== undefined ? { endMs: entry.endMs } : {}),
    ...(entry.parentId !== undefined ? { parentId: entry.parentId } : {}),
    ...(entry.disabled === true ? { disabled: true } : {}),
    value: entry.value,
  };
}

function collectProjectIds(project: Project, extraId?: string): Set<string> {
  const usedIds = new Set<string>([
    ...project.timeline.map(record => record.id),
    ...(project.buffs ?? []).map(interval => interval.id),
    ...(project.stateOverrides ?? []).map(entry => entry.id),
  ]);
  if (extraId !== undefined) usedIds.add(extraId);
  return usedIds;
}

function compareStateOverrides(a: StateOverride, b: StateOverride): number {
  return (
    a.startMs - b.startMs
    || (a.endMs ?? Number.POSITIVE_INFINITY) - (b.endMs ?? Number.POSITIVE_INFINITY)
    || (a.actor < b.actor ? -1 : a.actor > b.actor ? 1 : 0)
    || (a.stateKey < b.stateKey ? -1 : a.stateKey > b.stateKey ? 1 : 0)
    || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

function allocateStateOverrideId(usedIds: Set<string>, current?: readonly StateOverride[]): string {
  if (current) {
    for (const item of current) usedIds.add(item.id);
  }
  let index = 1;
  while (usedIds.has(`state-ovr-${index}`)) index++;
  const id = `state-ovr-${index}`;
  usedIds.add(id);
  return id;
}

/**
 * Insert `[entry.startMs, entry.endMs)` or an open-ended keyframe `[entry.startMs, ∞)`
 * into `project.stateOverrides`, clipping or splitting overlapping entries for the same
 * `(actor, stateKey)` so the new entry wins with zero overlaps.
 *
 * When a parent-linked entry is split into left and right segments, the left segment keeps
 * its original `id` and `parentId`, while the split-off right tail gets a fresh ID and no `parentId`.
 */
export function upsertStateOverrideInterval(project: Project, entry: StateOverride): StateOverride {
  if (entry.endMs !== undefined && entry.endMs <= entry.startMs) {
    throw new Error('状态覆写区间必须为非空左闭右开区间。');
  }
  const normalized = normalizeStateOverride(entry);
  const existing = project.stateOverrides ?? [];
  const usedIds = collectProjectIds(project, normalized.id);
  const newStart = normalized.startMs;
  const newEnd = normalized.endMs;
  const next: StateOverride[] = [];

  for (const item of existing) {
    if (item.id === normalized.id) continue;
    if (item.actor !== normalized.actor || item.stateKey !== normalized.stateKey) {
      next.push(item);
      continue;
    }
    const exStart = item.startMs;
    const exEnd = item.endMs;
    if ((exEnd !== undefined && exEnd <= newStart) || (newEnd !== undefined && exStart >= newEnd)) {
      next.push(item);
      continue;
    }
    const extendsRight = newEnd !== undefined && (exEnd === undefined || exEnd > newEnd);
    if (exStart < newStart && extendsRight) {
      next.push(normalizeStateOverride({ ...item, endMs: newStart }));
      const rightTail = normalizeStateOverride({
        ...item,
        id: allocateStateOverrideId(usedIds),
        startMs: newEnd,
      });
      delete rightTail.parentId;
      next.push(rightTail);
      continue;
    }
    if (exStart < newStart) {
      next.push(normalizeStateOverride({ ...item, endMs: newStart }));
      continue;
    }
    if (extendsRight) {
      next.push(normalizeStateOverride({ ...item, startMs: newEnd }));
    }
  }

  next.push(normalized);
  next.sort(compareStateOverrides);
  project.stateOverrides = next;
  return normalized;
}

/**
 * Split a finite or open-ended state override at `splitMs`.
 * The left segment keeps its `id`, `parentId`, `value`, and `disabled` flag with `endMs = cutMs`.
 * The newly created right tail receives a fresh ID, clones `value` and `disabled`, and omits `parentId`.
 */
export function splitStateOverrideAt(project: Project, id: string, splitMs: number): StateOverride | null {
  const overrides = project.stateOverrides;
  const entry = overrides?.find(item => item.id === id);
  if (!overrides || !entry) return null;
  const cutMs = Math.round(splitMs);
  const originalEndMs = entry.endMs;
  if (
    !Number.isFinite(cutMs)
    || cutMs <= entry.startMs
    || cutMs >= MAX_TIMELINE_MS
    || (originalEndMs !== undefined && cutMs >= originalEndMs)
  ) {
    return null;
  }
  if (originalEndMs === undefined) {
    let nextStart: number | undefined;
    for (const item of overrides) {
      if (item.actor !== entry.actor || item.stateKey !== entry.stateKey || item.startMs <= entry.startMs) continue;
      if (nextStart === undefined || item.startMs < nextStart) nextStart = item.startMs;
    }
    if (nextStart !== undefined && cutMs >= nextStart) return null;
  }
  entry.endMs = cutMs;
  const usedIds = collectProjectIds(project);
  const rightTail: StateOverride = {
    id: allocateStateOverrideId(usedIds),
    actor: entry.actor,
    stateKey: entry.stateKey,
    startMs: cutMs,
    ...(originalEndMs !== undefined ? { endMs: originalEndMs } : {}),
    ...(entry.disabled === true ? { disabled: true } : {}),
    value: clonePlain(entry.value),
  };
  overrides.push(rightTail);
  overrides.sort(compareStateOverrides);
  return rightTail;
}

/**
 * Truncate any active `(actorId, stateKey)` entry covering `cutMs` so its right edge is `cutMs`.
 * Entries starting strictly at `cutMs` are removed unless `options.dropAtStart` is `false`.
 */
function trimStateOverridesAt(
  project: Project,
  actorId: string,
  stateKey: string,
  cutMs: number,
  options?: { dropAtStart?: boolean },
): boolean {
  const existing = project.stateOverrides;
  if (!existing?.length) return false;
  let changed = false;
  const next: StateOverride[] = [];
  for (const entry of existing) {
    if (entry.actor !== actorId || entry.stateKey !== stateKey) {
      next.push(entry);
      continue;
    }
    if (entry.startMs === cutMs && options?.dropAtStart !== false) {
      changed = true;
      continue;
    }
    if (entry.startMs < cutMs && (entry.endMs === undefined || entry.endMs > cutMs)) {
      next.push(normalizeStateOverride({ ...entry, endMs: cutMs }));
      changed = true;
      continue;
    }
    next.push(entry);
  }
  if (!changed) return false;
  project.stateOverrides = next.length ? next : undefined;
  return true;
}

function readActiveStateValue(
  project: Project,
  actorId: string,
  stateKey: string,
  timeMs: number,
  fallback: Value,
): Value;
function readActiveStateValue(
  project: Project,
  actorId: string,
  stateKey: string,
  timeMs: number,
  fallback?: Value,
): Value | undefined;
function readActiveStateValue(
  project: Project,
  actorId: string,
  stateKey: string,
  timeMs: number,
  fallback?: Value,
): Value | undefined {
  const overrides = project.stateOverrides;
  if (!overrides?.length) return fallback;
  const relevant = overrides.filter(entry => entry.actor === actorId && entry.stateKey === stateKey);
  if (!relevant.length) return fallback;
  let horizonMs = Math.max(OVERRIDE_HORIZON_FLOOR_MS, timeMs + 1);
  for (const entry of relevant) {
    horizonMs = Math.max(horizonMs, (entry.endMs ?? entry.startMs) + 1);
  }
  const spans = resolveStateOverrideSpans(relevant, horizonMs);
  const hit = spans.find(span => span.startMs <= timeMs && timeMs < span.endMs);
  return hit ? hit.override.value : fallback;
}

function activationUnlocked(
  activation: Transition['activation'] | undefined,
  build: Build | undefined,
): boolean {
  const minAscension = activation?.ascension ?? 0;
  const minConstellation = activation?.constellation ?? 0;
  if (!build) return minAscension === 0 && minConstellation === 0;
  return build.ascension >= minAscension && build.constellation >= minConstellation;
}

function sortTransitions(transitions: readonly Transition[]): Transition[] {
  return [...transitions].sort((a, b) => {
    const phaseDiff = (a.phase === 'before' ? 0 : 1) - (b.phase === 'before' ? 0 : 1);
    return phaseDiff || a.priority - b.priority;
  });
}

function resolveStateDurationMs(
  duration: StateDuration | undefined,
  bundle: CalculationBundle,
  build: Build | undefined,
  talentRank: TalentRankReader,
): number | undefined {
  if (!duration) return undefined;
  if (duration.kind === 'literal') {
    if (duration.value.kind !== 'quantity' || duration.value.unit !== 'milliseconds') return undefined;
    const ms = Math.round(duration.value.value);
    return ms > 0 ? ms : undefined;
  }
  if (duration.kind === 'formula') {
    const template = formulaTemplateOf(bundle, duration.invocation.formula);
    if (template?.id !== 'read-milliseconds' && duration.invocation.formula.id !== 'binding.milliseconds') {
      return undefined;
    }
    const valueBinding = duration.invocation.bindings.value;
    if (valueBinding?.kind !== 'talent-parameter' || valueBinding.actor.role !== 'owner' || !build) {
      return undefined;
    }
    const talent = build.character.talents.find(item => item.id === valueBinding.skillId);
    if (!talent) return undefined;
    const param = talent.parameters.find(item => item.id === valueBinding.parameterId);
    if (param?.unit !== 'seconds') return undefined;
    const raw = talentParameterAt(talent, valueBinding.parameterId, talentRank(build, talent.category));
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return undefined;
    return Math.round(raw * 1000);
  }
  return undefined;
}

function evaluatePredicateValue(
  binding: CalculationBinding | undefined,
  project: Project,
  actorId: string,
  build: Build | undefined,
  timeMs: number,
  stateDefs: ReadonlyMap<string, StateVariable>,
): Value | undefined {
  if (!binding) return undefined;
  if (binding.kind === 'constant') return binding.value;
  if (binding.kind === 'actor-state') {
    if (binding.actor.role !== 'owner' || !build) return undefined;
    const value = binding.property === 'constellation'
      ? build.constellation
      : binding.property === 'ascension'
        ? build.ascension
        : build.refinement;
    return { kind: 'quantity', unit: 'count', value };
  }
  if (binding.kind === 'fact') {
    if (binding.scope !== 'owner') return undefined;
    return readActiveStateValue(project, actorId, binding.key, timeMs, stateDefs.get(binding.key)?.inactiveValue);
  }
  return undefined;
}

function evaluateLocalPredicate(
  formulaRef: { id: string; namespace: string },
  inputs: Record<string, CalculationBinding>,
  bundle: CalculationBundle,
  project: Project,
  actorId: string,
  build: Build | undefined,
  timeMs: number,
  stateDefs: ReadonlyMap<string, StateVariable>,
): boolean | undefined {
  const template = formulaTemplateOf(bundle, formulaRef);
  if (!template) return undefined;
  if (template.id === 'condition-group') {
    const results = Object.values(inputs).map(term => {
      if (term.kind === 'formula') {
        return evaluateLocalPredicate(term.formula, term.inputs, bundle, project, actorId, build, timeMs, stateDefs);
      }
      const value = evaluatePredicateValue(term, project, actorId, build, timeMs, stateDefs);
      return value?.kind === 'boolean' ? value.value : undefined;
    });
    return reduceConditionGroup(template.operator, template.negate, results);
  }
  if (template.id === 'quantity-condition' || template.id === 'threshold-condition') {
    const actual = evaluatePredicateValue(inputs[template.input], project, actorId, build, timeMs, stateDefs);
    if (actual?.kind !== 'quantity') return undefined;
    const threshold = template.threshold !== undefined
      ? template.threshold
      : (() => {
          if (!('thresholdInput' in template) || !template.thresholdInput) return undefined;
          const tVal = evaluatePredicateValue(inputs[template.thresholdInput], project, actorId, build, timeMs, stateDefs);
          return tVal?.kind === 'quantity' ? tVal.value : undefined;
        })();
    if (threshold === undefined) return undefined;
    const clamped = 'maxInput' in template && template.maxInput !== undefined
      ? Math.min(actual.value, template.maxInput)
      : actual.value;
    return compareNumericRelation(clamped, template.relation, threshold);
  }
  if (template.id === 'enum-condition') {
    const actual = evaluatePredicateValue(inputs[template.input], project, actorId, build, timeMs, stateDefs);
    return actual?.kind === 'enum' ? actual.value === template.equals : undefined;
  }
  return undefined;
}

function buildMinimalEvent(
  record: TimelineRecord,
  build: Build | undefined,
  actionEntries: readonly CharacterActionEntry[] | undefined,
): CalculationEvent | undefined {
  if (record.sceneHit) return undefined;
  if (record.kind === 'damage') {
    if (!record.damage) return undefined;
    const found = findBuildHit(build, record.damage.hit);
    const skillId = found?.talent?.id ?? record.skillId;
    return {
      id: record.id,
      kind: 'hit',
      actorId: record.actor,
      targetIds: ['target'],
      timeMs: record.timeMs,
      order: record.order,
      ...(record.actionId !== undefined ? { actionId: record.actionId } : {}),
      ...(skillId !== undefined ? { skillId } : {}),
      hitId: record.damage.hit.hitId,
      ...(found?.hit.category ? { category: found.hit.category } : {}),
      sourceEventIds: [],
      facts: {
        targetsHit: { value: { kind: 'quantity', unit: 'count', value: 1 }, provenance: 'preset', sourceRefs: [] },
        targetsDamaged: { value: { kind: 'quantity', unit: 'count', value: 1 }, provenance: 'preset', sourceRefs: [] },
        ...record.facts,
        ...subjectFacts(record.damage.facts, { kind: 'event' }),
      },
    };
  }
  if (record.kind === 'action') {
    const resolved = resolveRecordedAction(record, build, actionEntries);
    const skillId = record.skillId ?? resolved.action?.skillId ?? undefined;
    const talent = skillId ? build?.character.talents.find(item => item.id === skillId) : undefined;
    const actionId = record.actionId ?? resolved.action?.id;
    return {
      id: record.id,
      kind: 'action',
      ...(resolved.locked ? { occurred: false } : {}),
      actorId: record.actor,
      targetIds: [],
      timeMs: record.timeMs,
      order: record.order,
      ...(actionId !== undefined ? { actionId } : {}),
      ...(skillId !== undefined ? { skillId } : {}),
      category: talent?.category ?? 'other',
      sourceEventIds: [],
      facts: { ...record.facts },
    };
  }
  return undefined;
}

function readEventNumericInput(record: TimelineRecord, key: string): number | undefined {
  const fromDamage = record.kind === 'damage'
    ? subjectFacts(record.damage?.facts, { kind: 'event' })?.[key]?.value
    : undefined;
  const val = fromDamage ?? record.facts?.[key]?.value;
  return val?.kind === 'quantity' ? val.value : undefined;
}

function resolveActorStateMachine(actorActions: Project['actorActions'], actorId: string) {
  const calc = actorActions?.find(entry => entry.actorId === actorId)?.actions.calculation;
  if (!calc) return undefined;
  const targetKey = definitionKey(calc.stateMachine);
  const machine = calc.bundle.stateMachines.find(item => definitionKey(item.identity) === targetKey)
    ?? calc.bundle.stateMachines[0];
  if (!machine) return undefined;
  return { machine, bundle: calc.bundle };
}

function upsertSpawnedStateOverride(
  project: Project,
  entry: Omit<StateOverride, 'id'>,
  usedIds: Set<string>,
): StateOverride | undefined {
  let nextStartMs: number | undefined;
  for (const other of project.stateOverrides ?? []) {
    if (other.actor !== entry.actor || other.stateKey !== entry.stateKey) continue;
    if (other.startMs === entry.startMs && other.parentId === undefined) return undefined;
    if (other.startMs > entry.startMs && (nextStartMs === undefined || other.startMs < nextStartMs)) {
      nextStartMs = other.startMs;
    }
  }
  const clampedEndMs = nextStartMs !== undefined && (entry.endMs === undefined || entry.endMs > nextStartMs)
    ? nextStartMs
    : entry.endMs;
  if (clampedEndMs !== undefined && clampedEndMs <= entry.startMs) return undefined;
  const nextEntry: StateOverride = {
    ...entry,
    id: allocateStateOverrideId(usedIds, project.stateOverrides),
  };
  if (clampedEndMs !== undefined) {
    nextEntry.endMs = clampedEndMs;
  } else {
    delete nextEntry.endMs;
  }
  return upsertStateOverrideInterval(project, nextEntry);
}

/**
 * Project declarative state changes into explicit `project.stateOverrides` bars for
 * the given records (and any hits derived from them) plus one-shot `leftField` clears
 * on `fieldSwitch` records.
 */
export function spawnStatesForRecords(
  project: Project,
  parentRecordIds: readonly string[],
): StateOverride[] {
  if (!parentRecordIds.length) return [];
  const parentSet = new Set(parentRecordIds);
  const targetRecords = project.timeline
    .filter(record => parentSet.has(record.id) || (record.derivedFrom !== undefined && parentSet.has(record.derivedFrom.actionRecordId)))
    .sort(compareTimelineRecords);
  if (!targetRecords.length) return [];

  const actorsById = new Map(project.candidate.actors.map(actor => [actor.id, actor]));
  const actionEntriesByActor = new Map((project.actorActions ?? []).map(entry => [entry.actorId, entry.actions.actions]));
  const talentRank = createTalentRankReader(project.candidate.actors);

  const sortedSwitches = project.timeline
    .filter(record => Boolean(record.fieldSwitch))
    .sort(compareTimelineRecords);
  const switchIndexById = new Map(sortedSwitches.map((record, index) => [record.id, index]));

  const usedIds = collectProjectIds(project);

  const existingSetKeys = new Set<string>();
  const existingNumericKeys = new Set<string>();
  for (const entry of project.stateOverrides ?? []) {
    if (entry.parentId === undefined) continue;
    existingSetKeys.add(setDedupeKey(entry.actor, entry.stateKey, entry.parentId, entry.startMs, entry.value));
    existingNumericKeys.add(numericDedupeKey(entry.actor, entry.stateKey, entry.parentId, entry.startMs));
  }

  const machineCache = new Map<string, ReturnType<typeof resolveActorStateMachine>>();
  const getMachine = (actorId: string) => {
    if (!machineCache.has(actorId)) {
      machineCache.set(actorId, resolveActorStateMachine(project.actorActions, actorId));
    }
    return machineCache.get(actorId);
  };

  const spawnedIds = new Set<string>();

  for (const record of targetRecords) {
    if (record.fieldSwitch) {
      const switchIndex = switchIndexById.get(record.id);
      const prevActorId = switchIndex !== undefined && switchIndex > 0
        ? sortedSwitches[switchIndex - 1].actor
        : project.candidate.actors[0]?.id;
      if (!prevActorId || prevActorId === record.actor) continue;
      const prevResolved = getMachine(prevActorId);
      if (!prevResolved) continue;
      const prevBuild = actorsById.get(prevActorId)?.build;
      for (const transition of sortTransitions(prevResolved.machine.transitions)) {
        if (transition.selector.observation?.key !== 'leftField') continue;
        if (!activationUnlocked(transition.activation, prevBuild)) continue;
        for (const update of transition.updates) {
          if (update.operation !== 'clear') continue;
          trimStateOverridesAt(project, prevActorId, update.state, record.timeMs);
        }
      }
      continue;
    }

    const actorId = record.actor;
    const build = actorsById.get(actorId)?.build;
    const resolved = getMachine(actorId);
    if (!resolved) continue;
    const event = buildMinimalEvent(record, build, actionEntriesByActor.get(actorId));
    if (!event) continue;

    const { machine, bundle } = resolved;
    const stateDefs = new Map(machine.states.map(state => [state.key, state]));
    const parentId = record.derivedFrom?.actionRecordId ?? record.id;
    const t = record.timeMs;
    const expireCaps = new Map<string, number>();

    for (const transition of sortTransitions(machine.transitions)) {
      if (transition.selector.observation) continue;
      if (!activationUnlocked(transition.activation, build)) continue;
      if (eventMatches(transition.selector, event, actorId, 'target') !== true) continue;
      if (transition.predicate) {
        const predResult = evaluateLocalPredicate(
          transition.predicate.formula,
          transition.predicate.bindings,
          bundle,
          project,
          actorId,
          build,
          t,
          stateDefs,
        );
        if (predResult !== true) continue;
      }

      for (const update of transition.updates) {
        const stateDef = stateDefs.get(update.state);
        if (!stateDef || update.operation === 'unknown') continue;
        if (update.operation === 'clear') {
          if (existingNumericKeys.has(numericDedupeKey(actorId, update.state, parentId, t))) {
            continue;
          }
          trimStateOverridesAt(project, actorId, update.state, t);
          for (const exp of stateDef.expireUpdates) {
            trimStateOverridesAt(project, actorId, exp.state, t);
          }
          continue;
        }

        const durationMs = resolveStateDurationMs(stateDef.duration, bundle, build, talentRank);
        const endMs = durationMs !== undefined ? Math.min(MAX_TIMELINE_MS, t + durationMs) : undefined;
        if (endMs !== undefined && endMs <= t) continue;

        if (update.operation === 'set') {
          if (update.value?.kind !== 'literal') continue;
          const dedupeKey = setDedupeKey(actorId, update.state, parentId, t, update.value.value);
          if (existingSetKeys.has(dedupeKey)) continue;
          const inserted = upsertSpawnedStateOverride(
            project,
            {
              actor: actorId,
              stateKey: update.state,
              startMs: t,
              ...(endMs !== undefined ? { endMs } : {}),
              parentId,
              value: update.value.value,
            },
            usedIds,
          );
          if (inserted) {
            spawnedIds.add(inserted.id);
            if (stateDef.expireUpdates.length > 0 && inserted.endMs !== undefined) {
              for (const exp of stateDef.expireUpdates) {
                const pair = stringPairKey(actorId, exp.state);
                const existingCap = expireCaps.get(pair);
                if (existingCap === undefined || inserted.endMs < existingCap) {
                  expireCaps.set(pair, inserted.endMs);
                }
              }
            }
          }
          continue;
        }

        if (stateDef.type.kind !== 'quantity') continue;
        const delta = update.value?.kind === 'literal'
          ? (update.value.value.kind === 'quantity' ? update.value.value.value : undefined)
          : (update.value?.kind === 'input' && update.value.scope === 'event'
              ? readEventNumericInput(record, update.value.key)
              : undefined);
        if (delta === undefined || !Number.isFinite(delta)) continue;

        const dedupeKey = numericDedupeKey(actorId, update.state, parentId, t);
        if (existingNumericKeys.has(dedupeKey)) continue;

        const fallback = stateDef.inactiveValue;
        const currentValue = readActiveStateValue(project, actorId, update.state, t, fallback);
        const currentNum = currentValue.kind === 'quantity'
          ? currentValue.value
          : (fallback.kind === 'quantity' ? fallback.value : 0);
        let nextNum = update.operation === 'add' ? currentNum + delta : Math.max(0, currentNum - delta);
        if (stateDef.capacity !== null) nextNum = Math.min(stateDef.capacity, nextNum);
        nextNum = Math.max(0, nextNum);
        if (stateDef.type.unit === 'count' || stateDef.type.unit === 'milliseconds' || stateDef.type.integer) {
          nextNum = Math.round(nextNum);
        }

        if (
          update.operation === 'consume'
          && nextNum <= 0
          && (fallback.kind !== 'quantity' || fallback.value === 0)
        ) {
          trimStateOverridesAt(project, actorId, update.state, t);
          continue;
        }

        const inserted = upsertSpawnedStateOverride(
          project,
          {
            actor: actorId,
            stateKey: update.state,
            startMs: t,
            ...(endMs !== undefined ? { endMs } : {}),
            parentId,
            value: { kind: 'quantity', unit: stateDef.type.unit, value: nextNum },
          },
          usedIds,
        );
        if (inserted) spawnedIds.add(inserted.id);
      }
    }

    if (expireCaps.size > 0) {
      for (const [pair, capMs] of expireCaps.entries()) {
        const sep = pair.indexOf(':');
        const actorLen = Number(pair.slice(0, sep));
        const capActor = pair.slice(sep + 1, sep + 1 + actorLen);
        const capState = pair.slice(sep + 2 + actorLen);
        trimStateOverridesAt(project, capActor, capState, capMs, { dropAtStart: false });
      }
    }
  }

  if (!spawnedIds.size) return [];
  return (project.stateOverrides ?? []).filter(entry => spawnedIds.has(entry.id));
}
