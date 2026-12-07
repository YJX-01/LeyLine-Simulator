import { derivedSourceKey, hitBelongsToCharacter, type Build, type Project } from '@leyline/schema';

type TimelineRecord = Project['timeline'][number];

export interface ScheduledHitSlotDescriptor {
  actionRecordId: string;
  actorId: string;
  slotKey: string;
  ordinal: number;
  hitId: string;
  baseTimeMs: number;
  /** Whether loose 1:1 timestamp-blind reuse is allowed when only one slot exists (true for direct hits; false for summon ticks). */
  allowLooseMatch?: boolean;
}

/**
 * Returns true when a manual (non-derived) damage record belongs to the given action cast.
 *
 * Priority separates action ownership from snapshot capture:
 * 1. If `sourceEventIds` explicitly references any known action record, ONLY those action IDs
 *    count as the owning cast — `damage.capture.recordId` is treated strictly as snapshot source.
 * 2. Only when `sourceEventIds` declares no action ownership may `damage.capture.recordId` act
 *    as a fallback cast reference for legacy manual hits.
 */
export function isManualHitReferencingAction(
  record: TimelineRecord,
  actionRecordId: string,
  knownActionIds?: ReadonlySet<string>,
): boolean {
  if (record.kind !== 'damage' || !record.damage) return false;
  if (record.provenance === 'derived' || record.derivedFrom) return false;
  if (record.reactionEvent || record.sceneHit) return false;
  const explicitActionSources = knownActionIds
    ? (record.sourceEventIds ?? []).filter(id => knownActionIds.has(id))
    : (record.sourceEventIds ?? []);
  if (explicitActionSources.length > 0) {
    return explicitActionSources.includes(actionRecordId);
  }
  return record.damage.capture?.recordId === actionRecordId;
}

/**
 * Reconciles legacy/manual damage records referencing an action cast with the action's scheduled derived slots.
 *
 * Rules:
 * - Only considers manual damage records belonging to the same actor & hit that explicitly reference `actionRecordId`.
 * - Never claims a record that has already been adopted by another slot or matched via `existingDerivedByKey`.
 * - Reuses a manual record ONLY when correspondence is unique:
 *   1. Single unmatched slot & single unclaimed candidate for `(actionRecordId, hitId)` -> unique 1:1 reuse.
 *   2. Multiple slots or multiple candidates for `(actionRecordId, hitId)` -> only reuse when a candidate uniquely
 *      matches a slot's exact `baseTimeMs` (and no other slot/candidate shares that timestamp).
 * - Multi-hit casts are never mis-merged into one hit.
 */
export type ManualHitIndex = Map<string, Map<string, Map<string, TimelineRecord[]>>>;

/**
 * Pre-index manual damage records by `(owningActionRecordId -> actorId -> hitId)` once per expansion
 * so per-action reconciliation runs in O(slots) instead of scanning all manual records on every action.
 */
export function createManualHitIndex(
  manualRecords: readonly TimelineRecord[],
  knownActionIds?: ReadonlySet<string>,
): ManualHitIndex {
  const index: ManualHitIndex = new Map();
  for (const record of manualRecords) {
    if (record.kind !== 'damage' || !record.damage) continue;
    if (record.provenance === 'derived' || record.derivedFrom) continue;
    if (record.reactionEvent || record.sceneHit) continue;
    const explicitActionSources = knownActionIds
      ? (record.sourceEventIds ?? []).filter(id => knownActionIds.has(id))
      : (record.sourceEventIds ?? []);
    const owners = explicitActionSources.length > 0
      ? explicitActionSources
      : (record.damage.capture?.recordId ? [record.damage.capture.recordId] : []);
    if (!owners.length) continue;
    const hitId = record.damage.hit.hitId;
    for (const ownerId of owners) {
      let byActor = index.get(ownerId);
      if (!byActor) {
        byActor = new Map();
        index.set(ownerId, byActor);
      }
      let byHit = byActor.get(record.actor);
      if (!byHit) {
        byHit = new Map();
        byActor.set(record.actor, byHit);
      }
      let list = byHit.get(hitId);
      if (!list) {
        list = [];
        byHit.set(hitId, list);
      }
      list.push(record);
    }
  }
  return index;
}

