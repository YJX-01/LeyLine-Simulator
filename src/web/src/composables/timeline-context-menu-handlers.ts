import {
  defaultOverrideValueForVariable,
  editProjectBuff,
  editTimelineRecord,
  formatTimelineTime,
  listActorStateVariables,
  resolveDamageRecordIdsInRange,
  resolveSelectedDamageRecordIds,
  TIMELINE_MAX_MS,
  type EditableLayerId,
  type ProjectedBuffBar,
  type ProjectedStateItem,
  type TimelineLayerId,
  type TimelineRecordEdit,
} from '../domain/timeline';
import {
  nextStateOverrideId,
  removeStateOverride,
  updateStateOverride,
  upsertStateOverrideInterval,
} from '../domain/workbench/state-override';
import {
  buildActorLaneContextMenu,
  buildBuffContextMenu,
  buildGlobalBuffLaneContextMenu,
  buildRecordContextMenu,
  buildRulerContextMenu,
  buildStateContextMenu,
  type ActiveContextMenu,
  type TimeRangeContextHandlers,
} from './timeline-context-menu-builders';
import type { TimelineContextMenuHandlersContext } from './timeline-editor-types';

export type { TimelineContextMenuHandlersContext } from './timeline-editor-types';

function splitBuffToActor(
  ctx: TimelineContextMenuHandlersContext,
  bar: ProjectedBuffBar,
  targetRecipientId: string,
): void {
  const { axis, editor, feedback } = ctx.session;
  const splitMs = editor.cursorMs > bar.startMs && editor.cursorMs < bar.endMs
    ? editor.cursorMs
    : Math.round((bar.startMs + bar.endMs) / 2);
  try {
    const beforeIds = new Set((axis.project.buffs ?? []).map(entry => entry.id));
    axis.command(draft => editProjectBuff(draft, { kind: 'split', id: bar.recordId!, splitMs, recipientId: targetRecipientId }));
    const created = (axis.project.buffs ?? []).find(entry => !beforeIds.has(entry.id));
    if (created) {
      axis.actorId = targetRecipientId;
      const createdBar = ctx.choices.projection.value.byActor.get(targetRecipientId)?.buffs.find(b => b.recordId === created.id);
      if (createdBar) editor.selectBuffBar(createdBar.id, [created.id]);
      else editor.setSelection([created.id]);
      axis.selectedId = created.id;
    }
    const targetActor = axis.project.candidate.actors.find(a => a.id === targetRecipientId);
    const targetName = targetActor?.name ?? targetActor?.build?.character.identity.name ?? targetRecipientId;
    feedback.statusHint.value = `已于 ${formatTimelineTime(splitMs, editor.timeUnit, editor.fps)} 拆出后半段至 ${targetName} 轨`;
    feedback.error.value = '';
  } catch (cause) {
    feedback.error.value = cause instanceof Error ? cause.message : '拆分增益失败。';
  }
}

function alignStateItemToCursor(ctx: TimelineContextMenuHandlersContext, item: ProjectedStateItem): void {
  const { axis, editor, feedback } = ctx.session;
  const nextStart = Math.max(0, Math.round(editor.cursorMs));
  const durationMs = Math.max(10, item.endMs - item.startMs);
  try {
    if (item.overrideId) {
      axis.command(draft => {
        updateStateOverride(draft, item.overrideId!, { startMs: nextStart, endMs: nextStart + durationMs });
      }, { skipSpawn: true, skipBuffSpawn: true });
    } else {
      const info = listActorStateVariables(axis.project, axis.projectionResult, item.actorId).find(v => v.key === item.stateKey);
      const val = item.value ?? (info ? defaultOverrideValueForVariable(info) : { kind: 'boolean' as const, value: true });
      let createdId = '';
      axis.command(draft => {
        createdId = nextStateOverrideId(draft);
        upsertStateOverrideInterval(draft, { id: createdId, actor: item.actorId, stateKey: item.stateKey, startMs: nextStart, endMs: nextStart + durationMs, value: val });
      }, { skipSpawn: true, skipBuffSpawn: true });
      if (createdId) editor.selectStateItem(`state-override:${createdId}`);
    }
    feedback.error.value = '';
  } catch (cause) {
    feedback.error.value = cause instanceof Error ? cause.message : '对齐状态失败。';
  }
}

