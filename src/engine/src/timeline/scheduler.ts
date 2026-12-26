import {
  DEFAULT_PROJECT_TIMING,
  OPTIMAL_ACTION_DELAYS_MS,
  characterHitRef,
  derivedSourceKey,
  findBuildHit,
  type ActionDelayKey,
  type ActionKind,
  type ActionParticleDeclaration,
  type ActionSummonCadence,
  type CancelActionKind,
  type DerivedRecordSource,
  type Project,
  type ProjectTimingSettings,
  type ScheduledActionSummary,
  type ScheduledParticleEvent,
  type TimelineBuff,
  type TimelineScheduleReport,
  type TimelineTimingGap,
  type TimingSource,
} from '@leyline/schema';
import {
  inferActionKind,
  mergeActionVariantSpec,
  particleCooldownKey,
  resolveActionParticleDeclaration,
  resolveRecordedAction,
  takeParticleTrigger,
  type ActionDefResolution,
  type CharacterActionEntry,
  type MergedActionSpec,
} from '../calculation/project/actions';
import { spawnBuffsForRecords } from './buff-spawner';
import {
  framesToMs,
  resolveActionTiming,
  resolveFallbackHits,
  type ResolvedActionTiming,
} from './timing';

// ---------------------------------------------------------------------------
// Discrete-event jumping clock
// ---------------------------------------------------------------------------

const DEFAULT_MAX_CLOCK_TASKS = 50000;

/** Same-millisecond execution bands; strictly ordered EXPIRE -> TICK -> LAND -> ACT. */
export const ClockBand = {
  EXPIRE: 0,
  TICK: 10,
  LAND: 20,
  ACT: 30,
} as const;
export type ClockBand = (typeof ClockBand)[keyof typeof ClockBand];

type ClockTask = () => void;

interface HeapNode {
  timeMs: number;
  band: ClockBand;
  seq: number;
  run: ClockTask;
}

function comesBefore(a: HeapNode, b: HeapNode): boolean {
  if (a.timeMs !== b.timeMs) return a.timeMs < b.timeMs;
  if (a.band !== b.band) return a.band < b.band;
  return a.seq < b.seq;
}

/** Binary min-heap keyed by (timeMs, band, seq) for O(E log E) discrete-event scheduling. */
class EventMinHeap {
  private readonly items: HeapNode[] = [];

  get size(): number {
    return this.items.length;
  }

  peek(): HeapNode | undefined {
    return this.items[0];
  }

  push(node: HeapNode): void {
    const arr = this.items;
    arr.push(node);
    let idx = arr.length - 1;
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      if (!comesBefore(arr[idx], arr[parent])) break;
      const tmp = arr[idx];
      arr[idx] = arr[parent];
      arr[parent] = tmp;
      idx = parent;
    }
  }

  pop(): HeapNode | undefined {
    const arr = this.items;
    if (!arr.length) return undefined;
    const head = arr[0];
    const tail = arr.pop()!;
    if (arr.length > 0) {
      arr[0] = tail;
      let idx = 0;
      const len = arr.length;
      for (;;) {
        const left = (idx << 1) + 1;
        const right = left + 1;
        let smallest = idx;
        if (left < len && comesBefore(arr[left], arr[smallest])) smallest = left;
        if (right < len && comesBefore(arr[right], arr[smallest])) smallest = right;
        if (smallest === idx) break;
        const tmp = arr[idx];
        arr[idx] = arr[smallest];
        arr[smallest] = tmp;
        idx = smallest;
      }
    }
    return head;
  }
}

interface JumpingClock {
  readonly now: number;
  readonly latecomers: number;
  readonly size: number;
  readonly processed: number;
  schedule(timeMs: number, band: ClockBand, run: ClockTask): boolean;
  peek(): number | null;
  drain(): void;
}

