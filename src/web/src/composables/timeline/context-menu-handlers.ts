import { resolveDamageRecordIdsInRange, resolveSelectedDamageRecordIds } from '@leyline/engine';
import type { Ref } from 'vue';
import {
  defaultOverrideValueForVariable,
  editProjectBuff,
  editTimelineRecord,
  formatTimelineTime,
  listActorStateVariables,
  TIMELINE_MAX_MS,
  type EditableLayerId,
  type ProjectedBuffBar,
  type ProjectedStateItem,
  type TimelineLayerId,
  type TimelineRecordEdit,
  type TimelineTimeRange,
} from '../../domain/timeline';
import {
  nextStateOverrideId,
  removeStateOverride,
  updateStateOverride,
  upsertStateOverrideInterval,
} from '../../domain/workbench/state-override';
import {
  buildActorLaneContextMenu,
  buildBuffContextMenu,
  buildGlobalBuffLaneContextMenu,
  buildRecordContextMenu,
  buildRulerContextMenu,
  buildStateContextMenu,
  type ActiveContextMenu,
  type TimeRangeContextHandlers,
} from './context-menu-builders';
import type { TimelineEditorCommandActions, TimelineEditorSession, TimelineKeyboardShortcutsContext } from './keyboard-shortcuts';

function splitBuffToActor(ctx: Parameters<typeof createTimelineContextMenuHandlers>[0], bar: ProjectedBuffBar, targetRecipientId: string): void {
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

function alignStateItemToCursor(ctx: Parameters<typeof createTimelineContextMenuHandlers>[0], item: ProjectedStateItem): void {
  const { axis, editor, feedback } = ctx.session;
  const nextStart = Math.max(0, Math.round(editor.cursorMs));
  const durationMs = Math.max(10, item.endMs - item.startMs);
  try {
    if (item.overrideId) {
      axis.command(draft => {
        updateStateOverride(draft, item.overrideId!, { startMs: nextStart, endMs: nextStart + durationMs });
      }, { skipSpawn: true, skipBuffSpawn: true });
    } else {
      const info = listActorStateVariables(axis.project, axis.projectionResult, item.actorId).find(v => v.key === item.variable.key);
      const val = item.value ?? (info ? defaultOverrideValueForVariable(info) : { kind: 'boolean' as const, value: true });
      let createdId = '';
      axis.command(draft => {
        createdId = nextStateOverrideId(draft);
        upsertStateOverrideInterval(draft, {
          id: createdId,
          actor: item.actorId,
          stateKey: item.variable.key,
          startMs: nextStart,
          endMs: nextStart + durationMs,
          value: val,
        });
      }, { skipSpawn: true, skipBuffSpawn: true });
      if (createdId) editor.selectStateItem(`state-override:${createdId}`);
    }
    feedback.error.value = '';
  } catch (cause) {
    feedback.error.value = cause instanceof Error ? cause.message : '对齐状态失败。';
  }
}

function createLaneContextMenu(
  ctx: Parameters<typeof createTimelineContextMenuHandlers>[0],
  timeRangeHandlers: TimeRangeContextHandlers,
  target: { event: MouseEvent; actorId: string; layer: TimelineLayerId; timeMs: number },
): ActiveContextMenu {
  const { axis, editor } = ctx.session;
  const { event, actorId, layer, timeMs } = target;
  const editableLayer: EditableLayerId | null = layer === 'auras' || layer === 'monster' ? null : layer;
  const locked = editableLayer ? editor.lockedLayers[editableLayer] : false;
  const range = {
    activeRange: editor.timeRange,
    rangeDamageIds: resolveDamageRecordIdsInRange(axis.project, editor.timeRange),
    handlers: timeRangeHandlers,
  };
  const pos = { x: event.clientX, y: event.clientY };
  const { pause } = ctx.transport;
  const { records, inserts, clipboard } = ctx.actions;

  if (actorId === '__global__' && layer === 'buffs') {
    const globalOptions = ctx.choices.buffChoices.value.all.filter(option => Boolean(option.globalKind));
    return buildGlobalBuffLaneContextMenu(pos, { locked, canPaste: Boolean(editor.clipboard), globalOptions, range }, actionId => {
      if (actionId === 'seek') {
        pause();
        editor.setCursor(timeMs);
      } else if (actionId.startsWith('add-global:')) {
        const option = globalOptions[Number(actionId.slice('add-global:'.length))];
        if (option) inserts.recordBuffChoice(option, { startMs: timeMs });
      } else if (actionId === 'open-global-picker') {
        pause();
        editor.setCursor(timeMs);
        editor.setFocusLayer('buffs', { global: true });
        editor.buffPickerOpen = true;
      } else if (actionId === 'paste') {
        clipboard.pasteClipboard(timeMs);
      } else if (actionId === 'marker') {
        editor.setCursor(timeMs);
        editor.addOrJumpMarker();
      } else if (actionId === 'lock') {
        editor.toggleLayerLock('buffs');
      }
    });
  }
  return buildActorLaneContextMenu(pos, { actorId, layer, editableLayer, locked, canPaste: Boolean(editor.clipboard), range }, actionId => {
    if (actionId === 'seek') {
      pause();
      editor.setCursor(timeMs);
    } else if (actionId === 'open-buff-picker') {
      pause();
      editor.setCursor(timeMs);
      if (actorId) axis.actorId = actorId;
      editor.setFocusLayer('buffs');
      editor.buffPickerOpen = true;
    } else if (actionId === 'open-state-picker') {
      pause();
      editor.setCursor(timeMs);
      if (actorId) axis.actorId = actorId;
      editor.setFocusLayer('state');
      editor.openStateOverrideDialog({ actorId, startMs: timeMs });
    } else if (actionId === 'add-skill') {
      records.handleQuickAction('skill', timeMs, actorId);
    } else if (actionId === 'add-burst') {
      records.handleQuickAction('burst', timeMs, actorId);
    } else if (actionId === 'add-normal') {
      records.handleQuickAction('normal', timeMs, actorId);
    } else if (actionId === 'add-swap') {
      records.handleQuickAction('switch', timeMs, actorId);
    } else if (actionId === 'paste') {
      clipboard.pasteClipboard(timeMs);
    } else if (actionId === 'marker') {
      editor.setCursor(timeMs);
      editor.addOrJumpMarker();
    } else if (actionId === 'lock' && editableLayer) {
      editor.toggleLayerLock(editableLayer);
    }
  });
}

export function createTimelineContextMenuHandlers(ctx: {
  session: TimelineEditorSession;
  choices: Pick<TimelineKeyboardShortcutsContext['choices'], 'projection' | 'buffChoices'>;
  contextMenu: Ref<ActiveContextMenu | null>;
  transport: { pause: () => void; fitScale: () => void; locateRecord: (targetId: string, fallbackActorId: string) => void };
  actions: TimelineEditorCommandActions;
  onOpenAnalysis?: (
    target: 'analysis' | 'optimizer',
    payload: { scope: 'selection' | 'time-range'; recordIds: string[]; timeRange?: TimelineTimeRange },
  ) => void;
}) {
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
    const selectedDamageIds = resolveSelectedDamageRecordIds(axis.project, activeSelectionIds);
    const inObjective = !axis.project.objective.damageIds || axis.project.objective.damageIds.includes(id);
    const editDamage = (edit: TimelineRecordEdit) => {
      if (editor.lockedLayers.damage) {
        statusHint.value = '伤害层已锁定，解锁后再编辑';
        return;
      }
      try {
        axis.command(draft => editTimelineRecord(draft, id, edit));
      } catch (cause) {
        error.value = cause instanceof Error ? cause.message : '伤害记录修改失败。';
      }
    };

    contextMenu.value = buildRecordContextMenu(
      { x: event.clientX, y: event.clientY },
      {
        locked: records.isRecordLocked(rec),
        hasDerivedFrom: Boolean(rec.derivedFrom),
        hasParentRecord: Boolean(parentRecord),
        hasDamage: Boolean(rec.damage),
        inObjective,
        selectedDamageIds,
        hasOpenAnalysis: Boolean(onOpenAnalysis),
      },
      actionId => {
        if (actionId === 'copy') {
          clipboard.copySelection();
        } else if (actionId === 'clone') {
          clipboard.cloneSelection();
        } else if (actionId === 'align') {
          records.handleMoveRecord(id, editor.cursorMs);
        } else if (actionId === 'jump-parent' && parentRecord) {
          locateRecord(parentRecord.id, parentRecord.actor);
        } else if (actionId === 'ungroup') {
          try {
            axis.command(draft => editTimelineRecord(draft, id, { field: 'ungroup' }));
            statusHint.value = '已解除与父动作的组合联动';
            error.value = '';
          } catch (cause) {
            error.value = cause instanceof Error ? cause.message : '解组失败。';
          }
        } else if (actionId === 'crit-expected') {
          editDamage({ field: 'crit', value: 'expected' });
        } else if (actionId === 'crit-critical') {
          editDamage({ field: 'crit', value: 'critical' });
        } else if (actionId === 'toggle-target') {
          editDamage({ field: 'target', value: !inObjective });
        } else if (actionId === 'open-analysis' && onOpenAnalysis) {
          onOpenAnalysis('analysis', { scope: 'selection', recordIds: selectedDamageIds });
        } else if (actionId === 'open-optimizer' && onOpenAnalysis) {
          onOpenAnalysis('optimizer', { scope: 'selection', recordIds: selectedDamageIds });
        } else if (actionId === 'delete') {
          clipboard.deleteSelection();
        }
      },
    );
  }

  function openBuffContextMenu(event: MouseEvent, bar: ProjectedBuffBar) {
    inserts.selectBuffBar(bar, false, false);
    const canSplit = Boolean(bar.meta.isConfirmedRecord && bar.recordId && bar.meta.supportsRecipient && bar.endMs - bar.startMs >= 2);
    const splitTargets = canSplit
      ? axis.project.candidate.actors
        .filter(actor => actor.id !== bar.recipientId)
        .map(actor => ({ id: actor.id, name: actor.name ?? actor.build?.character.identity.name ?? actor.id }))
      : [];

    contextMenu.value = buildBuffContextMenu(
      { x: event.clientX, y: event.clientY },
      { bar, locked: editor.lockedLayers.buffs, splitTargets },
      actionId => {
        if (actionId === 'toggle-disable') {
          try {
            axis.command(draft => editProjectBuff(draft, {
              kind: 'toggle-revision',
              instanceIds: bar.instanceIds,
              disabled: !bar.disabled,
              recordId: bar.meta.isConfirmedRecord ? bar.recordId : undefined,
            }));
            error.value = '';
          } catch (cause) { error.value = cause instanceof Error ? cause.message : '增益状态切换失败。'; }
        } else if (actionId === 'jump-trigger' && (bar.meta.parentId || bar.recordId)) {
          locateRecord(bar.meta.parentId ?? bar.recordId!, bar.ownerId);
        } else if (actionId === 'ungroup' && bar.recordId) {
          try {
            axis.command(draft => editProjectBuff(draft, { kind: 'ungroup', id: bar.recordId! }));
            statusHint.value = '已解除增益与父记录的联动';
            error.value = '';
          } catch (cause) {
            error.value = cause instanceof Error ? cause.message : '解组失败。';
          }
        } else if (actionId.startsWith('split:') && bar.recordId) {
          splitBuffToActor(ctx, bar, actionId.slice('split:'.length));
        } else if (actionId === 'align' && bar.recordId) {
          records.handleMoveRecord(bar.recordId, editor.cursorMs);
        } else if (actionId === 'delete' && bar.recordId) {
          clipboard.deleteSelection();
        }
      },
    );
  }

  function openStateContextMenu(event: MouseEvent, item: ProjectedStateItem) {
    axis.actorId = item.actorId;
    axis.selectedId = '';
    editor.selectStateItem(item.id);
    contextMenu.value = buildStateContextMenu(
      { x: event.clientX, y: event.clientY },
      { item, locked: editor.lockedLayers.state },
      actionId => {
        if (actionId === 'align') {
          alignStateItemToCursor(ctx, item);
        } else if (actionId === 'delete-override' && item.overrideId) {
          axis.command(draft => {
            removeStateOverride(draft, item.overrideId!);
          }, { skipSpawn: true, skipBuffSpawn: true });
          if (editor.selectedStateItemId === item.id) editor.clearStateItemSelection();
          statusHint.value = '已删除状态';
          error.value = '';
        }
      },
    );
  }

  function openLaneContextMenu(event: MouseEvent, actorId: string, layer: TimelineLayerId, timeMs: number) {
    contextMenu.value = createLaneContextMenu(ctx, timeRangeHandlers, { event, actorId, layer, timeMs });
  }

  function openRulerContextMenu(event: MouseEvent, timeMs: number) {
    const clampedMs = Math.max(0, Math.min(TIMELINE_MAX_MS, Math.round(timeMs)));
    const activeRange = editor.timeRange;
    const range = {
      activeRange,
      rangeDamageIds: resolveDamageRecordIdsInRange(axis.project, activeRange),
      handlers: timeRangeHandlers,
    };
    const focusTimeRange = (next: TimelineTimeRange) => {
      editor.setTimeRange(next);
      editor.setSelection([]);
      axis.selectedId = '';
      editor.inspectorOpen = true;
    };
    contextMenu.value = buildRulerContextMenu({ x: event.clientX, y: event.clientY }, { clampedMs, range }, actionId => {
      if (actionId === 'marker') {
        editor.setCursor(clampedMs);
        editor.addOrJumpMarker();
      } else if (actionId === 'range-start' && clampedMs < TIMELINE_MAX_MS) {
        const fallbackEnd = Math.min(TIMELINE_MAX_MS, Math.max(clampedMs + 5000, ...axis.project.timeline.map(entry => entry.timeMs)));
        const nextEnd = activeRange && clampedMs < activeRange.endMs ? activeRange.endMs : fallbackEnd;
        if (nextEnd > clampedMs) focusTimeRange({ startMs: clampedMs, endMs: nextEnd });
      } else if (actionId === 'range-end' && clampedMs > 0) {
        if (activeRange && clampedMs > activeRange.startMs) focusTimeRange({ startMs: activeRange.startMs, endMs: clampedMs });
        else focusTimeRange({ startMs: editor.cursorMs < clampedMs ? editor.cursorMs : 0, endMs: clampedMs });
      } else if (actionId === 'unit-s') editor.setTimeUnit('s');
      else if (actionId === 'unit-ms') editor.setTimeUnit('ms');
      else if (actionId === 'unit-frame') editor.setTimeUnit('frame');
      else if (actionId === 'fit') fitScale();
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
