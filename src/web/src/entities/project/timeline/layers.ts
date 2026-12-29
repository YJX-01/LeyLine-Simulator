import {
  canonicalJson,
  type Project,
  type ProjectTimingSettings,
  type TimelineExpansionConflict,
} from '@leyline/schema';

export type EditableLayerId = 'action' | 'damage' | 'buffs' | 'energy' | 'state';
export type FocusLayerId = EditableLayerId | 'monster';
export type TimelineLayerId = FocusLayerId | 'auras';

export type SelectableItemBox = { id: string; left: number; top: number; right: number; bottom: number };

export type TimelineEditImpact = {
  deletedIds: Set<string>;
  movedIds: Set<string>;
  rewrittenIds: Set<string>;
  blockedIds: Set<string>;
  blockedLayers: EditableLayerId[];
  conflicts?: TimelineExpansionConflict[];
};

export interface TimelineBatchContext {
  project: Project;
  selectedIds: readonly string[];
  lockedLayers: Readonly<Record<EditableLayerId, boolean>>;
  customDurations?: Readonly<Record<string, number>>;
  timing?: ProjectTimingSettings;
  command: (edit: (draft: Project) => void, options?: { skipSpawn?: boolean; skipBuffSpawn?: boolean; skipStateSpawn?: boolean }) => void;
  applySelection: (ids: string[], activeId?: string) => void;
}

export type BatchCommandStatus = 'empty' | 'noop' | 'locked' | 'conflict' | 'applied';

export const editableLayerOrder: readonly EditableLayerId[] = ['action', 'damage', 'buffs', 'energy', 'state'];

const editableLayerLabels: Record<EditableLayerId, string> = {
  action: '动作层',
  damage: '伤害层',
  buffs: '增益层',
  energy: '充能层',
  state: '状态层',
};

export function stripSeparatorDot(raw: string): string {
  return raw.replace(/\s+·\s+/g, ' ');
}

export function recordLayerOf(record: Project['timeline'][number]): EditableLayerId {
  if (record.kind === 'damage') return 'damage';
  if (record.particleSource || record.derivedParticle || (record.kind === 'state-change' && Boolean(record.facts?.currentEnergy) && !record.fieldSwitch)) {
    return 'energy';
  }
  if (record.kind === 'action' || Boolean(record.fieldSwitch)) return 'action';
  return 'state';
}

export function isEditableLayer(layer: TimelineLayerId): layer is EditableLayerId {
  return layer === 'action' || layer === 'damage' || layer === 'buffs' || layer === 'energy' || layer === 'state';
}

export function sortTimelineRecords(records: readonly Project['timeline'][number][]): Project['timeline'][number][] {
  return [...records].sort((a, b) => a.timeMs - b.timeMs || a.order - b.order || a.id.localeCompare(b.id));
}

export function isRecordOnLockedLayer(
  record: Project['timeline'][number],
  lockedLayers: Readonly<Record<EditableLayerId, boolean>>,
): boolean {
  const layer = recordLayerOf(record);
  return isEditableLayer(layer) && Boolean(lockedLayers[layer]);
}

export function collectBlockedLayers(
  records: readonly Project['timeline'][number][],
  ids: ReadonlySet<string>,
  lockedLayers: Readonly<Record<EditableLayerId, boolean>>,
  buffIds?: ReadonlySet<string>,
  stateIds?: ReadonlySet<string>,
): { blockedIds: Set<string>; blockedLayers: EditableLayerId[] } {
  const blockedIds = new Set<string>();
  const layerSet = new Set<EditableLayerId>();
  for (const record of records) {
    if (!ids.has(record.id)) continue;
    const layer = recordLayerOf(record);
    if (isEditableLayer(layer) && lockedLayers[layer]) {
      blockedIds.add(record.id);
      layerSet.add(layer);
    }
  }
  if (lockedLayers.buffs && buffIds?.size) {
    for (const id of ids) {
      if (buffIds.has(id)) {
        blockedIds.add(id);
        layerSet.add('buffs');
      }
    }
  }
  if (lockedLayers.state && stateIds?.size) {
    for (const id of ids) {
      if (stateIds.has(id)) {
        blockedIds.add(id);
        layerSet.add('state');
      }
    }
  }
  return {
    blockedIds,
    blockedLayers: editableLayerOrder.filter(layer => layerSet.has(layer)),
  };
}