/** Discrete-event jumping clock that leaps directly between scheduled timestamps. */
export function createJumpingClock(startMs = 0, maxTasks = DEFAULT_MAX_CLOCK_TASKS): JumpingClock {
  const heap = new EventMinHeap();
  let now = Math.max(0, Math.round(startMs));
  let seq = 0;
  let latecomers = 0;
  let processed = 0;

  return {
    get now() {
      return now;
    },
    get latecomers() {
      return latecomers;
    },
    get size() {
      return heap.size;
    },
    get processed() {
      return processed;
    },
    schedule(timeMs, band, run) {
      if (processed + heap.size >= maxTasks) return false;
      let at = Math.round(timeMs);
      if (at < now) {
        latecomers++;
        at = now;
      }
      heap.push({ timeMs: at, band, seq: seq++, run });
      return true;
    },
    peek() {
      return heap.peek()?.timeMs ?? null;
    },
    drain() {
      while (processed < maxTasks) {
        const top = heap.pop();
        if (!top) break;
        if (top.timeMs > now) now = top.timeMs;
        processed++;
        top.run();
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Shared scheduler types & action-item helpers
// ---------------------------------------------------------------------------

const TIMELINE_MAX_MS = 3600000;
const MAX_ID_LEN = 160;

const DELAY_KEYS: Partial<Record<ActionKind, ActionDelayKey>> = {
  swap: 'swap',
  skill: 'skill',
  burst: 'burst',
  normal: 'attack',
  charged: 'charge',
  aim: 'aim',
  dash: 'dash',
  jump: 'jump',
};

type TimelineRecord = Project['timeline'][number];
type ActorEntry = Project['candidate']['actors'][number];

interface SpawnActionChildrenOptions {
  /** Optional timing settings override; defaults to project.timing or DEFAULT_PROJECT_TIMING. */
  timing?: ProjectTimingSettings;
  /** Whether to also spawn triggered TimelineBuff entries via spawnBuffsForRecords (defaults true). */
  spawnBuffs?: boolean;
}

interface SpawnActionChildrenResult {
  spawnedRecords: Project['timeline'][number][];
  spawnedBuffs: TimelineBuff[];
  gaps: TimelineTimingGap[];
}

export interface SummarizeScheduleOptions {
  /** Optional timing settings override; defaults to project.timing or DEFAULT_PROJECT_TIMING. */
  timing?: ProjectTimingSettings;
  /** Optional per-action next-cancel-kind override for sequential quick-input timing queries. */
  nextKindOverrides?: ReadonlyMap<string, CancelActionKind>;
}

interface ResolvedActionItem {
  record: TimelineRecord;
  actor?: ActorEntry;
  build?: ActorEntry['build'];
  resolution: ActionDefResolution;
  actionDef?: CharacterActionEntry;
  kind: ActionKind;
  actionId?: string;
  skillId?: string;
  startMs: number;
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

const clampMs = (ms: number): number =>
  Number.isFinite(ms) ? Math.max(0, Math.min(TIMELINE_MAX_MS, Math.round(ms))) : 0;

const byTimelineOrder = (a: TimelineRecord, b: TimelineRecord): number =>
  a.timeMs - b.timeMs || a.order - b.order || a.id.localeCompare(b.id);

const modeKey = (actorId: string, mode: string): string => JSON.stringify([actorId, mode]);

const toCancelKind = (kind: ActionKind): CancelActionKind | undefined =>
  kind === 'other' ? undefined : kind;

function resolveEffectiveTiming(project: Project, override?: ProjectTimingSettings): ProjectTimingSettings {
  const timing = override ?? project.timing ?? DEFAULT_PROJECT_TIMING;
  return {
    ...timing,
    delaysMs: timing.mode === 'optimal' ? { ...OPTIMAL_ACTION_DELAYS_MS } : { ...timing.delaysMs },
  };
}

function resolveActionItem(
  record: TimelineRecord,
  actorsById: ReadonlyMap<string, ActorEntry>,
  actionStatesByActor: ReadonlyMap<string, readonly CharacterActionEntry[]>,
): ResolvedActionItem {
  const actor = actorsById.get(record.actor);
  const build = actor?.build;
  const talent = build?.character.talents.find(t => t.id === record.skillId);
  const resolution = resolveRecordedAction(record, build, actionStatesByActor.get(record.actor));
  const actionDef = resolution.action;
  const kind = inferActionKind({
    actionKind: record.actionKind,
    actionVariant: record.actionVariant,
    fieldSwitch: Boolean(record.fieldSwitch),
    talentCategory: talent?.category,
    actionDefKind: actionDef?.kind,
  });
  return {
    record,
    actor,
    build,
    resolution,
    actionDef,
    kind,
    actionId: record.actionId ?? actionDef?.id,
    skillId: record.skillId ?? actionDef?.skillId ?? talent?.id,
    startMs: clampMs(record.timeMs),
  };
}

function resolveModeVariant(item: ResolvedActionItem, activeModes: Set<string>) {
  let variant = item.resolution.variantKey ?? item.record.actionVariant;
  const modeVariant = item.actionDef?.summonModeVariant;
  if (modeVariant && !item.resolution.locked) {
    const key = modeKey(item.record.actor, modeVariant.mode);
    if (variant === modeVariant.variant) activeModes.add(key);
    if (activeModes.has(key)) variant = modeVariant.variant;
  }
  return { variant, spec: mergeActionVariantSpec(item.actionDef, variant) };
}

function pushGap(
  gaps: TimelineTimingGap[],
  item: ResolvedActionItem,
  area: NonNullable<TimelineTimingGap['area']>,
  reason: string,
): void {
  gaps.push({
    actorId: item.record.actor,
    actionRecordId: item.record.id,
    skillId: item.skillId,
    actionId: item.actionId,
    kind: item.kind,
    area,
    reason,
  });
}

function missingSummonFields(cadence: ActionSummonCadence, overrideSpawnOffset?: number | null): string[] {
  const missing: string[] = [];
  if ((overrideSpawnOffset ?? cadence.spawnOffsetMs) === null) missing.push('spawnOffsetMs');
  if (cadence.firstTickOffsetMs === null) missing.push('firstTickOffsetMs');
  if (cadence.durationMs === null) missing.push('durationMs');
  return missing;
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
    spawnedRecords.sort(byTimelineOrder);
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
// Read-only schedule summarizer & transition delay
// ---------------------------------------------------------------------------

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
  if (timing.mode === 'optimal' || !prevActorId || nextKind === 'swap' || prevKind === 'swap') return 0;
  if (prevActorId !== nextActorId) return Math.max(0, Math.round(timing.delaysMs.swap));
  if (timing.inputBufferExemptions !== false && prevKind === 'normal' && (nextKind === 'normal' || nextKind === 'charged')) return 0;
  const key = DELAY_KEYS[nextKind];
  return key ? Math.max(0, Math.round(timing.delaysMs[key])) : 0;
}

function collectActionSummaryGaps(params: {
  gaps: TimelineTimingGap[];
  item: ResolvedActionItem;
  variant: string | undefined;
  spec: ReturnType<typeof resolveModeVariant>['spec'];
  resolved: { timingSource: TimingSource; gapReason?: string };
}): void {
  const { gaps, item, variant, spec, resolved } = params;
  if (spec.behavior && Object.hasOwn(spec.behavior, 'cooldownStartOffsetMs') && spec.behavior.cooldownStartOffsetMs === null) {
    pushGap(gaps, item, 'resource', '冷却起算偏移未测定（null），当前按施放起点起算冷却');
  }
  if (item.kind === 'burst' && spec.behavior && Object.hasOwn(spec.behavior, 'energyDrainOffsetMs') && spec.behavior.energyDrainOffsetMs === null) {
    pushGap(gaps, item, 'resource', '爆发耗能偏移未测定（null），当前按施放起点检查能量');
  }
  if (resolved.timingSource === 'estimated' && resolved.gapReason) {
    pushGap(gaps, item, 'timing', resolved.gapReason);
  }
  if (item.resolution.locked || item.resolution.ambiguous) {
    pushGap(gaps, item, 'hit-selection', item.resolution.gapReason ?? '动作含义存在歧义，已保留动作供手动指定');
  } else if (!item.actionDef && item.kind !== 'swap') {
    const fallback = resolveFallbackHits(item.actor, item.skillId, item.kind, variant);
    if (fallback.gapReason) pushGap(gaps, item, 'hit-selection', fallback.gapReason);
  }
  for (const cadence of spec.summonCadences) {
    const missing = missingSummonFields(cadence, spec.behavior?.summonSpawnOffsetMs);
    if (missing.length) {
      pushGap(gaps, item, 'summon', `召唤物节拍 ${cadence.id} 缺少已测定字段（${missing.join('、')}），暂未展开节拍命中`);
    }
  }
  for (const particle of spec.particles) {
    const res = resolveActionParticleDeclaration(particle);
    if (!res.ok) pushGap(gaps, item, 'particle', res.reason);
  }
  if (spec.applications.length) {
    const hasNull = spec.applications.some(app => app.offsetMs === null || app.units === null);
    pushGap(
      gaps,
      item,
      'application',
      hasNull
        ? '动作包含元素附着声明（部分偏移或元素量未测定 null），当前阶段仅存储并在 P3 附着引擎中推导'
        : '动作包含元素附着声明，当前阶段仅存储并在 P3 附着与 ICD 引擎中推导',
    );
  }
}

/**
 * Pure read-only timeline action schedule summarizer.
 * Never mutates `project` or `project.timeline`.
 */
export function summarizeTimelineSchedule(
  project: Project,
  options: SummarizeScheduleOptions = {},
): TimelineScheduleReport {
  const effectiveTiming = resolveEffectiveTiming(project, options.timing);
  const actorsById = new Map(project.candidate.actors.map(actor => [actor.id, actor]));
  const actionStatesByActor = new Map((project.actionStates ?? []).map(state => [state.actorId, state.actions.actions]));
  const items = project.timeline
    .filter(record => (record.kind === 'action' || Boolean(record.fieldSwitch)) && record.provenance !== 'derived')
    .sort(byTimelineOrder)
    .map(record => resolveActionItem(record, actorsById, actionStatesByActor));

  const actions: ScheduledActionSummary[] = [];
  const gaps: TimelineTimingGap[] = [];
  const activeModes = new Set<string>();

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const next = items[i + 1];
    const overrideNextKind = options.nextKindOverrides?.get(item.record.id);
    const { variant, spec } = resolveModeVariant(item, activeModes);

    const swapMs = effectiveTiming.mode === 'optimal' ? 0 : effectiveTiming.delaysMs.swap;
    const baseResolved = item.kind === 'swap' && item.record.durationOverrideMs === undefined
      ? { durationMs: swapMs, cancelMs: swapMs, timingSource: 'measured' as TimingSource, gapReason: undefined }
      : resolveActionTiming({
          weaponType: item.build?.character.identity.weaponType,
          kind: item.kind,
          variant,
          actionDef: item.actionDef,
          durationOverrideMs: item.record.durationOverrideMs,
          holdDurationMs: item.record.holdDurationMs,
        });

    const gapToNextMs = next ? Math.max(0, next.startMs - item.startMs) : Infinity;
    const isWithinCancelWindow = Boolean(overrideNextKind) || (Boolean(next) && gapToNextMs <= baseResolved.durationMs);
    const nextCancelKind = overrideNextKind
      ?? (isWithinCancelWindow && next
        ? (next.record.actor !== item.record.actor ? 'swap' : toCancelKind(next.kind))
        : undefined);

    const resolved = nextCancelKind
      ? (item.kind === 'swap' && item.record.durationOverrideMs === undefined
          ? baseResolved
          : resolveActionTiming({
              weaponType: item.build?.character.identity.weaponType,
              kind: item.kind,
              variant,
              nextKind: nextCancelKind,
              actionDef: item.actionDef,
              durationOverrideMs: item.record.durationOverrideMs,
              holdDurationMs: item.record.holdDurationMs,
            }))
      : baseResolved;

    const effectiveWindupMs = !next || Boolean(overrideNextKind) || item.record.durationOverrideMs !== undefined || item.kind === 'swap'
      ? resolved.cancelMs
      : gapToNextMs > resolved.durationMs
        ? resolved.durationMs
        : Math.min(resolved.durationMs, Math.max(resolved.cancelMs, gapToNextMs));

    collectActionSummaryGaps({ gaps, item, variant, spec, resolved });

    const toggle = spec.behavior?.toggleSummonModeAfterLastHit;
    if (toggle && !item.resolution.locked && spec.hits.length) {
      const key = modeKey(item.record.actor, toggle.mode);
      if (!activeModes.delete(key)) activeModes.add(key);
    }

    actions.push({
      actionRecordId: item.record.id,
      actorId: item.record.actor,
      kind: item.kind,
      ...(variant ? { variant } : {}),
      startMs: item.startMs,
      endMs: clampMs(item.startMs + resolved.durationMs),
      cancelReadyMs: clampMs(item.startMs + resolved.cancelMs),
      windupMs: effectiveWindupMs,
      hitlagMs: 0,
      attackSpeed: 1,
      timingSource: resolved.timingSource,
      warnings: [],
    });
  }

  const particles: ScheduledParticleEvent[] = project.timeline
    .filter(record => Boolean(record.derivedParticle))
    .sort(byTimelineOrder)
    .map(record => ({
      actionRecordId: record.derivedFrom?.actionRecordId ?? record.sourceEventIds?.[0] ?? record.id,
      actorId: record.actor,
      element: record.derivedParticle!.element,
      countMin: record.derivedParticle!.countMin,
      countMax: record.derivedParticle!.countMax,
      expectedCount: record.derivedParticle!.expectedCount,
      spawnMs: record.derivedParticle!.spawnMs,
      arriveMs: clampMs(record.timeMs),
      sourceKind: record.derivedParticle!.sourceKind,
    }));

  const derivedRecordIds = project.timeline
    .filter(record => record.provenance === 'derived' && record.kind === 'damage')
    .map(record => record.id);

  return { mode: effectiveTiming.mode, actions, gaps, particles, derivedRecordIds, latecomers: 0, conflicts: [] };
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
  if (!targetIds.size) return { spawnedRecords: [], spawnedBuffs: [], gaps: [] };

  const actorsById = new Map(project.candidate.actors.map(actor => [actor.id, actor]));
  const actionStatesByActor = new Map((project.actionStates ?? []).map(state => [state.actorId, state.actions.actions]));
  const batchItems = project.timeline
    .filter(record => record.kind === 'action' && record.provenance !== 'derived' && targetIds.has(record.id))
    .sort(byTimelineOrder)
    .map(record => resolveActionItem(record, actorsById, actionStatesByActor));
  if (!batchItems.length) return { spawnedRecords: [], spawnedBuffs: [], gaps: [] };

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

  const spawnedBuffs = options.spawnBuffs !== false
    ? spawnBuffsForRecords(project, batchItems.map(i => i.record.id))
    : [];

  return { spawnedRecords, spawnedBuffs, gaps };
}
