import {
  characterHitRef,
  derivedSourceKey,
  findBuildHit,
  type ActionParticleDeclaration,
  type DerivedRecordSource,
  type TimelineTimingGap,
  type TimingSource,
} from '@leyline/schema';
import type { MergedActionSpec } from '../calculation/project/action-resolution';
import { resolveFallbackHits } from './fallback-hits';
import { framesToMs, type ResolvedActionTiming } from './generic-timing';
import {
  boundedId,
  byTimelineOrder,
  clampMs,
  pushGap,
  type resolveModeVariant,
  type ResolvedActionItem,
  type ResolvedParticleSuccess,
  type TimelineRecord,
} from './scheduler-types';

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
export function createDerivedRecordBook(timeline: readonly TimelineRecord[]) {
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

export function collectDirectHitSlots(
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