export function formatLockedLayerMessage(blockedLayers: readonly EditableLayerId[], cascaded: boolean): string {
  const names = blockedLayers.map(layer => editableLayerLabels[layer]).join('、') || '目标图层';
  return cascaded
    ? `已取消操作：联动依赖会影响已锁定的${names}记录`
    : `已取消操作：所选记录所在的${names}已锁定`;
}

export function selectIdsInBox(
  items: readonly SelectableItemBox[],
  box: { left: number; top: number; right: number; bottom: number },
): string[] {
  const left = Math.min(box.left, box.right);
  const right = Math.max(box.left, box.right);
  const top = Math.min(box.top, box.bottom);
  const bottom = Math.max(box.top, box.bottom);
  return items
    .filter(item => item.right >= left && item.left <= right && item.bottom >= top && item.top <= bottom)
    .map(item => item.id);
}

export function resolveUnlockedSelectionIds(
  project: Project,
  selectedIds: readonly string[],
  lockedLayers: Readonly<Record<EditableLayerId, boolean>>,
  fallbackId?: string,
): { activeIds: Set<string>; activeCount: number; unlockedIds: Set<string>; lockedSelectionLayers: EditableLayerId[] } {
  const activeIds = new Set(selectedIds.length ? selectedIds : fallbackId ? [fallbackId] : []);
  const unlockedIds = new Set<string>();
  const lockedLayerSet = new Set<EditableLayerId>();
  if (!activeIds.size) return { activeIds, activeCount: 0, unlockedIds, lockedSelectionLayers: [] };
  for (const record of project.timeline) {
    if (!activeIds.has(record.id)) continue;
    const layer = recordLayerOf(record);
    if (isEditableLayer(layer) && lockedLayers[layer]) {
      lockedLayerSet.add(layer);
    } else {
      unlockedIds.add(record.id);
    }
  }
  for (const buff of project.buffs ?? []) {
    if (!activeIds.has(buff.id)) continue;
    if (lockedLayers.buffs) {
      lockedLayerSet.add('buffs');
    } else {
      unlockedIds.add(buff.id);
    }
  }
  for (const entry of project.stateOverrides ?? []) {
    if (!activeIds.has(entry.id)) continue;
    if (lockedLayers.state) {
      lockedLayerSet.add('state');
    } else {
      unlockedIds.add(entry.id);
    }
  }
  return {
    activeIds,
    activeCount: activeIds.size,
    unlockedIds,
    lockedSelectionLayers: editableLayerOrder.filter(layer => lockedLayerSet.has(layer)),
  };
}

export function emptyImpact(): TimelineEditImpact {
  return {
    deletedIds: new Set(),
    movedIds: new Set(),
    rewrittenIds: new Set(),
    blockedIds: new Set(),
    blockedLayers: [],
  };
}

