import { presetDerivedHit } from '../calculation/project/condition-presets';
import {
  characterHitRef,
  DEFAULT_PROJECT_TIMING,
  definitionKey,
  derivedSourceKey,
  findBuildHit,
  OPTIMAL_ACTION_DELAYS_MS,
  type ActionDelayKey,
  type ActionDelaysMs,
  type ActionKind,
  type ActionParticleDeclaration,
  type ActionSummonCadence,
  type CancelActionKind,
  type DerivedRecordSource,
  type Project,
  type ProjectTimingSettings,
  type ScheduledActionSummary,
  type ScheduledParticleEvent,
  type TimelineConflictField,
  type TimelineExpansionConflict,
  type TimelineScheduleReport,
  type TimelineTimingGap,
  type TimingSource,
} from '@leyline/schema';
import { compiledData } from '../calculation/core/compile';
import { buffTriggerMatches } from '../calculation/runtime/effects';
import { declaredHitTimings, timeDirectHits, type DirectHitTiming } from './direct-hit-timing';
import { attackSpeedFrame, readAttackSpeedMultiplier, clampAttackSpeed, hasPotentialAttackSpeedModifier } from '../calculation/project/attack-speed';
import { applyCastWindows, prepareProjectRuntime, projectCalculationEvent } from '../calculation/project/project';
import { buildActionWarningsFromCombatChanges, resolveCombatChanges } from '../calculation/project/combat-changes';
import {
  takeParticleTrigger,
  particleCooldownKey,
  inferActionKind,
  mergeActionVariantSpec,
  resolveActionParticleDeclaration,
  resolveCharacterActionDef,
  type ActionDefResolution,
} from '../calculation/project/action-resolution';
import { resolveActionTiming } from './generic-timing';
import { createManualHitIndex, reconcileManualHitsForAction, type ScheduledHitSlotDescriptor } from './hit-reconciliation';
import { ClockBand, createJumpingClock } from './jumping-clock';
import { resolveFallbackHits } from './fallback-hits';

export const TIMELINE_MAX_MS = 3600000;
const MAX_SCHEMA_ID_LENGTH = 160;

type TimelineRecord = Project['timeline'][number];

