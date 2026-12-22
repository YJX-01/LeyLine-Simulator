import type { Project, Value } from '@leyline/schema';
import type {
  ProjectedBuffBar,
  ProjectedStateItem,
  TimelineProjection,
  TimelineQuickBuffOption,
} from '../../domain/timeline';

export interface StanceTransitionRule {
  id: string;
  entersOnActionIds?: readonly string[];
  exitsOnActionIds?: readonly string[];
}

export function resolveNextActorStance(
  stances: readonly StanceTransitionRule[],
  currentStanceId: string | null,
  resolvedActionId: string | undefined,
): { nextStanceId: string | null; changed: boolean } {
  if (!resolvedActionId || !stances.length) {
    return { nextStanceId: currentStanceId, changed: false };
  }
  for (const stance of stances) {
    if (stance.entersOnActionIds?.includes(resolvedActionId)) {
      return {
        nextStanceId: stance.id,
        changed: currentStanceId !== stance.id,
      };
    }
  }
  if (currentStanceId) {
    const activeStance = stances.find(entry => entry.id === currentStanceId);
    if (activeStance?.exitsOnActionIds?.includes(resolvedActionId)) {
      return { nextStanceId: null, changed: true };
    }
  }
  return { nextStanceId: currentStanceId, changed: false };
}

export function resolveRangeSelectionIds(
  sortedRecordIds: readonly string[],
  anchorId: string,
  targetId: string,
): string[] | null {
  const startIdx = sortedRecordIds.indexOf(anchorId);
  const endIdx = sortedRecordIds.indexOf(targetId);
  if (startIdx < 0 || endIdx < 0) return null;
  const [lo, hi] = startIdx <= endIdx ? [startIdx, endIdx] : [endIdx, startIdx];
  return sortedRecordIds.slice(lo, hi + 1);
}

export function resolveBuffRecipientId(
  actors: readonly { id: string }[],
  activeActorId: string,
  option: Pick<TimelineQuickBuffOption, 'globalKind' | 'recipientScope' | 'isHandoff' | 'actorId'>,
): string | undefined {
  const isRecipientScoped = !option.globalKind
    && (option.recipientScope === 'on-field' || option.recipientScope === 'specific');
  if (!isRecipientScoped) return undefined;
  if (option.isHandoff && activeActorId === option.actorId) {
    return actors.find(member => member.id !== option.actorId)?.id ?? option.actorId;
  }
  return activeActorId || option.actorId;
}

export function findProjectedBuffBarByRecordId(
  projection: TimelineProjection,
  preferredLaneId: string,
  recordId: string,
  preferGlobal: boolean,
): ProjectedBuffBar | undefined {
  if (preferGlobal) {
    const globalMatch = projection.globalBuffs.find(bar => bar.recordId === recordId);
    if (globalMatch) return globalMatch;
  }
  const preferred = projection.byActor.get(preferredLaneId)?.buffs.find(bar => bar.recordId === recordId);
  if (preferred) return preferred;
  for (const lane of projection.byActor.values()) {
    const match = lane.buffs.find(bar => bar.recordId === recordId);
    if (match) return match;
  }
  return projection.globalBuffs.find(bar => bar.recordId === recordId);
}

export function resolveActionResizeBounds(
  nextStartMs: number,
  nextDurationMs: number,
): { startMs: number; durationMs: number } {
  return {
    startMs: Math.max(0, Math.round(nextStartMs)),
    durationMs: Math.max(50, Math.round(nextDurationMs)),
  };
}

export function computeBuffResizeRange(
  existing: { startMs: number; endMs: number },
  edge: 'start' | 'end',
  nextMs: number,
): { startMs: number; endMs: number } | null {
  const startMs = edge === 'start' ? Math.min(nextMs, existing.endMs - 10) : existing.startMs;
  const endMs = edge === 'end' ? Math.max(nextMs, existing.startMs + 10) : existing.endMs;
  if (startMs === existing.startMs && endMs === existing.endMs) return null;
  return { startMs, endMs };
}

export function computeStateMoveRange(
  existingStartMs: number,
  existingEndMs: number,
  nextStartMs: number,
): { startMs: number; endMs: number } | null {
  const clampedStart = Math.max(0, Math.round(nextStartMs));
  if (clampedStart === existingStartMs) return null;
  const durationMs = Math.max(10, existingEndMs - existingStartMs);
  return {
    startMs: clampedStart,
    endMs: Math.max(clampedStart + 10, clampedStart + durationMs),
  };
}

export function computeStateResizeRange(
  baseStartMs: number,
  baseEndMs: number,
  edge: 'start' | 'end',
  nextMs: number,
): { startMs: number; endMs: number } | null {
  const startMs = edge === 'start' ? Math.max(0, Math.min(Math.round(nextMs), baseEndMs - 10)) : baseStartMs;
  const endMs = edge === 'end' ? Math.max(Math.round(nextMs), baseStartMs + 10) : baseEndMs;
  if (startMs === baseStartMs && endMs === baseEndMs) return null;
  return { startMs, endMs };
}

export function fallbackStateOverrideValue(item: Pick<ProjectedStateItem, 'value' | 'variable'>): Value {
  if (item.value) return item.value;
  if (item.variable.type.kind === 'boolean') return { kind: 'boolean', value: true };
  if (item.variable.type.kind === 'quantity') {
    return { kind: 'quantity', unit: item.variable.type.unit, value: item.variable.capacity ?? 1 };
  }
  return { kind: 'enum', value: item.variable.type.values[0] ?? 'default' };
}

export function resolveBuffSelectionActorId(
  actors: readonly { id: string }[],
  bar: Pick<ProjectedBuffBar, 'laneId' | 'ownerId'>,
): { focusGlobal: boolean; actorId?: string } {
  if (bar.laneId === 'global') return { focusGlobal: true };
  if (actors.some(actor => actor.id === bar.laneId)) return { focusGlobal: false, actorId: bar.laneId };
  return { focusGlobal: false, actorId: bar.ownerId };
}

export function resolveRecordDisplayName(
  actors: Project['candidate']['actors'],
  actorId: string,
): string {
  const target = actors.find(actor => actor.id === actorId);
  return target?.name ?? target?.build?.character.identity.name ?? actorId;
}
