import type { ComputedRef, Ref, WritableComputedRef } from 'vue';
import type { Enemy, ProjectTimingSettings, Value } from '@leyline/schema';
import {
  addTimelineBuff,
  defaultOverrideValueForVariable,
  editProjectBuff,
  prepareProjectFromTeam,
  runUpdateProjectTiming,
  sortTimelineRecords,
  type ActorStateVariableOption,
  type ProjectedBuffBar,
  type ProjectedStateItem,
  type TimelineProjection,
  type TimelineQuickBuffOption,
} from '../domain/timeline';
import {
  nextStateOverrideId,
  removeStateOverride,
  updateStateOverride,
  upsertStateOverrideInterval,
} from '../domain/workbench/state-override';
import { addFieldChange, addParticlePickup } from '../domain/workbench/real-project';
import type { useAxisEditorStore } from '../stores/axis-editor';
import type { useAxisWorkspaceStore } from '../stores/axis-workspace';
import type { useLibraryPreferencesStore } from '../stores/library-preferences';
import type { SavedTeam } from '../stores/saved-teams';
import type { TimelineEditorBatchContext } from './timeline-editor-record-actions';

export interface TimelineBuffInsertOptions {
  startMs?: number;
  durationMs?: number;
}

export interface TimelineEditorStateBuffActionsContext {
  axis: ReturnType<typeof useAxisWorkspaceStore>;
  editor: ReturnType<typeof useAxisEditorStore>;
  preferences: ReturnType<typeof useLibraryPreferencesStore>;
  projection: ComputedRef<TimelineProjection>;
  error: Ref<string>;
  statusHint: WritableComputedRef<string>;
  batchContext: () => TimelineEditorBatchContext;
}

function fallbackStateOverrideValue(item: ProjectedStateItem): Value {
  return item.value ?? (item.valueType.kind === 'boolean'
    ? { kind: 'boolean', value: true }
    : item.valueType.kind === 'quantity'
      ? { kind: 'quantity', unit: item.valueType.unit, value: item.capacity ?? 1 }
      : { kind: 'enum', value: item.valueType.values[0] ?? 'default' });
}