export function reconcileManualHitsForAction(params: {
  actionRecordId: string;
  actorId: string;
  build?: Build;
  slots: readonly ScheduledHitSlotDescriptor[];
  manualRecords: readonly TimelineRecord[];
  manualHitIndex?: ManualHitIndex;
  existingDerivedByKey: ReadonlyMap<string, TimelineRecord>;
  adoptedManualIds: Set<string>;
  knownActionIds?: ReadonlySet<string>;
  alreadyMatchedKeys?: ReadonlySet<string>;
  allowLooseSingleMatch?: boolean;
}): Map<string, TimelineRecord> {
  const {
    actionRecordId,
    actorId,
    build,
    slots,
    manualRecords,
    manualHitIndex,
    existingDerivedByKey,
    adoptedManualIds,
    knownActionIds,
    alreadyMatchedKeys,
    allowLooseSingleMatch = true,
  } = params;
  const matched = new Map<string, TimelineRecord>();
  if (!slots.length) return matched;

  // Group unmatched slots by hitId while tracking total slot count per hitId (including already-derived slots)
  // so multi-hit / multi-tick casts never degrade into loose 1:1 timestamp-blind reuse.
  const totalSlotsByHitId = new Map<string, number>();
  const slotsByHitId = new Map<string, ScheduledHitSlotDescriptor[]>();
  for (const slot of slots) {
    totalSlotsByHitId.set(slot.hitId, (totalSlotsByHitId.get(slot.hitId) ?? 0) + 1);
    const key = derivedSourceKey({
      actionRecordId: slot.actionRecordId,
      slotKey: slot.slotKey,
      ordinal: slot.ordinal,
    });
    if (existingDerivedByKey.has(key) || alreadyMatchedKeys?.has(key)) continue;
    const list = slotsByHitId.get(slot.hitId) ?? [];
    list.push(slot);
    slotsByHitId.set(slot.hitId, list);
  }
  if (!slotsByHitId.size) return matched;

  // Collect unclaimed manual damage records explicitly referencing this action cast
  const candidatesByHitId = new Map<string, TimelineRecord[]>();
  if (manualHitIndex) {
    const byHit = manualHitIndex.get(actionRecordId)?.get(actorId);
    if (byHit) {
      for (const hitId of slotsByHitId.keys()) {
        const indexed = byHit.get(hitId);
        if (!indexed?.length) continue;
        const filtered: TimelineRecord[] = [];
        for (const record of indexed) {
          if (adoptedManualIds.has(record.id)) continue;
          if (build && !hitBelongsToCharacter(record.damage!.hit, build.character)) continue;
          filtered.push(record);
        }
        if (filtered.length) candidatesByHitId.set(hitId, filtered);
      }
    }
  } else {
    for (const record of manualRecords) {
      if (adoptedManualIds.has(record.id)) continue;
      if (record.actor !== actorId) continue;
      if (!isManualHitReferencingAction(record, actionRecordId, knownActionIds)) continue;
      const hit = record.damage!.hit;
      if (!slotsByHitId.has(hit.hitId)) continue;
      if (build && !hitBelongsToCharacter(hit, build.character)) continue;
      const list = candidatesByHitId.get(hit.hitId) ?? [];
      list.push(record);
      candidatesByHitId.set(hit.hitId, list);
    }
  }

  for (const [hitId, hitSlots] of slotsByHitId.entries()) {
    const candidates = candidatesByHitId.get(hitId);
    if (!candidates?.length) continue;

    const totalSlots = totalSlotsByHitId.get(hitId) ?? hitSlots.length;
    if (
      allowLooseSingleMatch
      && totalSlots === 1
      && hitSlots.length === 1
      && hitSlots[0].allowLooseMatch !== false
      && candidates.length === 1
    ) {
      const slot = hitSlots[0];
      const candidate = candidates[0];
      const key = derivedSourceKey({
        actionRecordId: slot.actionRecordId,
        slotKey: slot.slotKey,
        ordinal: slot.ordinal,
      });
      matched.set(key, candidate);
      adoptedManualIds.add(candidate.id);
      continue;
    }

    // Multiple slots or multiple candidates: bucket by exact timestamp in O(S + C)
    const slotCountByTime = new Map<number, number>();
    for (const slot of hitSlots) {
      slotCountByTime.set(slot.baseTimeMs, (slotCountByTime.get(slot.baseTimeMs) ?? 0) + 1);
    }
    const candidatesByTime = new Map<number, TimelineRecord[]>();
    for (const candidate of candidates) {
      if (adoptedManualIds.has(candidate.id)) continue;
      const bucket = candidatesByTime.get(candidate.timeMs) ?? [];
      bucket.push(candidate);
      candidatesByTime.set(candidate.timeMs, bucket);
    }
    for (const slot of hitSlots) {
      if (slotCountByTime.get(slot.baseTimeMs) !== 1) continue;
      const sameTimeCandidates = candidatesByTime.get(slot.baseTimeMs);
      if (!sameTimeCandidates || sameTimeCandidates.length !== 1) continue;
      const candidate = sameTimeCandidates[0];
      if (adoptedManualIds.has(candidate.id)) continue;
      const key = derivedSourceKey({
        actionRecordId: slot.actionRecordId,
        slotKey: slot.slotKey,
        ordinal: slot.ordinal,
      });
      matched.set(key, candidate);
      adoptedManualIds.add(candidate.id);
    }
  }

  return matched;
}
