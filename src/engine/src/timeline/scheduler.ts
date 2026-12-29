import {
  characterHitRef,
  derivedSourceKey,
  findBuildHit,
  type ActionParticleDeclaration,
  type ActionSummonCadence,
  type DerivedRecordSource,
  type Project,
  type ProjectTimingSettings,
  type StateOverride,
  type TimelineBuff,
  type TimelineTimingGap,
  type TimingSource,
} from '@leyline/schema';
import {
  particleCooldownKey,
  resolveActionParticleDeclaration,
  takeParticleTrigger,
  type MergedActionSpec,
} from '../calculation/project/actions';
import { compareTimelineRecords } from '../calculation/project/project-primitives';
import { spawnBuffsForRecords } from './buff-spawner';
import { spawnStatesForRecords } from './state-spawner';
import { ClockBand, createJumpingClock, type JumpingClock } from './jumping-clock';
import {
  clampMs,
  missingSummonFields,
  modeKey,
  pushGap,
  resolveActionItem,
  resolveModeVariant,
  type ResolvedActionItem,
  type TimelineRecord,
} from './schedule-summary';
import {
  framesToMs,
  resolveActionTiming,
  resolveFallbackHits,
  type ResolvedActionTiming,
} from './timing';

// ---------------------------------------------------------------------------
// Shared spawner types & ID helpers
// ---------------------------------------------------------------------------

const MAX_ID_LEN = 160;

interface SpawnActionChildrenOptions {
  /** Optional timing settings override; defaults to project.timing or DEFAULT_PROJECT_TIMING. */
  timing?: ProjectTimingSettings;
  /** Whether to also spawn triggered TimelineBuff entries via spawnBuffsForRecords (defaults true). */
  spawnBuffs?: boolean;
  /** Whether to also spawn triggered StateOverride entries via spawnStatesForRecords (defaults true). */
  spawnStates?: boolean;
}

interface SpawnActionChildrenResult {
  spawnedRecords: Project['timeline'][number][];
  spawnedBuffs: TimelineBuff[];
  spawnedStates: StateOverride[];
  gaps: TimelineTimingGap[];
}

type ResolvedParticleSuccess = Extract<ReturnType<typeof resolveActionParticleDeclaration>, { ok: true }>;

interface ResolvedTickParticle {
  declIndex: number;
  decl: ActionParticleDeclaration;
  resolved: ResolvedParticleSuccess;
  icdKey: string;
}