export function createTimelineEditorStateBuffActions(ctx: TimelineEditorStateBuffActionsContext) {
  const { axis, editor, preferences, projection, error, statusHint, batchContext } = ctx;

  function handleRecordBuffChoice(option: TimelineQuickBuffOption, insertOptions?: TimelineBuffInsertOptions) {
    if (editor.lockedLayers.buffs) {
      statusHint.value = '增益层已锁定，解锁后再编辑';
      return;
    }
    try {
      let id = '';
      const atMs = Math.round(insertOptions?.startMs ?? editor.cursorMs);
      const isRecipientScoped = !option.globalKind && (option.recipientScope === 'on-field' || option.recipientScope === 'specific');
      let recipientId: string | undefined;
      if (isRecipientScoped) {
        if (option.isHandoff && axis.actorId === option.actorId) {
          recipientId = axis.project.candidate.actors.find(member => member.id !== option.actorId)?.id ?? axis.actorId;
        } else {
          recipientId = axis.actorId || option.actorId;
        }
      }
      axis.command(draft => {
        id = addTimelineBuff(draft, {
          actorId: option.actorId,
          ref: option.ref,
          startMs: atMs,
          durationMs: insertOptions?.durationMs,
          ...(recipientId ? { recipientId } : {}),
        });
      });
      editor.setFocusLayer('buffs', { global: Boolean(option.globalKind) });
      const preferredLaneId = recipientId ?? option.actorId;
      const createdBar = (option.globalKind
        ? projection.value.globalBuffs.find(bar => bar.recordId === id)
        : undefined)
        ?? projection.value.byActor.get(preferredLaneId)?.buffs.find(bar => bar.recordId === id)
        ?? [...projection.value.byActor.values()].flatMap(lane => lane.buffs).find(bar => bar.recordId === id)
        ?? projection.value.globalBuffs.find(bar => bar.recordId === id);
      if (createdBar) editor.selectBuffBar(createdBar.id, [id]);
      else editor.setSelection([id]);
      axis.selectedId = id;
      editor.buffPickerOpen = false;
      statusHint.value = `已添加增益：${option.label}`;
      error.value = '';
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : '无法记录增益触发。';
    }
  }

  function handleSelectBuffBar(bar: ProjectedBuffBar, additive: boolean, range: boolean) {
    if (bar.laneId === 'global') {
      if (editor.focusLayer === 'buffs') editor.focusGlobalBuffs = true;
    } else if (axis.project.candidate.actors.some(actor => actor.id === bar.laneId)) {
      editor.focusGlobalBuffs = false;
      axis.actorId = bar.laneId;
    } else {
      editor.focusGlobalBuffs = false;
      axis.actorId = bar.ownerId;
    }
    if (bar.isConfirmedRecord && bar.recordId) {
      if (additive) {
        editor.toggleSelection(bar.recordId);
        axis.selectedId = bar.recordId;
      } else if (range && axis.selectedId) {
        const sorted = sortTimelineRecords(axis.project.timeline);
        const startIdx = sorted.findIndex(item => item.id === axis.selectedId);
        const endIdx = sorted.findIndex(item => item.id === bar.recordId);
        if (startIdx >= 0 && endIdx >= 0) {
          const [lo, hi] = startIdx <= endIdx ? [startIdx, endIdx] : [endIdx, startIdx];
          editor.setSelection(sorted.slice(lo, hi + 1).map(item => item.id));
          axis.selectedId = bar.recordId;
          return;
        }
        editor.selectBuffBar(bar.id, [bar.recordId]);
        axis.selectedId = bar.recordId;
      } else {
        editor.selectBuffBar(bar.id, [bar.recordId]);
        axis.selectedId = bar.recordId;
      }
    } else {
      editor.selectBuffBar(bar.id, []);
      axis.selectedId = '';
    }
  }

  function handleMoveBuffToActor(buffId: string, nextStartMs: number, recipientId: string) {
    if (editor.lockedLayers.buffs) {
      statusHint.value = '增益层已锁定，解锁后再编辑';
      return;
    }
    try {
      axis.command(draft => {
        editProjectBuff(draft, { kind: 'move-recipient', id: buffId, startMs: nextStartMs, recipientId });
      });
      axis.actorId = recipientId;
      const movedBar = projection.value.byActor.get(recipientId)?.buffs.find(bar => bar.recordId === buffId);
      if (movedBar) editor.selectBuffBar(movedBar.id, [buffId]);
      else editor.setSelection([buffId]);
      axis.selectedId = buffId;
      const targetActor = axis.project.candidate.actors.find(actor => actor.id === recipientId);
      const targetName = targetActor?.name ?? targetActor?.build?.character.identity.name ?? recipientId;
      statusHint.value = `已将增益移至 ${targetName} 轨`;
      error.value = '';
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : '移动增益失败。';
    }
  }

  function handleResizeBuff(buffId: string, edge: 'start' | 'end', nextMs: number) {
    if (editor.lockedLayers.buffs) {
      statusHint.value = '已取消操作：增益层已锁定';
      return;
    }
    const existing = axis.project.buffs?.find(item => item.id === buffId);
    if (!existing) return;
    const startMs = edge === 'start' ? Math.min(nextMs, existing.endMs - 10) : existing.startMs;
    const endMs = edge === 'end' ? Math.max(nextMs, existing.startMs + 10) : existing.endMs;
    if (startMs === existing.startMs && endMs === existing.endMs) return;
    try {
      axis.command(draft => {
        editProjectBuff(draft, { kind: 'set-range', id: buffId, startMs, endMs });
      }, { skipSpawn: true, skipBuffSpawn: true });
      error.value = '';
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : '增益区间调整失败。';
    }
  }

  function handleSelectStateItem(item: ProjectedStateItem) {
    editor.focusGlobalBuffs = false;
    axis.actorId = item.actorId;
    axis.selectedId = '';
    editor.selectStateItem(item.id);
  }

  function handleCreateStateOverride(payload: {
    actor: string;
    stateKey: string;
    startMs: number;
    endMs: number;
    value: Value;
  }) {
    if (editor.lockedLayers.state) {
      statusHint.value = '已取消操作：状态层已锁定';
      return;
    }
    try {
      let createdId = '';
      const startMs = Math.max(0, Math.round(payload.startMs));
      const endMs = Math.max(startMs + 1, Math.round(payload.endMs));
      axis.command(draft => {
        const id = nextStateOverrideId(draft);
        createdId = id;
        upsertStateOverrideInterval(draft, {
          id,
          actor: payload.actor,
          stateKey: payload.stateKey,
          startMs,
          endMs,
          value: payload.value,
        });
      }, { skipSpawn: true, skipBuffSpawn: true });
      editor.setLayerVisible('state', true);
      editor.setFocusLayer('state');
      if (createdId) {
        axis.actorId = payload.actor;
        axis.selectedId = '';
        editor.selectStateItem(`state-override:${createdId}`);
      }
      statusHint.value = '已添加状态';
      error.value = '';
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : '无法添加状态。';
    }
  }

  function handleQuickStateChoice(
    option: ActorStateVariableOption,
    insertOptions?: { actorId?: string; startMs?: number; durationMs?: number; value?: Value },
  ) {
    const actorId = insertOptions?.actorId || axis.actorId || axis.project.candidate.actors[0]?.id;
    if (!actorId) return;
    const startMs = Math.max(0, Math.round(insertOptions?.startMs ?? editor.cursorMs));
    const durationMs = Math.max(10, Math.round(insertOptions?.durationMs ?? option.defaultDurationMs ?? 10000));
    handleCreateStateOverride({
      actor: actorId,
      stateKey: option.key,
      startMs,
      endMs: startMs + durationMs,
      value: insertOptions?.value ?? defaultOverrideValueForVariable(option),
    });
    editor.stateOverrideDialogOpen = false;
    statusHint.value = `已添加状态：${option.label}`;
  }

  function handleMoveStateOverride(item: ProjectedStateItem, nextStartMs: number) {
    if (editor.lockedLayers.state) {
      statusHint.value = '已取消操作：状态层已锁定';
      return;
    }
    const clampedStart = Math.max(0, Math.round(nextStartMs));
    if (item.overrideId) {
      const existing = axis.project.stateOverrides?.find(entry => entry.id === item.overrideId);
      if (!existing) return;
      const delta = clampedStart - existing.startMs;
      if (delta === 0) return;
      const durationMs = Math.max(10, (existing.endMs ?? item.endMs) - existing.startMs);
      const nextEnd = Math.max(clampedStart + 10, clampedStart + durationMs);
      try {
        axis.command(draft => {
          updateStateOverride(draft, existing.id, { startMs: clampedStart, endMs: nextEnd });
        }, { skipSpawn: true, skipBuffSpawn: true });
        error.value = '';
      } catch (cause) {
        error.value = cause instanceof Error ? cause.message : '状态移动失败。';
      }
      return;
    }
    const durationMs = Math.max(10, item.endMs - item.startMs);
    handleCreateStateOverride({
      actor: item.actorId,
      stateKey: item.stateKey,
      startMs: clampedStart,
      endMs: clampedStart + durationMs,
      value: fallbackStateOverrideValue(item),
    });
  }

  function handleResizeInterval(item: ProjectedStateItem, edge: 'start' | 'end', nextMs: number) {
    if (editor.lockedLayers.state) {
      statusHint.value = '已取消操作：状态层已锁定';
      return;
    }
    const baseStart = item.startMs;
    const baseEnd = item.endMs;
    const startMs = edge === 'start' ? Math.max(0, Math.min(Math.round(nextMs), baseEnd - 10)) : baseStart;
    const endMs = edge === 'end' ? Math.max(Math.round(nextMs), baseStart + 10) : baseEnd;
    if (startMs === baseStart && endMs === baseEnd) return;
    if (item.overrideId) {
      const existing = axis.project.stateOverrides?.find(entry => entry.id === item.overrideId);
      if (!existing) return;
      try {
        axis.command(draft => {
          updateStateOverride(draft, existing.id, { startMs, endMs });
        }, { skipSpawn: true, skipBuffSpawn: true });
        error.value = '';
      } catch (cause) {
        error.value = cause instanceof Error ? cause.message : '状态时长调整失败。';
      }
      return;
    }
    handleCreateStateOverride({
      actor: item.actorId,
      stateKey: item.stateKey,
      startMs,
      endMs,
      value: fallbackStateOverrideValue(item),
    });
  }

  function deleteSelectedStateOverride(): boolean {
    if (!editor.selectedStateItemId.startsWith('state-override:')) return false;
    const overrideId = editor.selectedStateItemId.slice('state-override:'.length);
    if (editor.lockedLayers.state) {
      statusHint.value = '已取消操作：状态层已锁定';
      return false;
    }
    axis.command(draft => {
      removeStateOverride(draft, overrideId);
    }, { skipSpawn: true, skipBuffSpawn: true });
    editor.clearStateItemSelection();
    statusHint.value = '已删除状态';
    error.value = '';
    return true;
  }

  function handleUpdateEnemy(nextEnemy: Enemy) {
    axis.command(draft => {
      draft.enemy = nextEnemy;
    });
  }

  function openMonsterEditor() {
    editor.visibleLayers.monster = true;
    editor.monsterEditorOpen = true;
  }

  function handleParticlePickup(source: string, effect?: string) {
    if (editor.lockedLayers.energy) {
      statusHint.value = '充能层已锁定，解锁后再编辑';
      return;
    }
    const owner = axis.actor;
    if (!owner) return;
    try {
      let id = '';
      axis.command(draft => {
        id = addParticlePickup(draft, owner.id, source, editor.cursorMs, effect);
      });
      axis.selectedId = id;
      editor.setSelection([id]);
      error.value = '';
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : '无法记录微粒拾取。';
    }
  }

  function handleEnergyReading(energy: number) {
    if (editor.lockedLayers.energy) {
      statusHint.value = '充能层已锁定，解锁后再编辑';
      return;
    }
    const owner = axis.actor;
    if (!owner) return;
    try {
      let id = '';
      axis.command(draft => {
        id = addFieldChange(draft, owner.id, editor.cursorMs, { energy });
      });
      axis.selectedId = id;
      editor.setSelection([id]);
      error.value = '';
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : '无法记录能量读数。';
    }
  }

  function handleSaveProjectTiming(next: ProjectTimingSettings) {
    try {
      const outcome = runUpdateProjectTiming(batchContext(), next);
      if (outcome.status === 'conflict') {
        error.value = outcome.message;
        statusHint.value = outcome.message;
        return;
      }
      if (outcome.message) statusHint.value = outcome.message;
      if (outcome.status === 'applied') error.value = '';
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : '保存操作延迟设置失败。';
    }
  }

  function handleSaveDefaultTiming(next: ProjectTimingSettings) {
    preferences.setTimelineTiming(next);
    statusHint.value = '已更新本地默认延迟模板，新建轴将自动带入';
  }

  function handleResetDefaultTiming() {
    preferences.resetTimelineTiming();
    statusHint.value = '已恢复本地默认延迟模板';
  }

  async function loadSavedTeam(team: SavedTeam) {
    const next = await prepareProjectFromTeam(team.name, team.project, preferences.timelineTiming);
    axis.replaceProject(next);
    editor.resetProjectScopedState({ projectId: next.id, linkedTeamId: team.id, resetCursor: true });
    statusHint.value = `已载入队伍「${team.name}」`;
  }

  return {
    handleRecordBuffChoice,
    handleSelectBuffBar,
    handleMoveBuffToActor,
    handleResizeBuff,
    handleSelectStateItem,
    handleCreateStateOverride,
    handleQuickStateChoice,
    handleMoveStateOverride,
    handleResizeInterval,
    deleteSelectedStateOverride,
    handleUpdateEnemy,
    openMonsterEditor,
    handleParticlePickup,
    handleEnergyReading,
    handleSaveProjectTiming,
    handleSaveDefaultTiming,
    handleResetDefaultTiming,
    loadSavedTeam,
  };
}
