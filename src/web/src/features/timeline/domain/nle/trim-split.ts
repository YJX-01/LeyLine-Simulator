import { splitTimelineBuffInterval } from '@leyline/engine';
import type { Project, StateOverride, TimelineBuff } from '@leyline/schema';
import {
  editProjectBuff,
  type EditableLayerId,
} from '../../../../entities/project/timeline';
import {
  applyStateOverrideEdit,
  effectiveStateOverrideEndMs,
} from '../editing/state-override';
import type { ProjectedBuffBar } from '../projection/buff-bars';
import type { TimelineProjection } from '../projection/tracks';

export type TimelineCutMode = 'trim-left' | 'split' | 'trim-right';

type TimelineCutTarget =
  | { kind: 'buff'; id: string; barId?: string; laneId: string; globalKind?: ProjectedBuffBar['globalKind'] }
  | { kind: 'state'; id: string; actorId: string };

interface TimelineCutResolution {
  hasSelection: boolean;
  targets: TimelineCutTarget[];
  lockedLayers: EditableLayerId[];
}

export interface TimelineCutResult {
  affectedCount: number;
  createdIds: string[];
  createdBuffs: { id: string; laneId: string; globalKind?: ProjectedBuffBar['globalKind'] }[];
  createdStateIds: string[];
}

function isEditableBuffBar(bar: ProjectedBuffBar): bar is ProjectedBuffBar & { recordId: string } {
  return Boolean(bar.meta.isConfirmedRecord && !bar.meta.permanent && bar.recordId);
}

function toBuffCutTarget(
  entry: TimelineBuff,
  bar: ProjectedBuffBar | undefined,
): TimelineCutTarget {
  return {
    kind: 'buff',
    id: entry.id,
    ...(bar ? { barId: bar.id } : {}),
    laneId: bar?.laneId ?? entry.recipientId ?? entry.actorId,
    ...(bar?.globalKind ? { globalKind: bar.globalKind } : {}),
  };
}

function buildBlockedLayers(hasLockedBuffs: boolean, hasLockedState: boolean): EditableLayerId[] {
  const result: EditableLayerId[] = [];
  if (hasLockedBuffs) result.push('buffs');
  if (hasLockedState) result.push('state');
  return result;
}

export function resolveTimelineCutTargets(params: {
  project: Project;
  projection: TimelineProjection;
  cursorMs: number;
  selectedIds: readonly string[];
  selectedBuffBarId?: string;
  selectedStateItemId?: string;
  lockedLayers: Readonly<Record<EditableLayerId, boolean>>;
}): TimelineCutResolution {
  const {
    project,
    projection,
    cursorMs,
    selectedIds,
    selectedBuffBarId,
    selectedStateItemId,
    lockedLayers,
  } = params;
  const cutMs = Math.round(cursorMs);
  const buffsById = new Map<string, TimelineBuff>((project.buffs ?? []).map(entry => [entry.id, entry]));
  const statesById = new Map<string, StateOverride>((project.stateOverrides ?? []).map(entry => [entry.id, entry]));

  let selectedBuffBar: ProjectedBuffBar | undefined;
  const barByRecordId = new Map<string, ProjectedBuffBar>();
  const visitBar = (bar: ProjectedBuffBar) => {
    if (selectedBuffBarId && bar.id === selectedBuffBarId) {
      selectedBuffBar = bar;
    }
    if (isEditableBuffBar(bar) && !barByRecordId.has(bar.recordId)) {
      barByRecordId.set(bar.recordId, bar);
    }
  };
  for (const bar of projection.globalBuffs) visitBar(bar);
  for (const lane of projection.byActor.values()) {
    for (const bar of lane.buffs) visitBar(bar);
  }

  const selectedEditable: Array<{ kind: 'buff' | 'state'; id: string }> = [];
  const seenSelected = new Set<string>();
  const pushSelected = (kind: 'buff' | 'state', id: string) => {
    const key = `${kind}:${id}`;
    if (seenSelected.has(key)) return;
    seenSelected.add(key);
    selectedEditable.push({ kind, id });
  };

  for (const id of selectedIds) {
    if (buffsById.has(id)) pushSelected('buff', id);
    else if (statesById.has(id)) pushSelected('state', id);
  }
  if (selectedBuffBar && isEditableBuffBar(selectedBuffBar) && buffsById.has(selectedBuffBar.recordId)) {
    pushSelected('buff', selectedBuffBar.recordId);
  }
  if (selectedStateItemId && statesById.has(selectedStateItemId)) {
    pushSelected('state', selectedStateItemId);
  }

  if (selectedEditable.length === 0) {
    return {
      hasSelection: false,
      targets: [],
      lockedLayers: [],
    };
  }

  const targets: TimelineCutTarget[] = [];
  let hasLockedBuffs = false;
  let hasLockedState = false;

  for (const ref of selectedEditable) {
    if (ref.kind === 'buff') {
      const entry = buffsById.get(ref.id);
      if (!entry || !(cutMs > entry.startMs && cutMs < entry.endMs)) continue;
      if (lockedLayers.buffs) {
        hasLockedBuffs = true;
        continue;
      }
      const bar = selectedBuffBar?.recordId === ref.id ? selectedBuffBar : barByRecordId.get(ref.id);
      targets.push(toBuffCutTarget(entry, bar));
    } else {
      const entry = statesById.get(ref.id);
      if (!entry || !(cutMs > entry.startMs && cutMs < effectiveStateOverrideEndMs(project.stateOverrides, entry))) {
        continue;
      }
      if (lockedLayers.state) {
        hasLockedState = true;
        continue;
      }
      targets.push({ kind: 'state', id: entry.id, actorId: entry.actor });
    }
  }

  return {
    hasSelection: true,
    targets,
    lockedLayers: buildBlockedLayers(hasLockedBuffs, hasLockedState),
  };
}