export function collectTimelineDiffAgainstLocks(
  before: Project,
  after: Project,
  lockedLayers: Readonly<Record<EditableLayerId, boolean>>,
  impact: TimelineEditImpact,
  comparison: 'edit' | 'expanded' = 'edit',
): void {
  const nextById = new Map(after.timeline.map(record => [record.id, record]));
  for (const record of before.timeline) {
    const next = nextById.get(record.id);
    nextById.delete(record.id);
    if (!next) impact.deletedIds.add(record.id);
    else if (record.timeMs !== next.timeMs || record.order !== next.order) impact.movedIds.add(record.id);
    else {
      // Expansion can annotate an existing record without changing its timing or contents.
      const original = comparison === 'expanded' && record.timingSource === undefined && next.timingSource !== undefined
        ? { ...record, timingSource: next.timingSource }
        : record;
      if (canonicalJson(original) !== canonicalJson(next)) impact.rewrittenIds.add(record.id);
    }
  }

  const changedBuffIds = new Set<string>();
  const allBuffIds = new Set<string>();
  const nextBuffsById = new Map((after.buffs ?? []).map(buff => [buff.id, buff]));
  for (const buff of before.buffs ?? []) {
    allBuffIds.add(buff.id);
    const next = nextBuffsById.get(buff.id);
    nextBuffsById.delete(buff.id);
    if (!next) {
      impact.deletedIds.add(buff.id);
      changedBuffIds.add(buff.id);
    } else if (buff.startMs !== next.startMs || buff.endMs !== next.endMs) {
      impact.movedIds.add(buff.id);
      changedBuffIds.add(buff.id);
    } else if (canonicalJson(buff) !== canonicalJson(next)) {
      impact.rewrittenIds.add(buff.id);
      changedBuffIds.add(buff.id);
    }
  }
  for (const addedId of nextBuffsById.keys()) {
    allBuffIds.add(addedId);
    changedBuffIds.add(addedId);
  }

  const changedStateIds = new Set<string>();
  const allStateIds = new Set<string>();
  const nextStatesById = new Map((after.stateOverrides ?? []).map(entry => [entry.id, entry]));
  for (const entry of before.stateOverrides ?? []) {
    allStateIds.add(entry.id);
    const next = nextStatesById.get(entry.id);
    nextStatesById.delete(entry.id);
    if (!next) {
      impact.deletedIds.add(entry.id);
      changedStateIds.add(entry.id);
    } else if (entry.startMs !== next.startMs || entry.endMs !== next.endMs) {
      impact.movedIds.add(entry.id);
      changedStateIds.add(entry.id);
    } else if (canonicalJson(entry) !== canonicalJson(next)) {
      impact.rewrittenIds.add(entry.id);
      changedStateIds.add(entry.id);
    }
  }
  for (const addedId of nextStatesById.keys()) {
    allStateIds.add(addedId);
    changedStateIds.add(addedId);
  }

  const changed = new Set([
    ...impact.deletedIds,
    ...impact.movedIds,
    ...impact.rewrittenIds,
    ...nextById.keys(),
    ...changedBuffIds,
    ...changedStateIds,
  ]);
  Object.assign(impact, collectBlockedLayers([...before.timeline, ...nextById.values()], changed, lockedLayers, allBuffIds, allStateIds));
}

export function assertTimelineLayersUnlocked(
  before: Project,
  after: Project,
  locks: TimelineBatchContext['lockedLayers'],
  comparison: 'edit' | 'expanded' = 'edit',
) {
  if (!Object.values(locks).some(Boolean)) return;
  const impact = emptyImpact();
  collectTimelineDiffAgainstLocks(before, after, locks, impact, comparison);
  if (impact.blockedLayers.length) throw new Error(formatLockedLayerMessage(impact.blockedLayers, true));
  if (locks.buffs && canonicalJson(before.effectRevisions ?? []) !== canonicalJson(after.effectRevisions ?? [])) {
    throw new Error(formatLockedLayerMessage(['buffs'], false));
  }
  if (locks.damage) {
    const wasSelected = new Set(before.objective.damageIds ?? before.timeline.filter(row => row.kind === 'damage').map(row => row.id));
    const isSelected = new Set(after.objective.damageIds ?? after.timeline.filter(row => row.kind === 'damage').map(row => row.id));
    if (wasSelected.size !== isSelected.size || [...wasSelected].some(id => !isSelected.has(id))) {
      throw new Error(formatLockedLayerMessage(['damage'], false));
    }
  }
}