interface ActiveSummonInstance {
  summonKey: string;
  token: number;
  item: ResolvedActionItem;
  endMs: number;
  cadence: ActionSummonCadence;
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

interface ValidSummonWindow {
  cadence: ActionSummonCadence;
  summonKey: string;
  spawnMs: number;
  endMs: number;
  firstTickMs: number;
}

type MaterializeHitFn = (
  item: ResolvedActionItem,
  slotKey: string,
  ordinal: number,
  timeMs: number,
  hitId: string,
  timingSource: TimingSource,
  actionId?: string,
) => void;

type MaterializeParticleFn = (
  item: ResolvedActionItem,
  slotKey: string,
  ordinal: number,
  spawnMs: number,
  arriveMs: number,
  decl: ActionParticleDeclaration,
  resolved: ResolvedParticleSuccess,
  effect: string,
) => void;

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

function boundedId(raw: string, reserveSuffixLen = 0): string {
  if (raw.length <= MAX_ID_LEN - reserveSuffixLen) return raw;
  const hash = hashIdPart(raw);
  return `${raw.slice(0, Math.max(8, MAX_ID_LEN - reserveSuffixLen - hash.length - 1))}-${hash}`;
}

// ---------------------------------------------------------------------------
// Particle scheduling
// ---------------------------------------------------------------------------

/** Per-run particle ICD state. Always instantiated per spawnActionChildren call. */
interface ParticleScheduleState {
  readonly icdReady: Map<string, number>;
}

function createParticleState(): ParticleScheduleState {
  return {
    icdReady: new Map<string, number>(),
  };
}

function resolveAndScheduleActionParticles(params: {
  item: ResolvedActionItem;
  particles: readonly ActionParticleDeclaration[];
  hasValidSummons: boolean;
  clock: JumpingClock;
  state: ParticleScheduleState;
  gaps: TimelineTimingGap[];
  materializeParticle: MaterializeParticleFn;
}): ResolvedTickParticle[] {
  const { item, particles, hasValidSummons, clock, state, gaps, materializeParticle } = params;
  const tickParticles: ResolvedTickParticle[] = [];

  particles.forEach((decl, declIndex) => {
    const resolved = resolveActionParticleDeclaration(decl);
    if (!resolved.ok) {
      pushGap(gaps, item, 'particle', resolved.reason);
      return;
    }
    if (decl.sourceKind === 'tick') {
      if (!hasValidSummons) {
        pushGap(gaps, item, 'particle', `产球声明（${decl.element}，sourceKind=tick）未找到可绑定的召唤物节拍`);
        return;
      }
      tickParticles.push({
        declIndex,
        decl,
        resolved,
        icdKey: particleCooldownKey(item.record.actor, item.skillId ?? item.actionId, 'tick', declIndex),
      });
      return;
    }
    const spawnMs = clampMs(item.startMs + resolved.spawnOffsetMs);
    const arriveMs = clampMs(spawnMs + resolved.travelMs);
    const icdKey = particleCooldownKey(item.record.actor, item.skillId ?? item.actionId, 'direct', declIndex);
    const eff = `${item.actionId ?? item.skillId ?? item.record.id}:particle:${declIndex}`;
    const fire = () => {
      if (!takeParticleTrigger(state.icdReady, icdKey, spawnMs, decl.icdMs)) return;
      clock.schedule(arriveMs, ClockBand.LAND, () =>
        materializeParticle(item, `particle:${declIndex}`, 0, spawnMs, arriveMs, decl, resolved, eff),
      );
    };
    if (spawnMs <= clock.now) fire();
    else clock.schedule(spawnMs, ClockBand.TICK, fire);
  });

  return tickParticles;
}

function scheduleSummonTickParticles(params: {
  item: ResolvedActionItem;
  cadenceId: string;
  tickParticles: readonly ResolvedTickParticle[];
  tickTimeMs: number;
  currentOrdinal: number;
  clock: JumpingClock;
  state: ParticleScheduleState;
  materializeParticle: MaterializeParticleFn;
}): void {
  const { item, cadenceId, tickParticles, tickTimeMs, currentOrdinal, clock, state, materializeParticle } = params;
  for (const tp of tickParticles) {
    if (!takeParticleTrigger(state.icdReady, tp.icdKey, tickTimeMs, tp.decl.icdMs)) continue;
    const arriveMs = clampMs(tickTimeMs + tp.resolved.travelMs);
    const eff = `${item.actionId ?? item.skillId ?? item.record.id}:particle:${tp.declIndex}`;
    clock.schedule(arriveMs, ClockBand.LAND, () =>
      materializeParticle(
        item,
        `particle:tick:${cadenceId}:${tp.declIndex}`,
        currentOrdinal,
        tickTimeMs,
        arriveMs,
        tp.decl,
        tp.resolved,
        eff,
      ),
    );
  }
}

// ---------------------------------------------------------------------------
// Summon cadence scheduling
// ---------------------------------------------------------------------------

/** Per-run summon lifecycle state. Always instantiated per spawnActionChildren call. */
interface SummonScheduleState {
  readonly activeSummons: Map<string, ActiveSummonInstance[]>;
  readonly activeSummonModes: Set<string>;
  tokenSeq: number;
}

function createSummonState(): SummonScheduleState {
  return {
    activeSummons: new Map<string, ActiveSummonInstance[]>(),
    activeSummonModes: new Set<string>(),
    tokenSeq: 0,
  };
}

function summonHitSlot(cadence: ActionSummonCadence, ordinal: number) {
  const shared = cadence.sharedSlot;
  return {
    slotKey: `summon:${shared?.key ?? cadence.id}`,
    ordinal: shared ? ordinal * shared.stride + shared.offset : ordinal,
  };
}

function stepSummonInterval(
  cadenceId: string,
  currentTickMs: number,
  nextOrdinal: number,
  cap: number,
  rawIntervals?: readonly (number | null)[],
  fixedInterval?: number | null,
): { kind: 'next'; nextTickMs: number } | { kind: 'unknown'; reason: string } | { kind: 'stop' } {
  if (nextOrdinal >= cap) return { kind: 'stop' };
  const step = rawIntervals?.length ? rawIntervals[(nextOrdinal - 1) % rawIntervals.length] : fixedInterval;
  if (step === null || step === undefined) {
    const label = rawIntervals?.length
      ? `第 ${((nextOrdinal - 1) % rawIntervals.length) + 1} 段间隔未测定（null）`
      : '间隔（intervalMs）未测定';
    return {
      kind: 'unknown',
      reason: `召唤物节拍 ${cadenceId} ${label}，已保留前 ${nextOrdinal} 次可确定跳伤并停止后续推导`,
    };
  }
  if (step <= 0) return { kind: 'stop' };
  const nextTickMs = clampMs(currentTickMs + step);
  return nextTickMs > currentTickMs ? { kind: 'next', nextTickMs } : { kind: 'stop' };
}

function collectValidSummons(
  item: ResolvedActionItem,
  cadences: readonly ActionSummonCadence[],
  overrideSpawnOffset: number | null | undefined,
  gaps: TimelineTimingGap[],
): ValidSummonWindow[] {
  const validSummons: ValidSummonWindow[] = [];
  for (const cadence of cadences) {
    const missing = missingSummonFields(cadence, overrideSpawnOffset);
    if (missing.length) {
      pushGap(gaps, item, 'summon', `召唤物节拍 ${cadence.id} 缺少已测定字段（${missing.join('、')}），暂未展开节拍命中`);
      continue;
    }
    const spawnMs = clampMs(item.startMs + (overrideSpawnOffset ?? cadence.spawnOffsetMs)!);
    validSummons.push({
      cadence,
      summonKey: `${item.record.actor}:${cadence.id}`,
      spawnMs,
      endMs: clampMs(spawnMs + cadence.durationMs!),
      firstTickMs: clampMs(spawnMs + cadence.firstTickOffsetMs!),
    });
  }
  return validSummons;
}

function createSummonController(deps: {
  clock: JumpingClock;
  state: SummonScheduleState;
  particleState: ParticleScheduleState;
  gaps: TimelineTimingGap[];
  materializeHit: MaterializeHitFn;
  materializeParticle: MaterializeParticleFn;
}) {
  const { clock, state, particleState, gaps, materializeHit, materializeParticle } = deps;

  const scheduleSummonExpire = (inst: ActiveSummonInstance, atMs: number) => {
    clock.schedule(atMs, ClockBand.EXPIRE, () => {
      const list = state.activeSummons.get(inst.summonKey);
      if (list) {
        state.activeSummons.set(
          inst.summonKey,
          list.filter(e => !(e.token === inst.token && e.endMs <= clock.now)),
        );
      }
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
      const list = state.activeSummons.get(inst.summonKey) ?? [];
      if (!list.some(e => e.token === inst.token && tickTimeMs < e.endMs) || inst.tickIndex >= inst.cap) return;
      if (inst.cadence.suspendInMode && state.activeSummonModes.has(modeKey(inst.item.record.actor, inst.cadence.suspendInMode))) {
        inst.nextTickMs = null;
        return;
      }
      const currentOrdinal = inst.tickIndex++;
      const slot = summonHitSlot(inst.cadence, currentOrdinal);
      if (inst.cadence.hitId) {
        clock.schedule(tickTimeMs, ClockBand.LAND, () =>
          materializeHit(inst.item, slot.slotKey, slot.ordinal, tickTimeMs, inst.cadence.hitId!, 'measured', inst.item.actionId),
        );
      }
      scheduleSummonTickParticles({
        item: inst.item,
        cadenceId: inst.cadence.id,
        tickParticles: inst.tickParticles,
        tickTimeMs,
        currentOrdinal,
        clock,
        state: particleState,
        materializeParticle,
      });
      const step = stepSummonInterval(inst.cadence.id, tickTimeMs, inst.tickIndex, inst.cap, inst.rawIntervals, inst.fixedInterval);
      if (step.kind === 'next') scheduleNextSummonTick(inst, step.nextTickMs);
      else {
        inst.nextTickMs = null;
        if (step.kind === 'unknown' && !inst.reportedUnknownInterval) {
          inst.reportedUnknownInterval = true;
          pushGap(gaps, inst.item, 'summon', step.reason);
        }
      }
    });
  };

  const scheduleModeToggle = (item: ResolvedActionItem, mode: string, delayMs: number, lastHitLandMs: number) => {
    clock.schedule(clampMs(lastHitLandMs + delayMs), ClockBand.ACT, () => {
      const key = modeKey(item.record.actor, mode);
      if (!state.activeSummonModes.delete(key)) {
        state.activeSummonModes.add(key);
        return;
      }
      for (const [sKey, instances] of state.activeSummons) {
        state.activeSummons.set(
          sKey,
          instances.map(inst => {
            if (inst.item.record.actor !== item.record.actor || inst.cadence.suspendInMode !== mode || inst.endMs <= clock.now) {
              return inst;
            }
            const resumed = { ...inst, token: ++state.tokenSeq };
            scheduleSummonExpire(resumed, resumed.endMs);
            scheduleNextSummonTick(resumed, clock.now + resumed.restartDelayMs);
            return resumed;
          }),
        );
      }
    });
  };

  const spawnSummons = (
    item: ResolvedActionItem,
    validSummons: readonly ValidSummonWindow[],
    tickParticles: readonly ResolvedTickParticle[],
  ) => {
    for (const { cadence, summonKey, spawnMs, endMs, firstTickMs } of validSummons) {
      const matchedTickParticles = tickParticles.filter(tp => !tp.decl.summonId || tp.decl.summonId === cadence.id);
      const token = ++state.tokenSeq;
      const runSpawn = () => {
        const alive = (state.activeSummons.get(summonKey) ?? []).filter(inst => inst.endMs > spawnMs);
        if (cadence.replayPolicy === 'extend' && alive.length) {
          const target = alive[alive.length - 1];
          target.endMs = Math.max(target.endMs, endMs);
          state.activeSummons.set(summonKey, alive);
          scheduleSummonExpire(target, target.endMs);
          if (!target.tickScheduled && target.nextTickMs !== null && target.nextTickMs < target.endMs && target.tickIndex < target.cap) {
            scheduleNextSummonTick(target, target.nextTickMs);
          }
          return;
        }
        const inst: ActiveSummonInstance = {
          summonKey,
          token,
          item,
          endMs,
          cadence,
          cap: cadence.tickCap ?? 1000,
          tickIndex: 0,
          rawIntervals: cadence.intervalsMs?.length ? cadence.intervalsMs : undefined,
          fixedInterval: cadence.intervalMs,
          nextTickMs: firstTickMs,
          restartDelayMs: firstTickMs - spawnMs,
          tickScheduled: false,
          reportedUnknownInterval: false,
          tickParticles: matchedTickParticles,
        };
        if (cadence.replayPolicy === 'replace') {
          for (const old of alive) old.endMs = spawnMs;
          state.activeSummons.set(summonKey, [inst]);
        } else if (cadence.replayPolicy === 'evict-oldest') {
          const excess = Math.max(0, alive.length + 1 - (cadence.capacity ?? 1));
          for (let i = 0; i < excess; i++) alive[i].endMs = spawnMs;
          state.activeSummons.set(summonKey, [...alive.slice(excess), inst]);
        } else {
          state.activeSummons.set(summonKey, [...alive, inst]);
        }
        scheduleSummonExpire(inst, inst.endMs);
        scheduleNextSummonTick(inst, firstTickMs);
      };
      if (spawnMs <= clock.now) runSpawn();
      else clock.schedule(spawnMs, ClockBand.TICK, runSpawn);
    }
  };

  return { scheduleModeToggle, spawnSummons };
}

// ---------------------------------------------------------------------------
// Derived record ledger & direct hit slot collection
// ---------------------------------------------------------------------------

interface DirectHitTiming {
  hitId: string;
  ordinal: number;
  offsetMs: number;
  timingSource: TimingSource;
}

function declaredHitTimings(
  spec: MergedActionSpec,
  timing: ResolvedActionTiming,
  durationMs: number,
): DirectHitTiming[] {
  let cursor = 0;
  return spec.hits.flatMap(hit => hit.offsetsMs.map((offset, ordinal) => {
    const frame = spec.frames?.lands?.[cursor] ?? (cursor === 0 ? spec.frames?.hit : undefined);
    cursor++;
    const measured = offset ?? (typeof frame === 'number' ? framesToMs(frame, timing.fps) : undefined);
    const fallback = (timing.genericHitOffsetMs ?? Math.round(durationMs / 2)) + ordinal * 120;
    return {
      hitId: hit.hitId,
      ordinal,
      offsetMs: Math.max(0, Math.round(measured ?? fallback)),
      timingSource: measured === undefined ? 'estimated' : 'measured',
    };
  }));
}

interface DirectHitSlot {
  slotKey: string;
  hitId: string;
  ordinal: number;
  landTimeMs: number;
  timingSource: TimingSource;
}

/** Per-run derived record ledger for ID allocation, slot deduplication, and final ordering. */
function createDerivedRecordBook(timeline: readonly TimelineRecord[]) {
  const existingBySlot = new Map<string, TimelineRecord>();
  const usedIds = new Set<string>();
  const maxOrderByTime = new Map<number, number>();
  for (const record of timeline) {
    usedIds.add(record.id);
    if (record.derivedFrom) existingBySlot.set(derivedSourceKey(record.derivedFrom), record);
    const prev = maxOrderByTime.get(record.timeMs);
    if (prev === undefined || record.order > prev) maxOrderByTime.set(record.timeMs, record.order);
  }

  const existingSlotKeys = new Set<string>(existingBySlot.keys());
  const spawnedBySlot = new Map<string, TimelineRecord>();
  const spawnedRecords: TimelineRecord[] = [];
  const spawnSeqById = new Map<string, number>();
  let derivedIdSeq = 0;
  let spawnSeq = 0;

  const allocateId = (actionRecordId: string): string => {
    const prefix = boundedId(`derived-${actionRecordId}`, 12);
    let id = `${prefix}-${++derivedIdSeq}`;
    while (usedIds.has(id)) id = `${prefix}-${++derivedIdSeq}`;
    usedIds.add(id);
    return id;
  };

  const recordSpawned = (slotKey: string, record: TimelineRecord) => {
    existingSlotKeys.add(slotKey);
    spawnedBySlot.set(slotKey, record);
    spawnSeqById.set(record.id, ++spawnSeq);
    spawnedRecords.push(record);
  };

  const materializeHit = (
    item: ResolvedActionItem,
    slotKey: string,
    ordinal: number,
    timeMs: number,
    hitId: string,
    timingSource: TimingSource,
    actionId?: string,
  ) => {
    const derivedFrom: DerivedRecordSource = { actionRecordId: item.record.id, slotKey, ordinal };
    const key = derivedSourceKey(derivedFrom);
    if (existingSlotKeys.has(key) || !item.build) return;
    const hitRef = characterHitRef(item.build.character, hitId);
    const foundHit = findBuildHit(item.build, hitRef);
    if (!foundHit) return;

    const hitTimeMs = clampMs(timeMs);
    const parentPrecedesHit = item.startMs <= hitTimeMs;
    const snapshot = foundHit.hit.snapshot;
    let autoCapture: NonNullable<NonNullable<TimelineRecord['damage']>['capture']> | undefined;
    if (snapshot && item.record.skillId === snapshot.sourceSkillId && parentPrecedesHit) {
      if (snapshot.sourceKind === 'capture-only') {
        const capSlot: DerivedRecordSource = { actionRecordId: item.record.id, slotKey: 'snapshot-capture', ordinal: 0 };
        const capKey = derivedSourceKey(capSlot);
        let anchor = existingBySlot.get(capKey) ?? spawnedBySlot.get(capKey);
        if (!anchor) {
          anchor = {
            id: allocateId(item.record.id),
            actor: item.record.actor,
            skillId: snapshot.sourceSkillId,
            kind: 'capture',
            provenance: 'derived',
            derivedFrom: capSlot,
            timingSource: 'estimated',
            timeMs: item.startMs,
            order: 0,
          };
          recordSpawned(capKey, anchor);
        }
        if (anchor.timeMs <= hitTimeMs) autoCapture = { recordId: anchor.id, phase: 'after' };
      } else {
        autoCapture = { recordId: item.record.id, phase: 'after' };
      }
    }

    recordSpawned(key, {
      id: allocateId(item.record.id),
      actor: item.record.actor,
      kind: 'damage',
      timeMs: hitTimeMs,
      order: 0,
      provenance: 'derived',
      derivedFrom,
      timingSource,
      damage: { hit: hitRef, crit: 'expected', reaction: 'none', ...(autoCapture ? { capture: autoCapture } : {}) },
      ...(actionId ? { actionId } : {}),
      ...(parentPrecedesHit ? { sourceEventIds: [item.record.id] } : {}),
    });
  };

  const materializeParticle = (
    item: ResolvedActionItem,
    slotKey: string,
    ordinal: number,
    spawnMs: number,
    arriveMs: number,
    decl: ActionParticleDeclaration,
    resolved: ResolvedParticleSuccess,
    effect: string,
  ) => {
    if (resolved.expectedCount <= 0) return;
    const derivedFrom: DerivedRecordSource = { actionRecordId: item.record.id, slotKey, ordinal };
    const key = derivedSourceKey(derivedFrom);
    if (existingSlotKeys.has(key)) return;
    recordSpawned(key, {
      id: allocateId(item.record.id),
      actor: item.record.actor,
      kind: 'state-change',
      timeMs: clampMs(arriveMs),
      order: 0,
      provenance: 'derived',
      derivedFrom,
      timingSource: 'measured',
      derivedParticle: {
        element: decl.element,
        countMin: resolved.countMin,
        countMax: resolved.countMax,
        expectedCount: resolved.expectedCount,
        spawnMs: clampMs(spawnMs),
        sourceKind: decl.sourceKind,
        effect,
      },
      sourceEventIds: [item.record.id],
    });
  };

  const finalizeOrder = () => {
    const kindRank = (r: TimelineRecord) => (r.kind === 'capture' ? 0 : r.kind === 'state-change' ? 1 : 2);
    const byTime = new Map<number, TimelineRecord[]>();
    for (const record of spawnedRecords) {
      const bucket = byTime.get(record.timeMs) ?? [];
      bucket.push(record);
      byTime.set(record.timeMs, bucket);
    }
    for (const [timeMs, bucket] of byTime.entries()) {
      bucket.sort(
        (a, b) => kindRank(a) - kindRank(b) || (spawnSeqById.get(a.id)! - spawnSeqById.get(b.id)!) || a.id.localeCompare(b.id),
      );
      const base = (maxOrderByTime.get(timeMs) ?? -1) + 1;
      bucket.forEach((record, idx) => {
        record.order = base + idx;
      });
    }
    spawnedRecords.sort(compareTimelineRecords);
    return spawnedRecords;
  };

  return { materializeHit, materializeParticle, finalizeOrder };
}

function collectDirectHitSlots(
  item: ResolvedActionItem,
  variant: string | undefined,
  spec: ReturnType<typeof resolveModeVariant>['spec'],
  timing: ResolvedActionTiming,
  gaps: TimelineTimingGap[],
): DirectHitSlot[] {
  const directSlots: DirectHitSlot[] = [];
  if (item.resolution.locked || item.resolution.ambiguous) {
    pushGap(gaps, item, 'hit-selection', item.resolution.gapReason ?? '动作含义存在歧义，已保留动作供手动指定');
  } else if (item.actionDef) {
    for (const entry of declaredHitTimings(spec, timing, timing.durationMs)) {
      directSlots.push({
        slotKey: `hit:${entry.hitId}`,
        hitId: entry.hitId,
        ordinal: entry.ordinal,
        landTimeMs: clampMs(item.startMs + entry.offsetMs),
        timingSource: entry.timingSource,
      });
      if (entry.timingSource === 'estimated' && timing.timingSource !== 'estimated') {
        pushGap(gaps, item, 'timing', `命中 ${entry.hitId} 缺少实测命中偏移，已按通用帧表排布`);
      }
    }
    if (spec.channel) {
      const rawHold = item.record.holdDurationMs ?? spec.channel.defaultDurationMs;
      const minHold = spec.channel.minDurationMs ?? 0;
      const maxHold = spec.channel.maxDurationMs ?? 3600000;
      const holdMs = Math.max(minHold, Math.min(maxHold, Math.round(rawHold)));
      const windupMs = spec.channel.windupMs ?? 0;
      const firstOffset = windupMs + (spec.channel.firstTickOffsetMs ?? spec.channel.tickIntervalMs);
      const endOffset = windupMs + holdMs;
      let tickOrdinal = 0;
      for (let offset = firstOffset; offset <= endOffset && tickOrdinal < 200; offset += spec.channel.tickIntervalMs) {
        directSlots.push({
          slotKey: `channel:${spec.channel.tickHitId}`,
          hitId: spec.channel.tickHitId,
          ordinal: tickOrdinal++,
          landTimeMs: clampMs(item.startMs + offset),
          timingSource: 'measured',
        });
      }
      if (spec.channel.finishHitId) {
        const finishOffset = endOffset + Math.round((spec.channel.recoveryMs ?? 0) / 2);
        directSlots.push({
          slotKey: `channel-finish:${spec.channel.finishHitId}`,
          hitId: spec.channel.finishHitId,
          ordinal: 0,
          landTimeMs: clampMs(item.startMs + finishOffset),
          timingSource: 'measured',
        });
      }
    }
  } else {
    const fallback = resolveFallbackHits(item.actor, item.skillId, item.kind, variant);
    if (fallback.gapReason) pushGap(gaps, item, 'hit-selection', fallback.gapReason);
    const base = timing.genericHitOffsetMs ?? Math.round(timing.durationMs / 2);
    const ordinalByHit = new Map<string, number>();
    for (const [idx, hitId] of fallback.hitIds.entries()) {
      const ordinal = ordinalByHit.get(hitId) ?? 0;
      ordinalByHit.set(hitId, ordinal + 1);
      directSlots.push({
        slotKey: `hit:${hitId}`,
        hitId,
        ordinal,
        landTimeMs: clampMs(item.startMs + Math.max(0, Math.round(base + idx * 120))),
        timingSource: 'estimated',
      });
    }
  }
  directSlots.sort((a, b) => a.landTimeMs - b.landTimeMs);
  return directSlots;
}

// ---------------------------------------------------------------------------
// Action child spawner
// ---------------------------------------------------------------------------

/**
 * Pure static one-shot spawner for newly added action records.
 * Mutates `project` in place (timeline, definitions, optional buffs) without touching
 * existing records or children of actions outside `actionRecordIds`.
 */
export function spawnActionChildren(
  project: Project,
  actionRecordIds: readonly string[],
  options: SpawnActionChildrenOptions = {},
): SpawnActionChildrenResult {
  const targetIds = new Set(actionRecordIds);
  if (!targetIds.size) return { spawnedRecords: [], spawnedBuffs: [], spawnedStates: [], gaps: [] };

  const actorsById = new Map(project.candidate.actors.map(actor => [actor.id, actor]));
  const actorActionsByActor = new Map((project.actorActions ?? []).map(entry => [entry.actorId, entry.actions.actions]));
  const batchItems = project.timeline
    .filter(record => record.kind === 'action' && record.provenance !== 'derived' && targetIds.has(record.id))
    .sort(compareTimelineRecords)
    .map(record => resolveActionItem(record, actorsById.get(record.actor), actorActionsByActor.get(record.actor)));
  if (!batchItems.length) return { spawnedRecords: [], spawnedBuffs: [], spawnedStates: [], gaps: [] };

  const book = createDerivedRecordBook(project.timeline);
  const gaps: TimelineTimingGap[] = [];
  const clock = createJumpingClock(0);
  const particleState = createParticleState();
  const summonState = createSummonState();
  const summons = createSummonController({
    clock,
    state: summonState,
    particleState,
    gaps,
    materializeHit: book.materializeHit,
    materializeParticle: book.materializeParticle,
  });

  for (const item of batchItems) {
    clock.schedule(item.startMs, ClockBand.ACT, () => {
      const { variant, spec } = resolveModeVariant(item, summonState.activeSummonModes);
      const timing = resolveActionTiming({
        weaponType: item.build?.character.identity.weaponType,
        kind: item.kind,
        variant,
        actionDef: item.actionDef,
        durationOverrideMs: item.record.durationOverrideMs,
        holdDurationMs: item.record.holdDurationMs,
      });
      if (timing.timingSource === 'estimated' && timing.gapReason) pushGap(gaps, item, 'timing', timing.gapReason);

      const directSlots = collectDirectHitSlots(item, variant, spec, timing, gaps);
      for (const slot of directSlots) {
        clock.schedule(slot.landTimeMs, ClockBand.LAND, () =>
          book.materializeHit(item, slot.slotKey, slot.ordinal, slot.landTimeMs, slot.hitId, slot.timingSource, item.actionDef ? item.actionId : undefined),
        );
      }

      const toggle = spec.behavior?.toggleSummonModeAfterLastHit;
      if (toggle && directSlots.length && !item.resolution.locked) {
        summons.scheduleModeToggle(item, toggle.mode, toggle.delayMs, directSlots[directSlots.length - 1].landTimeMs);
      }

      const validSummons = collectValidSummons(item, spec.summonCadences, spec.behavior?.summonSpawnOffsetMs, gaps);
      const tickParticles = resolveAndScheduleActionParticles({
        item,
        particles: spec.particles,
        hasValidSummons: validSummons.length > 0,
        clock,
        state: particleState,
        gaps,
        materializeParticle: book.materializeParticle,
      });
      summons.spawnSummons(item, validSummons, tickParticles);
    });
  }

  clock.drain();

  const spawnedRecords = book.finalizeOrder();
  project.timeline.push(...spawnedRecords);

  const parentRecordIds = batchItems.map(i => i.record.id);
  const spawnedBuffs = options.spawnBuffs !== false
    ? spawnBuffsForRecords(project, parentRecordIds)
    : [];
  const spawnedStates = options.spawnStates !== false
    ? spawnStatesForRecords(project, parentRecordIds)
    : [];

  return { spawnedRecords, spawnedBuffs, spawnedStates, gaps };
}