function hashIdPart(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ ch, 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(36)}-${h2.toString(36)}`;
}

function boundedIdPrefix(prefix: string, rawKey: string, reserveSuffixLen = 12): string {
  const full = `${prefix}-${rawKey}`;
  if (full.length <= MAX_SCHEMA_ID_LENGTH - reserveSuffixLen) return full;
  const hash = hashIdPart(rawKey);
  const keepLen = Math.max(8, MAX_SCHEMA_ID_LENGTH - reserveSuffixLen - prefix.length - hash.length - 2);
  return `${prefix}-${rawKey.slice(0, keepLen)}-${hash}`;
}

function boundedDefinitionId(raw: string): string {
  if (raw.length <= MAX_SCHEMA_ID_LENGTH) return raw;
  const hash = hashIdPart(raw);
  const keepLen = Math.max(8, MAX_SCHEMA_ID_LENGTH - hash.length - 1);
  return `${raw.slice(0, keepLen)}-${hash}`;
}

/** Safe plain-JSON clone that works on reactive Proxy inputs without throwing DataCloneError. */
function clonePlain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function clampMs(ms: number): number {
  if (!Number.isFinite(ms)) return 0;
  return Math.max(0, Math.min(TIMELINE_MAX_MS, Math.round(ms)));
}

function delayKeyForAction(kind: ActionKind): ActionDelayKey | null {
  switch (kind) {
    case 'swap': return 'swap';
    case 'skill': return 'skill';
    case 'burst': return 'burst';
    case 'normal': return 'attack';
    case 'charged': return 'charge';
    case 'aim': return 'aim';
    case 'dash': return 'dash';
    case 'jump': return 'jump';
    default: return null;
  }
}

function toCancelKind(kind: ActionKind): CancelActionKind | undefined {
  return kind === 'other' ? undefined : kind;
}

/**
 * Compute transition delay in ms between consecutive actions.
 * - `optimal` mode: always 0.
 * - Explicit `swap` actions carry swap delay as their own duration (no double-counting).
 * - Implicit actor transitions apply `delaysMs.swap`.
 * - Same-actor `N->N` and `N->C` transitions are exempt when `inputBufferExemptions !== false`.
 */
export function computeTransitionDelayMs(params: {
  timing: ProjectTimingSettings;
  prevActorId?: string;
  prevKind?: ActionKind;
  nextActorId: string;
  nextKind: ActionKind;
}): number {
  const { timing, prevActorId, prevKind, nextActorId, nextKind } = params;
  if (timing.mode === 'optimal') return 0;
  const delays: ActionDelaysMs = timing.delaysMs;
  if (!prevActorId) return 0;
  if (nextKind === 'swap' || prevKind === 'swap') return 0;
  if (prevActorId !== nextActorId) return Math.max(0, Math.round(delays.swap));
  const exemptions = timing.inputBufferExemptions !== false;
  if (exemptions && prevKind === 'normal' && (nextKind === 'normal' || nextKind === 'charged')) {
    return 0;
  }
  const key = delayKeyForAction(nextKind);
  return key ? Math.max(0, Math.round(delays[key])) : 0;
}

export interface ExpandTimelineOptions {
  /** Optional timing settings override; defaults to project.timing or DEFAULT_PROJECT_TIMING. */
  timing?: ProjectTimingSettings;
  /** Optional real-time attack speed reader (returns multiplier e.g. 1.0, 1.15). */
  readAttackSpeed?: (actorId: string, timeMs: number, kind?: ActionKind) => number | undefined;
  /** Whether to materialize derived damage records into project.timeline (defaults true). */
  materializeHits?: boolean;
  /** Whether to deep-clone the input project before expansion (defaults true for proxy safety). */
  cloneInput?: boolean;
  /**
   * Whether to settle cooldown/energy warnings via combat-changes at the end of expansion (defaults true).
   * evaluateTimeline passes false and projects warnings from evaluateDependencyGraph's authoritative pass.
   */
  settleResources?: boolean;
  /** Optional per-action next-cancel-kind override (used by sequential quick-input to query exact scheduler timing). */
  nextKindOverrides?: ReadonlyMap<string, CancelActionKind>;
}

export interface ExpandTimelineResult {
  project: Project;
  schedule: TimelineScheduleReport;
}

interface ActionWorkItem {
  id: string;
  actor: string;
  actionId?: string;
  skillId?: string;
  kind: ActionKind;
  variant?: string;
  timeMs: number;
  order: number;
  durationOverrideMs?: number;
  resolution: ActionDefResolution;
}

function collectRelevantSpeedEffectKeys(data: NonNullable<ReturnType<typeof compiledData>>): Set<string> {
  const relevantAttrs = new Set<string>([
    definitionKey({ namespace: 'builtin', id: 'attribute.normalAttackSpeed' }),
    definitionKey({ namespace: 'builtin', id: 'attribute.chargedAttackSpeed' }),
  ]);
  const relevantEffects = new Set<string>();
  const scanBinding = (binding: import('@leyline/schema').CalculationBinding | undefined): boolean => {
    if (!binding) return false;
    let added = false;
    if (binding.kind === 'attribute') {
      const attrKey = definitionKey(binding.key);
      if (!relevantAttrs.has(attrKey)) {
        relevantAttrs.add(attrKey);
        added = true;
      }
    } else if (binding.kind === 'formula') {
      for (const child of Object.values(binding.inputs)) {
        if (scanBinding(child)) added = true;
      }
    }
    return added;
  };
  let grew = true;
  while (grew) {
    grew = false;
    for (const [effectKey, effect] of data.effects.entries()) {
      if (relevantEffects.has(effectKey)) continue;
      if (effect.target.kind === 'attribute' && relevantAttrs.has(definitionKey(effect.target.attribute))) {
        relevantEffects.add(effectKey);
        grew = true;
        scanBinding(effect.value);
        scanBinding(effect.predicate);
      }
    }
  }
  return relevantEffects;
}

interface AttackSpeedReader {
  active: boolean;
  read: (
    actorId: string,
    timeMs: number,
    kind: ActionKind | undefined,
    liveRecords: readonly TimelineRecord[],
  ) => number;
}

function createAttackSpeedReader(project: Project): AttackSpeedReader {
  if (!hasPotentialAttackSpeedModifier(project)) {
    return { active: false, read: () => 1 };
  }
  const prepared = project.candidate.actors.some(actor => actor.build)
    ? prepareProjectRuntime(project)
    : undefined;
  if (!prepared?.ok) return { active: false, read: () => 1 };
  const { runtime } = prepared;
  const data = compiledData(runtime.team.program);
  if (!data) return { active: false, read: () => 1 };

  const hasNormal = data.attributes.has(definitionKey({ namespace: 'builtin', id: 'attribute.normalAttackSpeed' }));
  const hasCharged = data.attributes.has(definitionKey({ namespace: 'builtin', id: 'attribute.chargedAttackSpeed' }));
  if (!hasNormal && !hasCharged) return { active: false, read: () => 1 };

  const relevantEffectKeys = collectRelevantSpeedEffectKeys(data);
  const prunedActors = runtime.context.actors.map(actor => ({
    ...actor,
    effects: actor.effects.filter(ref => relevantEffectKeys.has(definitionKey(ref))),
  }));
  const keptEffectPairs: { ownerId: string; definition: import('@leyline/schema').EffectDefinition }[] = [];
  const chargeCategories = new Set<string>();
  for (const actor of prunedActors) {
    for (const ref of actor.effects) {
      const def = data.effects.get(definitionKey(ref));
      if (!def) continue;
      keptEffectPairs.push({ ownerId: actor.id, definition: def });
      if (def.charges) {
        for (const cat of def.charges.categories) chargeCategories.add(cat);
      }
    }
  }
  const actorsById = new Map(project.candidate.actors.map(entry => [entry.id, entry]));
  const projectedEventCache = new WeakMap<TimelineRecord, import('@leyline/schema').CalculationEvent>();
  const eventRelevantCache = new WeakMap<TimelineRecord, boolean>();
  const projectCached = (record: TimelineRecord) => {
    let cached = projectedEventCache.get(record);
    if (!cached) {
      cached = projectCalculationEvent(record, runtime.builds.get(record.actor), undefined, project.combatBaseline);
      projectedEventCache.set(record, cached);
    }
    return cached;
  };
  const isSpeedRelevantRecord = (record: TimelineRecord, event: import('@leyline/schema').CalculationEvent): boolean => {
    const cached = eventRelevantCache.get(record);
    if (cached !== undefined) return cached;
    let relevant = false;
    if (record.fieldSwitch || record.kind === 'action') {
      relevant = true;
    } else if (record.confirmedBuff || record.aura || (event.subjectFacts && event.subjectFacts.length > 0)) {
      relevant = true;
    } else if (Object.keys(event.facts).length > 0) {
      relevant = true;
    } else if (event.kind === 'hit' && event.category && chargeCategories.has(event.category)) {
      relevant = true;
    } else {
      for (let i = 0; i < keptEffectPairs.length; i++) {
        const pair = keptEffectPairs[i];
        if (buffTriggerMatches(pair.definition, event, pair.ownerId, 'target') !== false) {
          relevant = true;
          break;
        }
      }
    }
    eventRelevantCache.set(record, relevant);
    return relevant;
  };

  const probeId = '__scheduler_attack_speed_probe__';

  return {
    active: true,
    read: (actorId, timeMs, kind, liveRecords) => {
      const attrId = kind === 'charged'
        ? (hasCharged ? 'attribute.chargedAttackSpeed' : undefined)
        : kind === 'normal'
          ? (hasNormal ? 'attribute.normalAttackSpeed' : undefined)
          : undefined;
      if (!attrId) return 1;

      let maxSameMsOrder = -1;
      const keptRecords: TimelineRecord[] = [];
      const keptIds = new Set<string>();
      for (let i = 0; i < liveRecords.length; i++) {
        const rec = liveRecords[i];
        if (rec.timeMs === timeMs && rec.order > maxSameMsOrder) maxSameMsOrder = rec.order;
        const ev = projectCached(rec);
        if (isSpeedRelevantRecord(rec, ev)) {
          keptRecords.push(rec);
          keptIds.add(rec.id);
        }
      }
      const liveEvents: import('@leyline/schema').CalculationEvent[] = [];
      for (let i = 0; i < keptRecords.length; i++) {
        const ev = projectCached(keptRecords[i]);
        if (ev.sourceEventIds.length && ev.sourceEventIds.some(id => !keptIds.has(id))) {
          liveEvents.push({ ...ev, sourceEventIds: ev.sourceEventIds.filter(id => keptIds.has(id)) });
        } else {
          liveEvents.push(ev);
        }
      }
      const probeOrder = maxSameMsOrder + 1;
      liveEvents.push({
        id: probeId,
        kind: 'state-change',
        actorId,
        targetIds: [],
        timeMs,
        order: probeOrder,
        sourceEventIds: [],
        facts: {},
      });
      const queryContext = { ...runtime.context, actors: prunedActors, events: liveEvents };
      const actorDef = actorsById.get(actorId)?.character ?? `${actorId}-character`;
      applyCastWindows(
        {
          ...project,
          timeline: [...keptRecords, { id: probeId, actor: actorId, kind: 'state-change', definition: actorDef, timeMs, order: probeOrder }],
        },
        queryContext,
      );

      return readAttackSpeedMultiplier(runtime.team.program, queryContext, actorId, probeId, attrId,
        attackSpeedFrame(actorsById.get(actorId), kind));
    },
  };
}

function buildActionWorkItems(project: Project): ActionWorkItem[] {
  const actorsById = new Map(project.candidate.actors.map(actor => [actor.id, actor]));
  const actionStatesByActor = new Map((project.actionStates ?? []).map(state => [state.actorId, state.actions.actions]));

  return [...project.timeline]
    .filter(record => (record.kind === 'action' || Boolean(record.fieldSwitch)) && record.provenance !== 'derived')
    .sort((a, b) => a.timeMs - b.timeMs || a.order - b.order || a.id.localeCompare(b.id))
    .map(record => {
      const actor = actorsById.get(record.actor);
      const build = actor?.build;
      const talent = build?.character.talents.find(t => t.id === record.skillId);
      const preliminaryKind = inferActionKind({
        actionKind: record.actionKind,
        actionVariant: record.actionVariant,
        fieldSwitch: Boolean(record.fieldSwitch),
        talentCategory: talent?.category,
      });
      const resolution = resolveCharacterActionDef(actionStatesByActor.get(record.actor), {
        actionId: record.actionId,
        skillId: record.skillId,
        kind: preliminaryKind,
        variant: record.actionVariant,
        ascension: build?.ascension,
        constellation: build?.constellation,
      });
      const actionDef = resolution.action;
      const kind = inferActionKind({
        actionKind: record.actionKind,
        actionVariant: record.actionVariant,
        fieldSwitch: Boolean(record.fieldSwitch),
        talentCategory: talent?.category,
        actionDefKind: actionDef?.kind,
      });
      return {
        id: record.id,
        actor: record.actor,
        actionId: record.actionId ?? actionDef?.id,
        skillId: record.skillId ?? actionDef?.skillId ?? talent?.id,
        kind,
        variant: record.actionVariant,
        timeMs: clampMs(record.timeMs),
        order: record.order,
        durationOverrideMs: record.durationOverrideMs,
        resolution,
      };
    });
}

type SummonStepOutcome =
  | { kind: 'next'; nextTickMs: number }
  | { kind: 'unknown'; reason: string }
  | { kind: 'stop' };

/** Shared single-step interval resolver used by both nominal tick precomputation and jumping-clock TICK scheduling. */
function stepSummonInterval(params: {
  cadenceId: string;
  currentTickMs: number;
  nextOrdinal: number;
  cap: number;
  rawIntervals?: readonly (number | null)[];
  fixedInterval?: number | null;
}): SummonStepOutcome {
  const { cadenceId, currentTickMs, nextOrdinal, cap, rawIntervals, fixedInterval } = params;
  if (nextOrdinal >= cap) return { kind: 'stop' };
  if (rawIntervals?.length) {
    const intervalIdx = (nextOrdinal - 1) % rawIntervals.length;
    const step = rawIntervals[intervalIdx];
    if (step === null) {
      return {
        kind: 'unknown',
        reason: `召唤物节拍 ${cadenceId} 第 ${intervalIdx + 1} 段间隔未测定（null），已保留前 ${nextOrdinal} 次可确定跳伤并停止后续推导`,
      };
    }
    if (step <= 0) return { kind: 'stop' };
    const nextTickMs = clampMs(currentTickMs + step);
    return nextTickMs > currentTickMs ? { kind: 'next', nextTickMs } : { kind: 'stop' };
  }
  if (fixedInterval === null || fixedInterval === undefined) {
    return {
      kind: 'unknown',
      reason: `召唤物节拍 ${cadenceId} 间隔（intervalMs）未测定，已保留前 ${nextOrdinal} 次可确定跳伤并停止后续推导`,
    };
  }
  if (fixedInterval <= 0) return { kind: 'stop' };
  const nextTickMs = clampMs(currentTickMs + fixedInterval);
  return nextTickMs > currentTickMs ? { kind: 'next', nextTickMs } : { kind: 'stop' };
}

function summonHitSlot(cadence: ActionSummonCadence, ordinal: number) {
  const shared = cadence.sharedSlot;
  return { slotKey: 'summon:' + (shared?.key ?? cadence.id), ordinal: shared ? ordinal * shared.stride + shared.offset : ordinal };
}

function computeNominalSummonTickTimes(params: {
  cadenceId: string;
  firstTickMs: number;
  endMs: number;
  cap: number;
  rawIntervals?: readonly (number | null)[];
  fixedInterval?: number | null;
  startOrdinal?: number;
}): { ticks: { ordinal: number; timeMs: number }[]; stoppedAtUnknownInterval: boolean } {
  const ticks: { ordinal: number; timeMs: number }[] = [];
  let ordinal = params.startOrdinal ?? 0;
  let tickTimeMs = params.firstTickMs;
  let stoppedAtUnknownInterval = false;
  while (tickTimeMs < params.endMs && ordinal < params.cap) {
    ticks.push({ ordinal, timeMs: tickTimeMs });
    ordinal++;
    const step = stepSummonInterval({
      cadenceId: params.cadenceId,
      currentTickMs: tickTimeMs,
      nextOrdinal: ordinal,
      cap: params.cap,
      rawIntervals: params.rawIntervals,
      fixedInterval: params.fixedInterval,
    });
    if (step.kind === 'unknown') {
      stoppedAtUnknownInterval = true;
      break;
    }
    if (step.kind === 'stop') break;
    tickTimeMs = step.nextTickMs;
  }
  return { ticks, stoppedAtUnknownInterval };
}

/**
 * Re-assign dense `order` values within each timestamp bucket so same-ms clock priority
 * (`EXPIRE -> TICK -> LAND -> ACT`, with causal 0-offset hits after their ACT)
 * propagates cleanly into `project.timeline` and `evaluateDependencyGraph`.
 */
function normalizeSameMillisecondOrder(
  records: TimelineRecord[],
  clockOrderById: ReadonlyMap<string, number>,
  clockExecutedTimeById: ReadonlyMap<string, number>,
): TimelineRecord[] {
  const byTime = new Map<number, TimelineRecord[]>();
  for (const record of records) {
    const bucket = byTime.get(record.timeMs) ?? [];
    bucket.push(record);
    byTime.set(record.timeMs, bucket);
  }

  const sortedTimes = [...byTime.keys()].sort((a, b) => a - b);
  const result: TimelineRecord[] = [];

  for (const timeMs of sortedTimes) {
    const bucket = byTime.get(timeMs)!;
    if (bucket.length === 1) {
      result.push(bucket[0]);
      continue;
    }

    const bucketIds = new Set(bucket.map(r => r.id));
    const actionIds = new Set(bucket.filter(r => r.kind === 'action').map(r => r.id));
    const hasClockOrder = bucket.some(record => clockOrderById.has(record.id));

    // Separate non-action observations (15) < prior/external LAND & derived particles (20) < ACT & same-ms zero-offset derived hits (30).
    const bandOf = (rec: TimelineRecord): number => {
      if (rec.kind === 'damage') {
        return rec.derivedFrom && bucketIds.has(rec.derivedFrom.actionRecordId) ? 30 : 20;
      }
      if (rec.derivedParticle) return 20;
      if (rec.kind === 'action' || rec.fieldSwitch) return 30;
      return 15;
    };

    const sortRank = (rec: TimelineRecord): [number, number, number, number] => {
      const band = bandOf(rec);
      const ranAtThisMs = clockOrderById.has(rec.id) && clockExecutedTimeById.get(rec.id) === timeMs;
      return ranAtThisMs
        ? [band, 0, clockOrderById.get(rec.id)!, rec.order]
        : [band, 1, rec.order, 0];
    };

    const ordered = [...bucket].sort((a, b) => {
      if (!hasClockOrder) return a.order - b.order || a.id.localeCompare(b.id);
      const ra = sortRank(a);
      const rb = sortRank(b);
      return (ra[0] - rb[0]) || (ra[1] - rb[1]) || (ra[2] - rb[2]) || (ra[3] - rb[3]) || a.id.localeCompare(b.id);
    });

    // Kahn's algorithm. The smallest original rank wins whenever several records are ready.
    const rank = new Map(ordered.map((record, index) => [record.id, index]));
    const children = ordered.map(() => [] as number[]);
    const indegree = ordered.map((record, index) => {
      const dependencies = new Set([
        record.derivedFrom?.actionRecordId, record.damage?.capture?.recordId, record.particleSource,
        ...(record.summon?.nearby ?? []), record.summon?.replace,
        ...(record.sourceEventIds ?? []).filter(id => actionIds.has(id)),
      ]);
      let count = 0;
      for (const id of dependencies) {
        if (!id) continue;
        const parent = rank.get(id);
        if (parent === undefined) continue;
        children[parent].push(index);
        count++;
      }
      return count;
    });
    if (!hasClockOrder && indegree.every(count => count === 0)) {
      result.push(...ordered);
      continue;
    }

    const ready = ordered.map((_, i) => i).filter(i => indegree[i] === 0).reverse();
    const sorted: TimelineRecord[] = [];
    while (ready.length) {
      const index = ready.pop()!;
      sorted.push(ordered[index]);
      for (const child of children[index]) {
        if (--indegree[child] !== 0) continue;
        let left = 0, right = ready.length;
        while (left < right) {
          const mid = (left + right) >>> 1;
          if (ready[mid] > child) left = mid + 1;
          else right = mid;
        }
        ready.splice(left, 0, child);
      }
    }
    // Retain blocked records so reference diagnostics can identify the cyclic edges.
    for (const [i, record] of ordered.entries()) if (indegree[i] > 0) sorted.push(record);
    for (const [order, record] of sorted.entries()) result.push({ ...record, order });
  }

  return result;
}

function isStrictlyBefore(source: TimelineRecord, dependent: TimelineRecord): boolean {
  return source.timeMs < dependent.timeMs || (source.timeMs === dependent.timeMs && source.order < dependent.order);
}

/**
 * Inspect surviving records after re-expansion for dangling or out-of-order references
 * (e.g. a manual particle pickup whose referenced derived summon hit was replaced).
 */
function detectTimelineReferenceConflicts(timeline: readonly TimelineRecord[]): TimelineExpansionConflict[] {
  const byId = new Map<string, TimelineRecord>();
  for (const record of timeline) byId.set(record.id, record);

  const conflicts: TimelineExpansionConflict[] = [];

  for (const record of timeline) {
    const missingFields = new Set<TimelineConflictField>();
    const missingRefs = new Set<string>();
    const orderFields = new Set<TimelineConflictField>();
    const orderRefs = new Set<string>();

    const checkRef = (field: TimelineConflictField, refId: string, requireBefore: boolean) => {
      const target = byId.get(refId);
      if (!target || target.id === record.id) {
        missingFields.add(field);
        missingRefs.add(refId);
        return;
      }
      if (requireBefore && !isStrictlyBefore(target, record)) {
        orderFields.add(field);
        orderRefs.add(refId);
      }
    };

    if (record.particleSource) {
      checkRef('particleSource', record.particleSource, true);
    }
    if (record.sourceEventIds) {
      for (const refId of record.sourceEventIds) {
        const source = byId.get(refId);
        checkRef('sourceEventIds', refId, source?.kind === 'action' && source.timeMs === record.timeMs);
      }
    }
    if (record.damage?.capture?.recordId) {
      checkRef('damage.capture.recordId', record.damage.capture.recordId, true);
    }
    if (record.summon) {
      for (const refId of record.summon.nearby) {
        checkRef('summon.nearby', refId, true);
      }
      if (record.summon.replace) {
        checkRef('summon.replace', record.summon.replace, true);
      }
    }
    if (record.derivedFrom) {
      const parent = record.derivedFrom.actionRecordId;
      checkRef('derivedFrom.actionRecordId', parent, byId.get(parent)?.timeMs === record.timeMs);
    }

    if (missingRefs.size > 0) {
      const fields = [...missingFields];
      const referencedIds = [...missingRefs];
      conflicts.push({
        kind: 'missing-reference',
        recordId: record.id,
        actorId: record.actor,
        timeMs: record.timeMs,
        fields,
        referencedIds,
        message: `记录 ${record.id}（${record.timeMs} ms）的 ${fields.join(' / ')} 引用了已消失的派生记录 ${referencedIds.join('、')}，无法无损保留`,
      });
    }
    if (orderRefs.size > 0) {
      const fields = [...orderFields];
      const referencedIds = [...orderRefs];
      conflicts.push({
        kind: 'reference-order',
        recordId: record.id,
        actorId: record.actor,
        timeMs: record.timeMs,
        fields,
        referencedIds,
        message: `记录 ${record.id}（${record.timeMs} ms）的 ${fields.join(' / ')} 早于其引用来源 ${referencedIds.join('、')}，请先调整时刻后再重展开`,
      });
    }
  }

  return conflicts;
}

interface ResolvedTickParticle {
  declIndex: number;
  decl: ActionParticleDeclaration;
  resolved: Extract<ReturnType<typeof resolveActionParticleDeclaration>, { ok: true }>;
  icdKey: string;
}

interface ActiveSummonInstance {
  summonKey: string;
  token: number;
  actorId: string;
  actionRecordId: string;
  skillId?: string;
  kind: ActionKind;
  endMs: number;
  cadence: ActionSummonCadence;
  actionId?: string;
  cap: number;
  tickIndex: number;
  rawIntervals?: readonly (number | null)[];
  fixedInterval?: number | null;
  nextTickMs: number | null;
  restartDelayMs: number;
  tickScheduled: boolean;
  reportedUnknownInterval: boolean;
  tickParticles: ResolvedTickParticle[];
}

interface PreparedSummon {
  cadence: ActionSummonCadence;
  summonKey: string;
  spawnMs: number;
  endMs: number;
  firstTickMs: number;
  cap: number;
  rawIntervals?: readonly (number | null)[];
  fixedInterval?: number | null;
  nominalTicks: { ordinal: number; timeMs: number }[];
  strictlySingleTick: boolean;
}

/**
 * Pure TypeScript discrete-event jumping clock action expander (free-anchor model).
 *
 * - Keeps every player-authored action at its explicit absolute `timeMs` (no ripple pushing or pin locks).
 * - Uses binary min-heap with strict same-ms band ordering: EXPIRE -> TICK -> LAND -> ACT.
 * - Preserves explicit user overrides on derived records (`timeOverrideMs`, `crit`, `reaction`, `facts`, valid `capture`)
 *   keyed by stable `derivedFrom: { actionRecordId, slotKey, ordinal }`.
 */
export function expandTimelineActions(inputProject: Project, options: ExpandTimelineOptions = {}): ExpandTimelineResult {
  const project: Project = options.cloneInput === false
    ? {
        ...inputProject,
        definitions: clonePlain(inputProject.definitions),
        timeline: clonePlain(inputProject.timeline),
        objective: clonePlain(inputProject.objective),
      }
    : clonePlain(inputProject);

  const items = buildActionWorkItems(project);
  const timing: ProjectTimingSettings = options.timing ?? project.timing ?? {
    ...DEFAULT_PROJECT_TIMING,
    delaysMs: { ...DEFAULT_PROJECT_TIMING.delaysMs },
  };
  const effectiveTiming: ProjectTimingSettings = timing.mode === 'optimal'
    ? { ...timing, delaysMs: { ...OPTIMAL_ACTION_DELAYS_MS } }
    : { ...timing, delaysMs: { ...timing.delaysMs } };
  const materializeHits = options.materializeHits !== false;

  const clock = createJumpingClock(0);
  const actorsById = new Map(project.candidate.actors.map(actor => [actor.id, actor]));
  const speedReader = options.readAttackSpeed ? undefined : createAttackSpeedReader(project);
  const suppressedDerivedKeys = new Set((project.suppressedDerivedSlots ?? []).map(derivedSourceKey));

  const existingDerivedByKey = new Map<string, TimelineRecord>();
  const manualRecords: TimelineRecord[] = [];
  for (const record of project.timeline) {
    if (record.provenance === 'derived' && record.derivedFrom) {
      existingDerivedByKey.set(derivedSourceKey(record.derivedFrom), record);
    } else {
      manualRecords.push(record);
    }
  }
  const manualById = new Map(manualRecords.map(record => [record.id, record]));

  const adoptedManualIds = new Set<string>();
  const adoptedManualByKey = new Map<string, TimelineRecord>();
  const materializedManualIds = new Set<string>();
  const knownActionIds = new Set<string>([
    ...items.map(item => item.id),
    ...manualRecords.filter(record => record.kind === 'action').map(record => record.id),
  ]);
  const manualHitIndex = createManualHitIndex(manualRecords, knownActionIds);
  const nonActionManualSorted = manualRecords
    .filter(record => record.kind !== 'action' && !record.fieldSwitch)
    .sort((a, b) => a.timeMs - b.timeMs || a.order - b.order || a.id.localeCompare(b.id));
  let nonActionCursor = 0;
  const activeNonActionManual: TimelineRecord[] = [];
  const executedActionRecords: TimelineRecord[] = [];

  const activeSummons = new Map<string, ActiveSummonInstance[]>();
  const activeSummonModes = new Set<string>();
  const modeKey = (actorId: string, mode: string) => JSON.stringify([actorId, mode]);
  const particleIcdReady = new Map<string, number>();
  let summonTokenSeq = 0;

  const usedIds = new Set<string>([
    ...manualRecords.map(r => r.id),
    ...[...existingDerivedByKey.values()].map(r => r.id),
  ]);
  let derivedIdSeq = 0;
  const allocateDerivedId = (actionRecordId: string): string => {
    const prefix = boundedIdPrefix('derived', actionRecordId, 12);
    let candidate = `${prefix}-${++derivedIdSeq}`;
    while (usedIds.has(candidate)) candidate = `${prefix}-${++derivedIdSeq}`;
    usedIds.add(candidate);
    return candidate;
  };

  const summaries: ScheduledActionSummary[] = [];
  const gaps: TimelineTimingGap[] = [];
  const particles: ScheduledParticleEvent[] = [];
  const derivedRecords: TimelineRecord[] = [];
  const actionTimingSources = new Map<string, TimingSource>();
  const clockOrderById = new Map<string, number>();
  const clockExecutedTimeById = new Map<string, number>();
  const lockedActions = new Set<string>();
  let clockOrderSeq = 0;
  let derivedOrderCounter = Math.max(0, ...manualRecords.map(r => r.order)) + 1;

  const definitions = [...project.definitions];

  const resolveExistingForSlot = (actionRecordId: string, slotKey: string, ordinal: number): TimelineRecord | undefined => {
    const key = derivedSourceKey({ actionRecordId, slotKey, ordinal });
    return existingDerivedByKey.get(key) ?? adoptedManualByKey.get(key);
  };

  const resolveDerivedFinalTimeMs = (
    actionRecordId: string,
    slotKey: string,
    ordinal: number,
    nominalTimeMs: number,
  ): number => {
    const previous = resolveExistingForSlot(actionRecordId, slotKey, ordinal);
    if (previous?.timeOverrideMs !== undefined) return clampMs(previous.timeOverrideMs);
    if (previous && previous.provenance !== 'derived') return clampMs(previous.timeMs);
    return clampMs(nominalTimeMs);
  };

  const materializeDerivedHit = (params: {
    actionRecordId: string;
    actorId: string;
    slotKey: string;
    ordinal: number;
    nominalTimeMs: number;
    scheduledAtMs?: number;
    hitId: string;
    timingSource: TimingSource;
    actionId?: string;
    clockSeq: number;
  }) => {
    if (!materializeHits) return;
    const actor = actorsById.get(params.actorId);
    const build = actor?.build;
    if (!build) return;
    const hitRef = characterHitRef(build.character, params.hitId);
    const foundHit = findBuildHit(build, hitRef);
    if (!foundHit) return;

    const derivedFrom: DerivedRecordSource = {
      actionRecordId: params.actionRecordId,
      slotKey: params.slotKey,
      ordinal: params.ordinal,
    };
    if (suppressedDerivedKeys.has(derivedSourceKey(derivedFrom))) return;

    const previous = resolveExistingForSlot(params.actionRecordId, params.slotKey, params.ordinal);
    const wasManualRecord = Boolean(previous && previous.provenance !== 'derived');
    const nominalMs = clampMs(params.nominalTimeMs);
    const finalTimeMs = resolveDerivedFinalTimeMs(params.actionRecordId, params.slotKey, params.ordinal, nominalMs);

    const id = previous?.id ?? allocateDerivedId(params.actionRecordId);
    usedIds.add(id);
    if (wasManualRecord) materializedManualIds.add(id);
    clockOrderById.set(id, params.clockSeq);
    clockExecutedTimeById.set(id, clampMs(params.scheduledAtMs ?? finalTimeMs));

    const defaultDamageDefId = boundedDefinitionId(`${params.actorId}-real-damage`);
    const damageDefId = definitions.some(def => def.id === defaultDamageDefId)
      ? defaultDamageDefId
      : (definitions.find(def => def.nodes.some(node => node.op === 'game-damage'))?.id ?? defaultDamageDefId);
    if (!definitions.some(def => def.id === damageDefId)) {
      definitions.push({
        id: damageDefId,
        name: `${actor?.name ?? build.character.identity.name} 真实技能伤害`,
        version: build.dataVersion,
        source: { kind: build.character.origin === 'builtin' ? 'preset' : 'user', reference: build.dataVersion, verified: build.character.origin === 'builtin' },
        nodes: [{ id: 'real-damage', op: 'game-damage' }],
        damage: 'real-damage',
        effects: [],
      });
    }

    const parentAction = manualById.get(params.actionRecordId);
    const parentTimeMs = parentAction?.timeMs;
    const parentPrecedesHit = parentTimeMs !== undefined && finalTimeMs >= parentTimeMs;
    const snapshot = foundHit.hit.snapshot;
    let autoCapture: NonNullable<NonNullable<TimelineRecord['damage']>['capture']> | undefined;
    if (snapshot && parentAction?.kind === 'action' && parentAction.skillId === snapshot.sourceSkillId && parentPrecedesHit) {
      if (snapshot.sourceKind === 'capture-only') {
        // All ticks from one cast share the same independently editable snapshot anchor.
        const slot = { actionRecordId: parentAction.id, slotKey: 'snapshot-capture', ordinal: 0 };
        const key = derivedSourceKey(slot);
        const old = existingDerivedByKey.get(key);
        const prior = previous?.damage?.capture;
        if ((!prior || old && prior.recordId === old.id) && !suppressedDerivedKeys.has(key)) {
          let anchor = derivedRecords.find(record => record.derivedFrom && derivedSourceKey(record.derivedFrom) === key);
          if (!anchor) {
            const definition = boundedDefinitionId(params.actorId + '-attribute-capture');
            if (!definitions.some(entry => entry.id === definition)) definitions.push({
              id: definition, name: '属性捕获', version: build.dataVersion,
              source: { kind: 'preset', reference: snapshot.sourceSkillId, verified: false }, nodes: [], effects: [],
            });
            anchor = { ...old, id: old?.id ?? allocateDerivedId(parentAction.id), actor: params.actorId, skillId: snapshot.sourceSkillId,
              definition, kind: 'capture', provenance: 'derived', derivedFrom: slot, timingSource: 'estimated',
              timeMs: old?.timeOverrideMs ?? parentAction.timeMs, order: old?.order ?? derivedOrderCounter++ };
            derivedRecords.push(anchor);
          }
          if (anchor.timeMs <= finalTimeMs) autoCapture = { recordId: anchor.id, phase: prior ? prior.phase : 'after' };
        }
      } else if (!previous?.damage?.capture) {
        autoCapture = { recordId: parentAction.id, phase: 'after' };
      }
    }

    const preservedDamage = previous?.damage
      ? {
          ...clonePlain(previous.damage),
          hit: hitRef,
          ...(autoCapture ? { capture: autoCapture } : {}),
        }
      : {
          hit: hitRef,
          crit: 'expected' as const,
          reaction: 'none' as const,
          ...(autoCapture ? { capture: autoCapture } : {}),
        };

    if (project.combatBaseline?.mode !== 'strict') presetDerivedHit(preservedDamage, build, params.actorId, foundHit, previous?.facts, project.candidate.actors);
    if (preservedDamage.capture && preservedDamage.capture.recordId !== null) {
      const target = manualById.get(preservedDamage.capture.recordId)
        ?? derivedRecords.find(r => r.id === preservedDamage.capture!.recordId);
      if (!target || finalTimeMs < target.timeMs) {
        delete preservedDamage.capture;
      }
    }

    const mergedSources = new Set<string>(previous?.sourceEventIds ?? []);
    if (parentAction && parentPrecedesHit) {
      mergedSources.add(params.actionRecordId);
    } else if (!parentPrecedesHit) {
      mergedSources.delete(params.actionRecordId);
    }

    const timeOverrideMs = previous?.timeOverrideMs !== undefined
      ? clampMs(previous.timeOverrideMs)
      : (wasManualRecord && finalTimeMs !== nominalMs ? finalTimeMs : undefined);

    const record: TimelineRecord = {
      ...(previous ? clonePlain(previous) : {}),
      id,
      actor: params.actorId,
      kind: 'damage',
      definition: previous?.definition ?? damageDefId,
      timeMs: finalTimeMs,
      order: previous?.order ?? derivedOrderCounter++,
      damage: preservedDamage,
      provenance: 'derived',
      derivedFrom,
      timingSource: params.timingSource,
      ...(params.actionId ? { actionId: params.actionId } : {}),
      ...(mergedSources.size ? { sourceEventIds: [...mergedSources] } : {}),
    };
    if (timeOverrideMs !== undefined) {
      record.timeOverrideMs = timeOverrideMs;
    } else {
      delete record.timeOverrideMs;
    }

    derivedRecords.push(record);
  };

  const scheduleDerivedParticle = (params: {
    actionRecordId: string;
    actorId: string;
    slotKey: string;
    ordinal: number;
    spawnMs: number;
    nominalArriveMs: number;
    decl: ActionParticleDeclaration;
    resolved: Extract<ReturnType<typeof resolveActionParticleDeclaration>, { ok: true }>;
    effect: string;
  }) => {
    if (params.resolved.expectedCount <= 0) return;
    const derivedFrom: DerivedRecordSource = {
      actionRecordId: params.actionRecordId,
      slotKey: params.slotKey,
      ordinal: params.ordinal,
    };
    if (suppressedDerivedKeys.has(derivedSourceKey(derivedFrom))) return;

    const previous = resolveExistingForSlot(params.actionRecordId, params.slotKey, params.ordinal);
    const nominalMs = clampMs(params.nominalArriveMs);
    const finalArriveMs = resolveDerivedFinalTimeMs(params.actionRecordId, params.slotKey, params.ordinal, nominalMs);
    const scheduleAtMs = finalArriveMs >= clock.now ? finalArriveMs : clock.now;

    const particleEvent: ScheduledParticleEvent = {
      actionRecordId: params.actionRecordId,
      actorId: params.actorId,
      element: params.decl.element,
      countMin: params.resolved.countMin,
      countMax: params.resolved.countMax,
      expectedCount: params.resolved.expectedCount,
      spawnMs: clampMs(params.spawnMs),
      arriveMs: finalArriveMs,
      sourceKind: params.decl.sourceKind,
    };

    clock.schedule(scheduleAtMs, ClockBand.LAND, () => {
      particles.push(particleEvent);
      if (!materializeHits) return;

      const actor = actorsById.get(params.actorId);
      const id = previous?.id ?? allocateDerivedId(params.actionRecordId);
      usedIds.add(id);
      const clockSeq = ++clockOrderSeq;
      clockOrderById.set(id, clockSeq);
      clockExecutedTimeById.set(id, clampMs(scheduleAtMs));

      const defId = previous?.definition
        ?? actor?.character
        ?? definitions[0]?.id
        ?? boundedDefinitionId(`${params.actorId}-character`);
      const mergedSources = new Set<string>(previous?.sourceEventIds ?? []);
      if (manualById.has(params.actionRecordId)) {
        mergedSources.add(params.actionRecordId);
      }

      const timeOverrideMs = previous?.timeOverrideMs !== undefined
        ? clampMs(previous.timeOverrideMs)
        : undefined;

      const record: TimelineRecord = {
        ...(previous ? clonePlain(previous) : {}),
        id,
        actor: params.actorId,
        kind: 'state-change',
        definition: defId,
        timeMs: finalArriveMs,
        order: previous?.order ?? derivedOrderCounter++,
        provenance: 'derived',
        derivedFrom,
        timingSource: 'measured',
        derivedParticle: {
          element: params.decl.element,
          countMin: params.resolved.countMin,
          countMax: params.resolved.countMax,
          expectedCount: params.resolved.expectedCount,
          spawnMs: clampMs(params.spawnMs),
          sourceKind: params.decl.sourceKind,
          effect: params.effect,
        },
        ...(mergedSources.size ? { sourceEventIds: [...mergedSources] } : {}),
      };
      delete record.particleSource;
      delete record.particleEffect;
      if (timeOverrideMs !== undefined) {
        record.timeOverrideMs = timeOverrideMs;
      } else {
        delete record.timeOverrideMs;
      }
      derivedRecords.push(record);
    });
  };

  const scheduleSummonExpire = (inst: ActiveSummonInstance, atMs: number) => {
    clock.schedule(atMs, ClockBand.EXPIRE, () => {
      const list = activeSummons.get(inst.summonKey);
      if (!list) return;
      activeSummons.set(
        inst.summonKey,
        list.filter(entry => !(entry.token === inst.token && entry.endMs <= clock.now)),
      );
    });
  };

  const scheduleNextSummonTick = (inst: ActiveSummonInstance, tickTimeMs: number) => {
    inst.nextTickMs = tickTimeMs;
    if (tickTimeMs >= inst.endMs || inst.tickIndex >= inst.cap) {
      inst.tickScheduled = false;
      return;
    }
    inst.tickScheduled = true;
    clock.schedule(tickTimeMs, ClockBand.TICK, () => {
      inst.tickScheduled = false;
      const list = activeSummons.get(inst.summonKey) ?? [];
      const stillAlive = list.some(entry => entry.token === inst.token && tickTimeMs < entry.endMs);
      if (!stillAlive || inst.tickIndex >= inst.cap) return;
      if (inst.cadence.suspendInMode && activeSummonModes.has(modeKey(inst.actorId, inst.cadence.suspendInMode))) {
        inst.nextTickMs = null;
        return;
      }

      const currentOrdinal = inst.tickIndex++;
      const slot = summonHitSlot(inst.cadence, currentOrdinal);
      const tickSuppressed = suppressedDerivedKeys.has(derivedSourceKey({
        actionRecordId: inst.actionRecordId,
        ...slot,
      }));
      if (inst.cadence.hitId) {
        const resolvedTickTimeMs = resolveDerivedFinalTimeMs(inst.actionRecordId, slot.slotKey, slot.ordinal, tickTimeMs);
        const scheduleTickAtMs = resolvedTickTimeMs >= clock.now ? resolvedTickTimeMs : tickTimeMs;
        clock.schedule(scheduleTickAtMs, ClockBand.LAND, () => {
          materializeDerivedHit({
            actionRecordId: inst.actionRecordId,
            actorId: inst.actorId,
            ...slot,
            nominalTimeMs: tickTimeMs,
            scheduledAtMs: scheduleTickAtMs,
            hitId: inst.cadence.hitId!,
            timingSource: 'measured',
            actionId: inst.actionId,
            clockSeq: ++clockOrderSeq,
          });
        });
      }

      if (!tickSuppressed && inst.tickParticles.length > 0) {
        for (const tp of inst.tickParticles) {
          if (!takeParticleTrigger(particleIcdReady, tp.icdKey, tickTimeMs, tp.decl.icdMs)) continue;
          scheduleDerivedParticle({
            actionRecordId: inst.actionRecordId,
            actorId: inst.actorId,
            slotKey: `particle:tick:${inst.cadence.id}:${tp.declIndex}`,
            ordinal: currentOrdinal,
            spawnMs: tickTimeMs,
            nominalArriveMs: clampMs(tickTimeMs + tp.resolved.travelMs),
            decl: tp.decl,
            resolved: tp.resolved,
            effect: `${inst.actionId ?? inst.skillId ?? inst.actionRecordId}:particle:${tp.declIndex}`,
          });
        }
      }

      const step = stepSummonInterval({
        cadenceId: inst.cadence.id,
        currentTickMs: tickTimeMs,
        nextOrdinal: inst.tickIndex,
        cap: inst.cap,
        rawIntervals: inst.rawIntervals,
        fixedInterval: inst.fixedInterval,
      });
      if (step.kind === 'next') {
        scheduleNextSummonTick(inst, step.nextTickMs);
      } else {
        inst.nextTickMs = null;
        if (step.kind === 'unknown' && !inst.reportedUnknownInterval) {
          inst.reportedUnknownInterval = true;
          gaps.push({
            actorId: inst.actorId,
            actionRecordId: inst.actionRecordId,
            skillId: inst.skillId,
            actionId: inst.actionId,
            kind: inst.kind,
            area: 'summon',
            reason: step.reason,
          });
        }
      }
    });
  };

  const buildLiveRecordsAt = (upToMs: number, currentItemId: string): TimelineRecord[] => {
    while (nonActionCursor < nonActionManualSorted.length && nonActionManualSorted[nonActionCursor].timeMs <= upToMs) {
      activeNonActionManual.push(nonActionManualSorted[nonActionCursor++]);
    }
    const live: TimelineRecord[] = [];
    for (let i = 0; i < executedActionRecords.length; i++) {
      const record = executedActionRecords[i];
      if (record.id === currentItemId || lockedActions.has(record.id)) continue;
      live.push(record);
    }
    for (let i = 0; i < activeNonActionManual.length; i++) {
      const record = activeNonActionManual[i];
      if (materializedManualIds.has(record.id) || record.id === currentItemId) continue;
      if (
        record.timeMs === upToMs
        && record.kind === 'damage'
        && record.sourceEventIds?.some(src => knownActionIds.has(src) && !clockOrderById.has(src))
      ) {
        continue;
      }
      live.push(record);
    }
    for (let i = 0; i < derivedRecords.length; i++) {
      const record = derivedRecords[i];
      if (record.timeMs <= upToMs && !lockedActions.has(record.id)) {
        live.push(record);
      }
    }
    return live;
  };

  const scheduleAction = (index: number) => {
    const item = items[index];
    const startMs = item.timeMs;

    clock.schedule(startMs, ClockBand.ACT, () => {
      clockOrderById.set(item.id, ++clockOrderSeq);
      clockExecutedTimeById.set(item.id, startMs);
      const executedRecord = manualById.get(item.id);
      if (executedRecord) executedActionRecords.push(executedRecord);

      const actor = actorsById.get(item.actor);
      const build = actor?.build;
      const weaponType = build?.character.identity.weaponType;
      const actionResolution = item.resolution;
      if (actionResolution.locked) lockedActions.add(item.id);
      const actionDef = actionResolution.action;
      let resolvedVariant = actionResolution.variantKey ?? item.variant;
      const modeVariant = actionDef?.summonModeVariant;
      if (modeVariant && !actionResolution.locked) {
        const key = modeKey(item.actor, modeVariant.mode);
        if (resolvedVariant === modeVariant.variant) activeSummonModes.add(key);
        if (activeSummonModes.has(key)) resolvedVariant = modeVariant.variant;
      }
      const spec = mergeActionVariantSpec(actionDef, resolvedVariant);

      const nextItem = items[index + 1];
      const nextCancelKind = options.nextKindOverrides?.get(item.id)
        ?? (nextItem
          ? (nextItem.actor !== item.actor ? 'swap' : toCancelKind(nextItem.kind))
          : undefined);

      const resolved = item.kind === 'swap' && item.durationOverrideMs === undefined
        ? {
            durationMs: effectiveTiming.mode === 'optimal' ? 0 : effectiveTiming.delaysMs.swap,
            cancelMs: effectiveTiming.mode === 'optimal' ? 0 : effectiveTiming.delaysMs.swap,
            genericHitOffsetMs: null,
            timingSource: 'measured' as TimingSource,
            hitlag: null,
            fps: 60,
          }
        : resolveActionTiming({
            weaponType,
            kind: item.kind,
            variant: resolvedVariant,
            nextKind: nextCancelKind,
            actionDef,
            durationOverrideMs: item.durationOverrideMs,
          });

      const speedAffected = spec.behavior?.attackSpeedAffected !== undefined && spec.behavior.attackSpeedAffected !== null
        ? spec.behavior.attackSpeedAffected
        : (item.kind === 'normal' || item.kind === 'charged');
      const attackSpeed = speedAffected
        ? clampAttackSpeed(
            options.readAttackSpeed
              ? options.readAttackSpeed(item.actor, startMs, item.kind)
              : speedReader?.active
                ? speedReader.read(item.actor, startMs, item.kind, buildLiveRecordsAt(startMs, item.id))
                : 1,
          )
        : 1;

      const baseDurationMs = resolved.timingSource === 'override' || item.kind === 'swap'
        ? resolved.durationMs
        : (resolved.durationMs <= 0 ? 0 : Math.max(1, Math.round(resolved.durationMs / attackSpeed)));
      const baseCancelMs = resolved.timingSource === 'override' || item.kind === 'swap'
        ? resolved.cancelMs
        : (resolved.cancelMs <= 0 ? 0 : Math.max(1, Math.round(resolved.cancelMs / attackSpeed)));

      if (spec.behavior && Object.hasOwn(spec.behavior, 'cooldownStartOffsetMs') && spec.behavior.cooldownStartOffsetMs === null) {
        gaps.push({
          actorId: item.actor,
          actionRecordId: item.id,
          skillId: item.skillId,
          actionId: item.actionId,
          kind: item.kind,
          area: 'resource',
          reason: '冷却起算偏移未测定（null），当前按施放起点估算冷却',
        });
      }
      if (item.kind === 'burst' && spec.behavior && Object.hasOwn(spec.behavior, 'energyDrainOffsetMs') && spec.behavior.energyDrainOffsetMs === null) {
        gaps.push({
          actorId: item.actor,
          actionRecordId: item.id,
          skillId: item.skillId,
          actionId: item.actionId,
          kind: item.kind,
          area: 'resource',
          reason: '爆发耗能偏移未测定（null），当前按施放起点检查能量',
        });
      }
      if (resolved.timingSource === 'estimated' && resolved.gapReason) {
        gaps.push({
          actorId: item.actor,
          actionRecordId: item.id,
          skillId: item.skillId,
          actionId: item.actionId,
          kind: item.kind,
          area: 'timing',
          reason: resolved.gapReason,
        });
      }

      actionTimingSources.set(item.id, resolved.timingSource);

      // Compute direct hit offsets and progressive per-hit character hitlag extensions
      const scheduledHitEntries: DirectHitTiming[] = [];

      if (actionResolution.locked || actionResolution.ambiguous) {
        gaps.push({
          actorId: item.actor,
          actionRecordId: item.id,
          skillId: item.skillId,
          actionId: item.actionId,
          kind: item.kind,
          area: 'hit-selection',
          reason: actionResolution.gapReason ?? '动作含义存在歧义，已保留动作供手动指定',
        });
      } else if (actionDef) {
        for (const entry of declaredHitTimings(spec, resolved, attackSpeed, baseDurationMs)) {
          scheduledHitEntries.push(entry);
          if (entry.timingSource === 'estimated' && resolved.timingSource !== 'estimated') {
            gaps.push({
              actorId: item.actor, actionRecordId: item.id, skillId: item.skillId, actionId: item.actionId,
              kind: item.kind, area: 'timing', reason: `命中 ${entry.hitId} 缺少实测命中偏移，已按通用参考时长估算`,
            });
          }
        }
      } else {
        const fallback = resolveFallbackHits(actor, item.skillId, item.kind, resolvedVariant);
        if (fallback.gapReason) {
          gaps.push({
            actorId: item.actor,
            actionRecordId: item.id,
            skillId: item.skillId,
            actionId: item.actionId,
            kind: item.kind,
            area: 'hit-selection',
            reason: fallback.gapReason,
          });
        }
        const fallbackBase = resolved.genericHitOffsetMs ?? Math.round(baseDurationMs / 2);
        for (const [hitIdx, hitId] of fallback.hitIds.entries()) {
          scheduledHitEntries.push({
            hitId,
            offsetMs: Math.max(0, Math.round((fallbackBase + hitIdx * 80) / attackSpeed)),
            timingSource: 'estimated',
            hitlag: resolved.hitlag,
            ordinal: 0,
          });
        }
      }

      const { slots: computedHitSlots, totalHitlagMs, cancelHitlagMs, unmeasured } = timeDirectHits(
        scheduledHitEntries, startMs, resolved.fps, Boolean(effectiveTiming.enableHitlag), baseCancelMs,
      );
      const toggle = spec.behavior?.toggleSummonModeAfterLastHit;
      if (toggle && computedHitSlots.length && !actionResolution.locked) {
        const impact = computedHitSlots[computedHitSlots.length - 1];
        const at = resolveDerivedFinalTimeMs(item.id, impact.slotKey, impact.ordinal, impact.landTimeMs);
        clock.schedule(clampMs(at + toggle.delayMs), ClockBand.ACT, () => {
          const mode = modeKey(item.actor, toggle.mode);
          if (!activeSummonModes.delete(mode)) { activeSummonModes.add(mode); return; }
          for (const [key, instances] of activeSummons) {
            activeSummons.set(key, instances.map(inst => {
              if (inst.actorId !== item.actor || inst.cadence.suspendInMode !== toggle.mode || inst.endMs <= clock.now) return inst;
              const resumed = { ...inst, token: ++summonTokenSeq };
              scheduleSummonExpire(resumed, resumed.endMs);
              scheduleNextSummonTick(resumed, clock.now + resumed.restartDelayMs);
              return resumed;
            }));
          }
        });
      }
      if (unmeasured) gaps.push({
        actorId: item.actor, actionRecordId: item.id, skillId: item.skillId, actionId: item.actionId,
        kind: item.kind, area: 'hitlag', reason: '卡肉条件、帧数或衰减系数未测定（null），未应用卡肉延展',
      });

      // Prepare all summon cadences upfront so summon slots join manual-hit reconciliation.
      const preparedSummons: PreparedSummon[] = [];
      for (const cadence of spec.summonCadences) {
        const missingFields: string[] = [];
        const spawnOffsetMs = spec.behavior?.summonSpawnOffsetMs ?? cadence.spawnOffsetMs;
        if (spawnOffsetMs === null) missingFields.push('spawnOffsetMs');
        if (cadence.firstTickOffsetMs === null) missingFields.push('firstTickOffsetMs');
        if (cadence.durationMs === null) missingFields.push('durationMs');
        if (missingFields.length > 0) {
          gaps.push({
            actorId: item.actor,
            actionRecordId: item.id,
            skillId: item.skillId,
            actionId: item.actionId,
            kind: item.kind,
            area: 'summon',
            reason: `召唤物节拍 ${cadence.id} 缺少已测定字段（${missingFields.join('、')}），暂未展开节拍命中`,
          });
        } else {
          const rawIntervals = cadence.intervalsMs?.length ? cadence.intervalsMs : undefined;
          const fixedInterval = cadence.intervalMs;
          const spawnMs = clampMs(startMs + spawnOffsetMs!);
          const endMs = clampMs(spawnMs + cadence.durationMs!);
          const firstTickMs = clampMs(spawnMs + cadence.firstTickOffsetMs!);
          const cap = cadence.tickCap ?? 1000;
          const nominal = cadence.hitId
            ? computeNominalSummonTickTimes({ cadenceId: cadence.id, firstTickMs, endMs, cap, rawIntervals, fixedInterval })
            : { ticks: [], stoppedAtUnknownInterval: false };
          const strictlySingleTick = nominal.ticks.length === 1 && (
            cap === 1 || (cadence.replayPolicy !== 'extend' && !nominal.stoppedAtUnknownInterval)
          );
          preparedSummons.push({
            cadence,
            summonKey: `${item.actor}:${cadence.id}`,
            spawnMs,
            endMs,
            firstTickMs,
            cap,
            rawIntervals,
            fixedInterval,
            nominalTicks: nominal.ticks,
            strictlySingleTick,
          });
        }
      }

      if (materializeHits) {
        const slotDescriptors: ScheduledHitSlotDescriptor[] = computedHitSlots.map(slot => ({
          actionRecordId: item.id,
          actorId: item.actor,
          slotKey: slot.slotKey,
          ordinal: slot.ordinal,
          hitId: slot.hitId,
          baseTimeMs: slot.landTimeMs,
        }));
        for (const preparedSummon of preparedSummons) {
          if (preparedSummon.cadence.hitId && preparedSummon.nominalTicks.length > 0) {
            for (const tick of preparedSummon.nominalTicks) {
              slotDescriptors.push({
                actionRecordId: item.id,
                actorId: item.actor,
                ...summonHitSlot(preparedSummon.cadence, tick.ordinal),
                hitId: preparedSummon.cadence.hitId,
                baseTimeMs: tick.timeMs,
                allowLooseMatch: preparedSummon.strictlySingleTick,
              });
            }
          }
        }
        const matchedManual = reconcileManualHitsForAction({
          actionRecordId: item.id,
          actorId: item.actor,
          build,
          slots: slotDescriptors,
          manualRecords,
          manualHitIndex,
          existingDerivedByKey,
          adoptedManualIds,
          knownActionIds,
        });
        for (const [key, rec] of matchedManual.entries()) adoptedManualByKey.set(key, rec);

        for (const hitEntry of computedHitSlots) {
          const resolvedHitTimeMs = resolveDerivedFinalTimeMs(item.id, hitEntry.slotKey, hitEntry.ordinal, hitEntry.landTimeMs);
          const scheduleAtMs = resolvedHitTimeMs >= clock.now ? resolvedHitTimeMs : hitEntry.landTimeMs;
          clock.schedule(scheduleAtMs, ClockBand.LAND, () => {
            materializeDerivedHit({
              actionRecordId: item.id,
              actorId: item.actor,
              slotKey: hitEntry.slotKey,
              ordinal: hitEntry.ordinal,
              nominalTimeMs: hitEntry.landTimeMs,
              scheduledAtMs: scheduleAtMs,
              hitId: hitEntry.hitId,
              timingSource: hitEntry.timingSource,
              actionId: actionDef ? item.actionId : undefined,
              clockSeq: ++clockOrderSeq,
            });
          });
        }
      }

      const tickParticlesForAction: ResolvedTickParticle[] = [];
      spec.particles.forEach((particle, declIndex) => {
        const resolvedParticle = resolveActionParticleDeclaration(particle);
        if (!resolvedParticle.ok) {
          gaps.push({
            actorId: item.actor,
            actionRecordId: item.id,
            skillId: item.skillId,
            actionId: item.actionId,
            kind: item.kind,
            area: 'particle',
            reason: resolvedParticle.reason,
          });
          return;
        }
        if (particle.sourceKind === 'tick') {
          if (preparedSummons.length === 0) {
            gaps.push({
              actorId: item.actor,
              actionRecordId: item.id,
              skillId: item.skillId,
              actionId: item.actionId,
              kind: item.kind,
              area: 'particle',
              reason: `产球声明（${particle.element}，sourceKind=tick）未找到可绑定的召唤物节拍`,
            });
            return;
          }
          tickParticlesForAction.push({
            declIndex,
            decl: particle,
            resolved: resolvedParticle,
            icdKey: particleCooldownKey(item.actor, item.skillId ?? item.actionId, 'tick', declIndex),
          });
          return;
        }
        const spawnMs = clampMs(startMs + resolvedParticle.spawnOffsetMs);
        const nominalArriveMs = clampMs(spawnMs + resolvedParticle.travelMs);
        const icdKey = particleCooldownKey(item.actor, item.skillId ?? item.actionId, 'direct', declIndex);
        const triggerSpawn = () => {
          if (!takeParticleTrigger(particleIcdReady, icdKey, spawnMs, particle.icdMs)) return;
          scheduleDerivedParticle({
            actionRecordId: item.id,
            actorId: item.actor,
            slotKey: `particle:${declIndex}`,
            ordinal: 0,
            spawnMs,
            nominalArriveMs,
            decl: particle,
            resolved: resolvedParticle,
            effect: `${item.actionId ?? item.skillId ?? item.id}:particle:${declIndex}`,
          });
        };
        if (spawnMs <= clock.now) triggerSpawn();
        else clock.schedule(spawnMs, ClockBand.TICK, triggerSpawn);
      });

      if (spec.applications.length > 0) {
        const hasNullApp = spec.applications.some(app => app.offsetMs === null || app.units === null);
        gaps.push({
          actorId: item.actor,
          actionRecordId: item.id,
          skillId: item.skillId,
          actionId: item.actionId,
          kind: item.kind,
          area: 'application',
          reason: hasNullApp
            ? '动作包含元素附着声明（部分偏移或元素量未测定 null），当前阶段仅存储并在 P3 附着引擎中推导'
            : '动作包含元素附着声明，当前阶段仅存储并在 P3 附着与 ICD 引擎中推导',
        });
      }

      for (const preparedSummon of preparedSummons) {
        const { cadence: summonCadence, summonKey, spawnMs, endMs, firstTickMs, cap, rawIntervals, fixedInterval } = preparedSummon;
        const matchedTickParticles = tickParticlesForAction.filter(tp =>
          !tp.decl.summonId || tp.decl.summonId === summonCadence.id,
        );
        const token = ++summonTokenSeq;
        const runSpawn = () => {
          const alive = (activeSummons.get(summonKey) ?? []).filter(inst => inst.endMs > spawnMs);
          if (summonCadence.replayPolicy === 'extend' && alive.length > 0) {
            const target = alive[alive.length - 1];
            const nextEndMs = Math.max(target.endMs, endMs);
            target.endMs = nextEndMs;
            activeSummons.set(summonKey, alive);
            scheduleSummonExpire(target, nextEndMs);
            if (materializeHits && target.cadence.hitId && target.nextTickMs !== null && target.nextTickMs < nextEndMs && target.tickIndex < target.cap) {
              const extTicks = computeNominalSummonTickTimes({
                cadenceId: target.cadence.id,
                firstTickMs: target.nextTickMs,
                endMs: nextEndMs,
                cap: target.cap,
                rawIntervals: target.rawIntervals,
                fixedInterval: target.fixedInterval,
                startOrdinal: target.tickIndex,
              }).ticks;
              if (extTicks.length > 0) {
                const extMatched = reconcileManualHitsForAction({
                  actionRecordId: target.actionRecordId,
                  actorId: target.actorId,
                  build: actorsById.get(target.actorId)?.build,
                  slots: extTicks.map(tick => ({
                    actionRecordId: target.actionRecordId,
                    actorId: target.actorId,
                    ...summonHitSlot(target.cadence, tick.ordinal),
                    hitId: target.cadence.hitId!,
                    baseTimeMs: tick.timeMs,
                    allowLooseMatch: false,
                  })),
                  manualRecords,
                  manualHitIndex,
                  existingDerivedByKey,
                  adoptedManualIds,
                  knownActionIds,
                  alreadyMatchedKeys: new Set(adoptedManualByKey.keys()),
                  allowLooseSingleMatch: false,
                });
                for (const [key, rec] of extMatched.entries()) adoptedManualByKey.set(key, rec);
              }
            }
            if (!target.tickScheduled && target.nextTickMs !== null && target.nextTickMs < target.endMs && target.tickIndex < target.cap) {
              scheduleNextSummonTick(target, target.nextTickMs);
            }
            return;
          }

          const newInst: ActiveSummonInstance = {
            summonKey,
            token,
            actorId: item.actor,
            actionRecordId: item.id,
            skillId: item.skillId,
            kind: item.kind,
            endMs,
            cadence: summonCadence,
            actionId: item.actionId,
            cap,
            tickIndex: 0,
            rawIntervals,
            fixedInterval,
            nextTickMs: firstTickMs,
            restartDelayMs: firstTickMs - spawnMs,
            tickScheduled: false,
            reportedUnknownInterval: false,
            tickParticles: matchedTickParticles,
          };

          if (summonCadence.replayPolicy === 'replace') {
            for (const inst of alive) inst.endMs = spawnMs;
            activeSummons.set(summonKey, [newInst]);
          } else if (summonCadence.replayPolicy === 'evict-oldest') {
            const maxActive = summonCadence.capacity ?? 1;
            const excess = Math.max(0, alive.length + 1 - maxActive);
            for (let i = 0; i < excess; i++) alive[i].endMs = spawnMs;
            activeSummons.set(summonKey, [...alive.slice(excess), newInst]);
          } else {
            activeSummons.set(summonKey, [...alive, newInst]);
          }

          scheduleSummonExpire(newInst, newInst.endMs);
          scheduleNextSummonTick(newInst, firstTickMs);
        };

        if (spawnMs <= clock.now) runSpawn();
        else clock.schedule(spawnMs, ClockBand.TICK, runSpawn);
      }

      const cancelReadyMs = clampMs(startMs + baseCancelMs + cancelHitlagMs);
      const endMs = clampMs(startMs + baseDurationMs + totalHitlagMs);

      summaries.push({
        actionRecordId: item.id,
        actorId: item.actor,
        kind: item.kind,
        ...(resolvedVariant ? { variant: resolvedVariant } : {}),
        startMs,
        endMs,
        cancelReadyMs,
        windupMs: baseCancelMs + cancelHitlagMs,
        hitlagMs: totalHitlagMs,
        attackSpeed,
        timingSource: resolved.timingSource,
        warnings: [],
      });
    });
  };

  if (items.length > 0) {
    for (let i = 0; i < items.length; i++) scheduleAction(i);
    clock.drain();
  }

  const materializedDerivedIds = new Set(derivedRecords.map(r => r.id));
  const reconciledManual = manualRecords
    .filter(record => !materializedDerivedIds.has(record.id))
    .map(record => {
      const timingSource = actionTimingSources.get(record.id);
      return timingSource ? { ...record, timingSource } : record;
    });

  const combinedTimeline = normalizeSameMillisecondOrder(
    [...reconciledManual, ...derivedRecords],
    clockOrderById,
    clockExecutedTimeById,
  );

  const conflicts = detectTimelineReferenceConflicts(combinedTimeline);
  if (conflicts.length > 0) {
    return {
      project,
      schedule: {
        mode: effectiveTiming.mode,
        actions: summaries,
        gaps,
        particles,
        derivedRecordIds: [],
        latecomers: clock.latecomers,
        conflicts,
      },
    };
  }

  const survivingIds = new Set(combinedTimeline.map(r => r.id));
  const objective = project.objective.damageIds
    ? { damageIds: project.objective.damageIds.filter(id => survivingIds.has(id)) }
    : project.objective;
  const prunedSuppressed = project.suppressedDerivedSlots?.filter(slot => survivingIds.has(slot.actionRecordId));

  const nextProject: Project = {
    ...project,
    definitions,
    timeline: combinedTimeline,
    objective,
    ...(prunedSuppressed?.length ? { suppressedDerivedSlots: prunedSuppressed } : {}),
  };
  if (!prunedSuppressed?.length) delete nextProject.suppressedDerivedSlots;

  if (options.settleResources !== false && summaries.length > 0 && nextProject.candidate.actors.some(actor => actor.build)) {
    const settledRuntime = prepareProjectRuntime(nextProject);
    if (settledRuntime.ok) {
      const changes = resolveCombatChanges(nextProject, settledRuntime.runtime);
      const warningsByAction = buildActionWarningsFromCombatChanges(nextProject, changes);
      for (const summary of summaries) {
        const list = warningsByAction.get(summary.actionRecordId);
        if (list?.length) summary.warnings = list;
      }
    }
  }

  return {
    project: nextProject,
    schedule: {
      mode: effectiveTiming.mode,
      actions: summaries,
      gaps,
      particles,
      derivedRecordIds: derivedRecords.filter(r => r.kind === 'damage').map(r => r.id),
      latecomers: clock.latecomers,
      conflicts: [],
    },
  };
}