export function applyTimelineCutAtCursor(
  draft: Project,
  targets: readonly TimelineCutTarget[],
  mode: TimelineCutMode,
  cursorMs: number,
): TimelineCutResult {
  const cutMs = Math.round(cursorMs);
  let affectedCount = 0;
  const createdIds: string[] = [];
  const createdBuffs: TimelineCutResult['createdBuffs'] = [];
  const createdStateIds: string[] = [];

  if (!Number.isFinite(cutMs)) {
    return { affectedCount, createdIds, createdBuffs, createdStateIds };
  }

  for (const target of targets) {
    if (target.kind === 'buff') {
      if (mode === 'trim-left') {
        const entry = draft.buffs?.find(item => item.id === target.id);
        if (entry && cutMs > entry.startMs && cutMs < entry.endMs) {
          editProjectBuff(draft, { kind: 'set-range', id: entry.id, startMs: cutMs, endMs: entry.endMs });
          affectedCount++;
        }
      } else if (mode === 'trim-right') {
        const entry = draft.buffs?.find(item => item.id === target.id);
        if (entry && cutMs > entry.startMs && cutMs < entry.endMs) {
          editProjectBuff(draft, { kind: 'set-range', id: entry.id, startMs: entry.startMs, endMs: cutMs });
          affectedCount++;
        }
      } else {
        const created = splitTimelineBuffInterval(draft, target.id, cutMs);
        if (created) {
          affectedCount++;
          createdIds.push(created.id);
          createdBuffs.push({
            id: created.id,
            laneId: target.laneId,
            ...(target.globalKind ? { globalKind: target.globalKind } : {}),
          });
        }
      }
    } else if (mode === 'trim-left') {
      const { changed } = applyStateOverrideEdit(draft, { kind: 'trim-start', id: target.id, startMs: cutMs });
      if (changed) affectedCount++;
    } else if (mode === 'trim-right') {
      const { changed } = applyStateOverrideEdit(draft, { kind: 'trim-end', id: target.id, endMs: cutMs });
      if (changed) affectedCount++;
    } else {
      const { createdId } = applyStateOverrideEdit(draft, { kind: 'split', id: target.id, splitMs: cutMs });
      if (createdId) {
        affectedCount++;
        createdIds.push(createdId);
        createdStateIds.push(createdId);
      }
    }
  }

  return { affectedCount, createdIds, createdBuffs, createdStateIds };
}