function createLaneContextMenu(
  ctx: TimelineContextMenuHandlersContext,
  timeRangeHandlers: TimeRangeContextHandlers,
  target: { event: MouseEvent; actorId: string; layer: TimelineLayerId; timeMs: number },
): ActiveContextMenu {
  const { axis, editor } = ctx.session;
  const { event, actorId, layer, timeMs } = target;
  const editableLayer: EditableLayerId | null = layer === 'auras' || layer === 'monster' ? null : layer;
  const locked = editableLayer ? editor.lockedLayers[editableLayer] : false;
  const activeRange = editor.timeRange;
  const rangeDamageIds = resolveDamageRecordIdsInRange(axis.project, activeRange);
  const { pause } = ctx.transport;
  const { records, inserts, clipboard } = ctx.actions;

  if (actorId === '__global__' && layer === 'buffs') {
    const globalOptions = ctx.choices.buffChoices.value.all.filter(option => Boolean(option.globalKind));
    return buildGlobalBuffLaneContextMenu({
      x: event.clientX,
      y: event.clientY,
      locked,
      canPaste: Boolean(editor.clipboard),
      globalOptions,
      activeRange,
      rangeDamageIds,
      timeRangeHandlers,
      onSeek: () => { pause(); editor.setCursor(timeMs); },
      onAddGlobalOption: option => inserts.recordBuffChoice(option, { startMs: timeMs }),
      onOpenGlobalPicker: () => { pause(); editor.setCursor(timeMs); editor.setFocusLayer('buffs', { global: true }); editor.buffPickerOpen = true; },
      onPaste: () => clipboard.pasteClipboard(timeMs),
      onAddMarker: () => { editor.setCursor(timeMs); editor.addOrJumpMarker(); },
      onToggleLock: () => editor.toggleLayerLock('buffs'),
    });
  }
  return buildActorLaneContextMenu({
    x: event.clientX,
    y: event.clientY,
    actorId,
    layer,
    editableLayer,
    locked,
    canPaste: Boolean(editor.clipboard),
    activeRange,
    rangeDamageIds,
    timeRangeHandlers,
    onSeek: () => { pause(); editor.setCursor(timeMs); },
    onOpenBuffPicker: () => { pause(); editor.setCursor(timeMs); if (actorId) axis.actorId = actorId; editor.setFocusLayer('buffs'); editor.buffPickerOpen = true; },
    onOpenStatePicker: () => { pause(); editor.setCursor(timeMs); if (actorId) axis.actorId = actorId; editor.setFocusLayer('state'); editor.openStateOverrideDialog({ actorId, startMs: timeMs }); },
    onQuickAction: kind => records.handleQuickAction(kind, timeMs, actorId),
    onPaste: () => clipboard.pasteClipboard(timeMs),
    onAddMarker: () => { editor.setCursor(timeMs); editor.addOrJumpMarker(); },
    onToggleLock: layerId => editor.toggleLayerLock(layerId),
  });
}

