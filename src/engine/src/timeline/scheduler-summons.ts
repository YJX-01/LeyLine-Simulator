import {
  type ActionSummonCadence,
  type TimelineTimingGap,
} from '@leyline/schema';
import { ClockBand, type JumpingClock } from './jumping-clock';
import { scheduleSummonTickParticles, type ParticleScheduleState } from './scheduler-particles';
import {
  clampMs,
  missingSummonFields,
  modeKey,
  pushGap,
  type ActiveSummonInstance,
  type MaterializeHitFn,
  type MaterializeParticleFn,
  type ResolvedActionItem,
  type ResolvedTickParticle,
  type ValidSummonWindow,
} from './scheduler-types';

/** Per-run summon lifecycle state. Always instantiated per spawnActionChildren call. */
export interface SummonScheduleState {
  readonly activeSummons: Map<string, ActiveSummonInstance[]>;
  readonly activeSummonModes: Set<string>;
  tokenSeq: number;
}

export function createSummonState(): SummonScheduleState {
  return {
    activeSummons: new Map<string, ActiveSummonInstance[]>(),
    activeSummonModes: new Set<string>(),
    tokenSeq: 0,
  };
}

export function summonHitSlot(cadence: ActionSummonCadence, ordinal: number) {
  const shared = cadence.sharedSlot;
  return {
    slotKey: `summon:${shared?.key ?? cadence.id}`,
    ordinal: shared ? ordinal * shared.stride + shared.offset : ordinal,
  };
}

export function stepSummonInterval(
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

export function collectValidSummons(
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

export function createSummonController(deps: {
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
