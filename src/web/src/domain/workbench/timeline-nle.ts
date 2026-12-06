import { projectSchema, type Project } from '@leyline/schema';
import { removeTimelineRecord } from './axis-input';
import { estimateActionTiming } from './timeline-actions';
import { clampTimeMs, TIMELINE_MAX_MS } from './timeline-scale';
import { nextRecordId } from './workbench-project';

export type EditableLayerId = 'action' | 'damage' | 'energy' | 'state';
export type RecordLayerId = EditableLayerId | 'buffs';
export type FocusLayerId = EditableLayerId | 'buffs' | 'monster';
export type DerivedLayerId = 'buffs' | 'auras' | 'monster';
export type TimelineLayerId = EditableLayerId | DerivedLayerId;

export interface TimelineClipboard {
  originMs: number;
  records: Project['timeline'][number][];
}

export interface BoxBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface SelectableItemBox {
  id: string;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export function stripSeparatorDot(raw: string): string {
  return raw.replace(/\s+·\s+/g, ' ');
}

export function nextCombatStateId(project: Project): string {
  const existing = new Set((project.combatStates ?? []).map(entry => entry.id));
  let index = existing.size + 1;
  while (existing.has(`state-${index}`)) index++;
  return `state-${index}`;
}

export function createProjectFromTeam(teamName: string, teamProject: Project): Project {
  const next = JSON.parse(JSON.stringify(teamProject)) as Project;
  next.id = crypto.randomUUID();
  next.name = `${teamName} 新轴`;
  next.candidate.id = `${next.id}-candidate`;
  return next;
}

export function recordLayerOf(record: Project['timeline'][number]): RecordLayerId {
  if (record.kind === 'damage') return 'damage';
  if (record.confirmedBuff) return 'buffs';
  if (record.particleSource || (record.kind === 'state-change' && Boolean(record.facts?.currentEnergy) && !record.fieldSwitch)) {
    return 'energy';
  }
  if (record.kind === 'action' || Boolean(record.fieldSwitch)) return 'action';
  return 'state';
}

export function isEditableLayer(layer: TimelineLayerId | RecordLayerId): layer is EditableLayerId {
  return layer === 'action' || layer === 'damage' || layer === 'energy' || layer === 'state';
}

export function sortTimelineRecords(records: readonly Project['timeline'][number][]): Project['timeline'][number][] {
  return [...records].sort((a, b) => a.timeMs - b.timeMs || a.order - b.order || a.id.localeCompare(b.id));
}

function enforceDependentOrder(project: Project): void {
  const byId = new Map(project.timeline.map(record => [record.id, record]));
  for (const record of project.timeline) {
    if (record.particleSource) {
      const source = byId.get(record.particleSource);
      if (source && (record.timeMs < source.timeMs || (record.timeMs === source.timeMs && record.order <= source.order))) {
        record.timeMs = clampTimeMs(source.timeMs + 1);
      }
    }
    const captureId = record.damage?.capture?.recordId;
    if (captureId) {
      const source = byId.get(captureId);
      if (source) {
        if (record.timeMs < source.timeMs) {
          record.timeMs = clampTimeMs(source.timeMs);
        }
        if (record.timeMs === source.timeMs && record.order <= source.order) {
          record.order = source.order + 1;
        }
      }
    }
  }
}

export interface MoveRecordParams {
  recordId: string;
  nextTimeMs: number;
}

export function moveTimelineRecord(project: Project, params: MoveRecordParams): boolean {
  const target = project.timeline.find(entry => entry.id === params.recordId);
  if (!target) return false;
  const clampedNext = clampTimeMs(params.nextTimeMs);
  if (clampedNext === target.timeMs) return false;
  target.timeMs = clampedNext;
  enforceDependentOrder(project);
  return true;
}

export function shiftSelectionRecords(
  project: Project,
  recordIds: ReadonlySet<string>,
  deltaMs: number,
): boolean {
  if (!recordIds.size || deltaMs === 0) return false;
  const targets = project.timeline.filter(entry => recordIds.has(entry.id));
  if (!targets.length) return false;
  const minTime = Math.min(...targets.map(entry => entry.timeMs));
  const maxTime = Math.max(...targets.map(entry => entry.timeMs));
  const clampedDelta = Math.max(-minTime, Math.min(TIMELINE_MAX_MS - maxTime, Math.round(deltaMs)));
  if (clampedDelta === 0) return false;
  for (const entry of targets) {
    entry.timeMs = clampTimeMs(entry.timeMs + clampedDelta);
  }
  enforceDependentOrder(project);
  return true;
}

export interface DeleteRecordsParams {
  recordIds: ReadonlySet<string>;
}

export function deleteTimelineRecords(project: Project, params: DeleteRecordsParams): number {
  const targets = project.timeline.filter(entry => params.recordIds.has(entry.id));
  if (!targets.length) return 0;
  for (const id of params.recordIds) {
    removeTimelineRecord(project, id);
  }
  return targets.length;
}

export function copyTimelineRecords(project: Project, recordIds: ReadonlySet<string>): TimelineClipboard | null {
  const selected = sortTimelineRecords(project.timeline.filter(entry => recordIds.has(entry.id)));
  if (!selected.length) return null;
  const originMs = selected[0].timeMs;
  return {
    originMs,
    records: selected.map(entry => JSON.parse(JSON.stringify(entry)) as Project['timeline'][number]),
  };
}

export function pasteTimelineRecords(
  project: Project,
  clipboard: TimelineClipboard,
  targetTimeMs: number,
): string[] {
  if (!clipboard.records.length) return [];
  const safeTarget = clampTimeMs(targetTimeMs);
  const validActors = new Set(project.candidate.actors.map(actor => actor.id));

  // Filter valid cloneable records before allocating IDs so skipped records never leave dangling remaps.
  const actorMatched = clipboard.records.filter(source => validActors.has(source.actor));
  const actorMatchedIds = new Set(actorMatched.map(source => source.id));
  const eligible = actorMatched.filter(source => !source.particleSource || actorMatchedIds.has(source.particleSource));
  if (!eligible.length) return [];

  const idMap = new Map<string, string>();
  const existingIds = new Set(project.timeline.map(entry => entry.id));
  const allocateId = () => {
    let candidate = nextRecordId(project);
    let idx = project.timeline.length + idMap.size + 1;
    while (existingIds.has(candidate)) {
      candidate = `record-${idx++}`;
    }
    existingIds.add(candidate);
    return candidate;
  };

  for (const source of eligible) {
    idMap.set(source.id, allocateId());
  }

  let nextOrder = Math.max(-1, ...project.timeline.map(entry => entry.order)) + 1;
  const clones: Project['timeline'][number][] = [];

  for (const source of eligible) {
    const clone = JSON.parse(JSON.stringify(source)) as Project['timeline'][number];
    const newId = idMap.get(source.id)!;
    clone.id = newId;
    clone.timeMs = clampTimeMs(safeTarget + (source.timeMs - clipboard.originMs));
    clone.order = nextOrder++;

    if (clone.sourceEventIds) {
      clone.sourceEventIds = clone.sourceEventIds
        .map(ref => idMap.get(ref) ?? (existingIds.has(ref) ? ref : undefined))
        .filter((ref): ref is string => Boolean(ref));
      if (!clone.sourceEventIds.length) delete clone.sourceEventIds;
    }

    if (clone.particleSource) {
      const remapped = idMap.get(clone.particleSource)!;
      clone.particleSource = remapped;
      clone.sourceEventIds = [remapped];
    }

    if (clone.summon) {
      clone.summon.nearby = clone.summon.nearby
        .map(ref => idMap.get(ref) ?? ref)
        .filter(ref => existingIds.has(ref));
      if (clone.summon.replace) {
        const replaced = idMap.get(clone.summon.replace) ?? clone.summon.replace;
        if (existingIds.has(replaced)) clone.summon.replace = replaced;
        else delete clone.summon.replace;
      }
    }

    if (clone.damage?.capture?.recordId) {
      const remapped = idMap.get(clone.damage.capture.recordId);
      if (remapped) {
        clone.damage.capture.recordId = remapped;
      } else if (!existingIds.has(clone.damage.capture.recordId)) {
        delete clone.damage.capture;
      }
    }

    clones.push(clone);
  }

  if (!clones.length) return [];
  const nextTimeline = [...project.timeline, ...clones];
  const parsed = projectSchema.parse({ ...project, timeline: nextTimeline });
  project.timeline = parsed.timeline;
  enforceDependentOrder(project);

  if (project.objective.damageIds) {
    for (const entry of clones) {
      if (entry.kind === 'damage' && !project.objective.damageIds.includes(entry.id)) {
        project.objective.damageIds.push(entry.id);
      }
    }
  }

  return clones.map(entry => entry.id);
}

export function cloneTimelineSelection(
  project: Project,
  recordIds: ReadonlySet<string>,
  customDurations?: Readonly<Record<string, number>>,
): string[] {
  const clipboard = copyTimelineRecords(project, recordIds);
  if (!clipboard) return [];
  let maxEndMs = clipboard.originMs;
  for (const entry of clipboard.records) {
    const duration = recordLayerOf(entry) === 'action'
      ? estimateActionTiming(project, entry, customDurations).windupMs
      : 100;
    maxEndMs = Math.max(maxEndMs, entry.timeMs + duration);
  }
  return pasteTimelineRecords(project, clipboard, maxEndMs);
}

export function selectIdsInBox(items: readonly SelectableItemBox[], box: BoxBounds): string[] {
  const left = Math.min(box.left, box.right);
  const right = Math.max(box.left, box.right);
  const top = Math.min(box.top, box.bottom);
  const bottom = Math.max(box.top, box.bottom);
  return items
    .filter(item => item.right >= left && item.left <= right && item.bottom >= top && item.top <= bottom)
    .map(item => item.id);
}