export function createTimelineContextMenuHandlers(ctx: TimelineContextMenuHandlersContext) {
  const { axis, editor, feedback } = ctx.session;
  const { error, statusHint } = feedback;
  const { contextMenu, transport, actions, onOpenAnalysis } = ctx;
  const { fitScale, locateRecord } = transport;
  const { records, inserts, clipboard } = actions;

  const timeRangeHandlers: TimeRangeContextHandlers = {
    selectDamages: damageIds => {
      editor.setSelection(damageIds);
      axis.selectedId = damageIds[0];
      statusHint.value = `已选中区间内 ${damageIds.length} 条伤害`;
    },
    openAnalysis: onOpenAnalysis,
    clearTimeRange: () => editor.clearTimeRange(),
  };

  function openRecordContextMenu(event: MouseEvent, id: string) {
    const rec = axis.project.timeline.find(entry => entry.id === id);
    if (!rec) return;
    if (!editor.selectedIds.includes(id)) {
      editor.setSelection([id]);
      axis.selectedId = id;
      axis.actorId = rec.actor;
    }
    const parentId = rec.derivedFrom?.actionRecordId;
    const parentRecord = parentId ? axis.project.timeline.find(entry => entry.id === parentId) : undefined;
    const activeSelectionIds = editor.selectedIds.includes(id) ? editor.selectedIds : [id];
    const editDamage = (edit: TimelineRecordEdit) => {
      if (editor.lockedLayers.damage) { statusHint.value = '伤害层已锁定，解锁后再编辑'; return; }
      try { axis.command(draft => editTimelineRecord(draft, id, edit)); }
      catch (cause) { error.value = cause instanceof Error ? cause.message : '伤害记录修改失败。'; }
    };

    contextMenu.value = buildRecordContextMenu({
      x: event.clientX,
      y: event.clientY,
      locked: records.isRecordLocked(rec),
      hasDerivedFrom: Boolean(rec.derivedFrom),
      hasParentRecord: Boolean(parentRecord),
      hasDamage: Boolean(rec.damage),
      inObjective: !axis.project.objective.damageIds || axis.project.objective.damageIds.includes(id),
      selectedDamageIds: resolveSelectedDamageRecordIds(axis.project, activeSelectionIds),
      hasOpenAnalysis: Boolean(onOpenAnalysis),
      onCopy: clipboard.copySelection,
      onClone: clipboard.cloneSelection,
      onAlign: () => records.handleMoveRecord(id, editor.cursorMs),
      onJumpParent: () => { if (parentRecord) locateRecord(parentRecord.id, parentRecord.actor); },
      onUngroup: () => {
        try {
          axis.command(draft => editTimelineRecord(draft, id, { field: 'ungroup' }));
          statusHint.value = '已解除与父动作的组合联动';
          error.value = '';
        } catch (cause) { error.value = cause instanceof Error ? cause.message : '解组失败。'; }
      },
      onEditDamage: editDamage,
      onOpenAnalysis: (target, recordIds) => onOpenAnalysis?.(target, { scope: 'selection', recordIds }),
      onDelete: clipboard.deleteSelection,
    });
  }

  function openBuffContextMenu(event: MouseEvent, bar: ProjectedBuffBar) {
    inserts.selectBuffBar(bar, false, false);
    const canSplit = Boolean(bar.isConfirmedRecord && bar.recordId && bar.supportsRecipient && bar.endMs - bar.startMs >= 2);
    const splitTargets = canSplit
      ? axis.project.candidate.actors
        .filter(actor => actor.id !== bar.recipientId)
        .map(actor => ({ id: actor.id, name: actor.name ?? actor.build?.character.identity.name ?? actor.id }))
      : [];

    contextMenu.value = buildBuffContextMenu({
      x: event.clientX,
      y: event.clientY,
      bar,
      locked: editor.lockedLayers.buffs,
      splitTargets,
      onToggleDisable: () => {
        try {
          axis.command(draft => editProjectBuff(draft, {
            kind: 'toggle-revision',
            instanceIds: bar.instanceIds,
            disabled: !bar.disabled,
            recordId: bar.isConfirmedRecord ? bar.recordId : undefined,
          }));
          error.value = '';
        } catch (cause) { error.value = cause instanceof Error ? cause.message : '增益状态切换失败。'; }
      },
      onJumpTrigger: () => locateRecord(bar.parentId ?? bar.recordId!, bar.ownerId),
      onUngroup: () => {
        try {
          axis.command(draft => editProjectBuff(draft, { kind: 'ungroup', id: bar.recordId! }));
          statusHint.value = '已解除增益与父记录的联动';
          error.value = '';
        } catch (cause) { error.value = cause instanceof Error ? cause.message : '解组失败。'; }
      },
      onSplit: targetRecipientId => splitBuffToActor(ctx, bar, targetRecipientId),
      onAlign: () => records.handleMoveRecord(bar.recordId!, editor.cursorMs),
      onDelete: clipboard.deleteSelection,
    });
  }

  function openStateContextMenu(event: MouseEvent, item: ProjectedStateItem) {
    axis.actorId = item.actorId;
    axis.selectedId = '';
    editor.selectStateItem(item.id);
    contextMenu.value = buildStateContextMenu({
      x: event.clientX,
      y: event.clientY,
      item,
      locked: editor.lockedLayers.state,
      onAlign: () => alignStateItemToCursor(ctx, item),
      onDeleteOverride: () => {
        axis.command(draft => { removeStateOverride(draft, item.overrideId!); }, { skipSpawn: true, skipBuffSpawn: true });
        if (editor.selectedStateItemId === item.id) editor.clearStateItemSelection();
        statusHint.value = '已删除状态';
        error.value = '';
      },
    });
  }

  function openLaneContextMenu(event: MouseEvent, actorId: string, layer: TimelineLayerId, timeMs: number) {
    contextMenu.value = createLaneContextMenu(ctx, timeRangeHandlers, { event, actorId, layer, timeMs });
  }

  function openRulerContextMenu(event: MouseEvent, timeMs: number) {
    const clampedMs = Math.max(0, Math.min(TIMELINE_MAX_MS, Math.round(timeMs)));
    const activeRange = editor.timeRange;
    const focusTimeRange = (next: { startMs: number; endMs: number }) => {
      editor.setTimeRange(next);
      editor.setSelection([]);
      axis.selectedId = '';
      editor.inspectorOpen = true;
    };
    contextMenu.value = buildRulerContextMenu({
      x: event.clientX,
      y: event.clientY,
      clampedMs,
      activeRange,
      rangeDamageIds: resolveDamageRecordIdsInRange(axis.project, activeRange),
      timeRangeHandlers,
      onAddMarker: () => { editor.setCursor(clampedMs); editor.addOrJumpMarker(); },
      onSetRangeStart: () => {
        const fallbackEnd = Math.min(TIMELINE_MAX_MS, Math.max(clampedMs + 5000, ...axis.project.timeline.map(entry => entry.timeMs)));
        const nextEnd = activeRange && clampedMs < activeRange.endMs ? activeRange.endMs : fallbackEnd;
        if (nextEnd > clampedMs) focusTimeRange({ startMs: clampedMs, endMs: nextEnd });
      },
      onSetRangeEnd: () => {
        if (activeRange && clampedMs > activeRange.startMs) focusTimeRange({ startMs: activeRange.startMs, endMs: clampedMs });
        else focusTimeRange({ startMs: editor.cursorMs < clampedMs ? editor.cursorMs : 0, endMs: clampedMs });
      },
      onSetTimeUnit: unit => editor.setTimeUnit(unit),
      onFitScale: fitScale,
    });
  }

  function handleContextMenuSelect(actionId: string) {
    const active = contextMenu.value;
    contextMenu.value = null;
    active?.onSelect(actionId);
  }

  return {
    openRecordContextMenu,
    openBuffContextMenu,
    openStateContextMenu,
    openLaneContextMenu,
    openRulerContextMenu,
    handleContextMenuSelect,
  };
}
