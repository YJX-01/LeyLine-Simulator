import type { ComputedRef } from 'vue';
import type { Enemy, ProjectTimingSettings, Value } from '@leyline/schema';
import type { QuickBuffOption } from '../../../entities/combat';
import {
  defaultOverrideValueForVariable,
  nextStateOverrideId,
  prepareProjectFromTeam,
  removeStateOverride,
  runUpdateProjectTiming,
  updateStateOverride,
  upsertStateOverrideInterval,
  type ActorStateVariableOption,
  type ProjectedBuffBar,
  type ProjectedStateItem,
  type TimelineProjection,
} from '../domain';
import {
  addTimelineBuff,
  editProjectBuff,
  sortTimelineRecords,
  type TimelineBatchContext,
} from '../../../entities/project/timeline';
import { addFieldChange, addParticlePickup } from '../../../entities/combat/project/mutations';
import type { SavedTeam } from '../../../entities/account/stores/saved-teams';
import {
  computeBuffResizeRange,
  computeStateMoveRange,
  computeStateResizeRange,
  fallbackStateOverrideValue,
  findProjectedBuffBarByRecordId,
  resolveBuffRecipientId,
  resolveBuffSelectionActorId,
  resolveRangeSelectionIds,
  resolveRecordDisplayName,
} from './editor-rules';
import type { TimelineEditorSession } from './keyboard-shortcuts';

function createEnergyAndTimingHandlers(ctx: Parameters<typeof createTimelineEditorStateBuffActions>[0]) {
  const { axis, editor, preferences, feedback } = ctx.session;
  const { error, statusHint } = feedback;

  function handleParticlePickup(source: string, effect?: string) {
    if (editor.lockedLayers.energy) {
      statusHint.value = '充能层已锁定，解锁后再编辑';
      return;
    }
    if (!axis.actor) return;
    try {
      let id = '';
      axis.command(draft => {
        id = addParticlePickup(draft, axis.actor!.id, source, editor.cursorMs, effect);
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
    if (!axis.actor) return;
    try {
      let id = '';
      axis.command(draft => {
        id = addFieldChange(draft, axis.actor!.id, editor.cursorMs, { energy });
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
      const outcome = runUpdateProjectTiming(ctx.batchContext(), next);
      if (outcome.status === 'conflict') error.value = outcome.message;
      else if (outcome.status === 'applied') error.value = '';
      if (outcome.message) statusHint.value = outcome.message;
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
    handleParticlePickup,
    handleEnergyReading,
    handleSaveProjectTiming,
    handleSaveDefaultTiming,
    handleResetDefaultTiming,
    loadSavedTeam,
  };
}

export function createTimelineEditorStateBuffActions(ctx: {
  session: TimelineEditorSession;
  projection: ComputedRef<TimelineProjection>;
  batchContext: () => TimelineBatchContext;
}) {
  const { axis, editor, feedback } = ctx.session;
  const { error, statusHint } = feedback;
  const { projection } = ctx;

  function handleRecordBuffChoice(option: QuickBuffOption, insertOptions?: { startMs?: number; durationMs?: number }) {
    if (editor.lockedLayers.buffs) {
      statusHint.value = '增益层已锁定，解锁后再编辑';
      return;
    }
    try {
      let id = '';
      const atMs = Math.round(insertOptions?.startMs ?? editor.cursorMs);
      const recipientId = resolveBuffRecipientId(axis.project.candidate.actors, axis.actorId, option);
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
      const createdBar = findProjectedBuffBarByRecordId(projection.value, recipientId ?? option.actorId, id, Boolean(option.globalKind));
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
    const target = resolveBuffSelectionActorId(axis.project.candidate.actors, bar);
    if (target.focusGlobal) {
      if (editor.focusLayer === 'buffs') editor.focusGlobalBuffs = true;
    } else {
      editor.focusGlobalBuffs = false;
      if (target.actorId) axis.actorId = target.actorId;
    }
    if (!bar.meta.isConfirmedRecord || !bar.recordId) {
      editor.selectBuffBar(bar.id, []);
      axis.selectedId = '';
      return;
    }
    if (additive) {
      editor.toggleSelection(bar.recordId);
    } else if (range && axis.selectedId) {
      const rangeIds = resolveRangeSelectionIds(sortTimelineRecords(axis.project.timeline).map(item => item.id), axis.selectedId, bar.recordId);
      if (rangeIds) editor.setSelection(rangeIds);
      else editor.selectBuffBar(bar.id, [bar.recordId]);
    } else {
      editor.selectBuffBar(bar.id, [bar.recordId]);
    }
    axis.selectedId = bar.recordId;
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
      statusHint.value = `已将增益移至 ${resolveRecordDisplayName(axis.project.candidate.actors, recipientId)} 轨`;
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
    const range = computeBuffResizeRange(existing, edge, nextMs);
    if (!range) return;
    try {
      axis.command(draft => {
        editProjectBuff(draft, { kind: 'set-range', id: buffId, ...range });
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

  function handleCreateStateOverride(payload: { actor: string; stateKey: string; startMs: number; endMs: number; value: Value }) {
    if (editor.lockedLayers.state) {
      statusHint.value = '已取消操作：状态层已锁定';
      return;
    }
    try {
      let createdId = '';
      const startMs = Math.max(0, Math.round(payload.startMs));
      const endMs = Math.max(startMs + 1, Math.round(payload.endMs));
      axis.command(draft => {
        createdId = nextStateOverrideId(draft);
        upsertStateOverrideInterval(draft, { id: createdId, actor: payload.actor, stateKey: payload.stateKey, startMs, endMs, value: payload.value });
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

  function patchOrCreateStateOverride(item: ProjectedStateItem, range: { startMs: number; endMs: number }, failureLabel: string) {
    if (item.overrideId) {
      const existing = axis.project.stateOverrides?.find(entry => entry.id === item.overrideId);
      if (!existing) return;
      try {
        axis.command(draft => {
          updateStateOverride(draft, existing.id, range);
        }, { skipSpawn: true, skipBuffSpawn: true });
        error.value = '';
      } catch (cause) {
        error.value = cause instanceof Error ? cause.message : failureLabel;
      }
      return;
    }
    handleCreateStateOverride({ actor: item.actorId, stateKey: item.variable.key, ...range, value: fallbackStateOverrideValue(item) });
  }

  function handleMoveStateOverride(item: ProjectedStateItem, nextStartMs: number) {
    if (editor.lockedLayers.state) {
      statusHint.value = '已取消操作：状态层已锁定';
      return;
    }
    const baseEnd = item.overrideId
      ? (axis.project.stateOverrides?.find(entry => entry.id === item.overrideId)?.endMs ?? item.endMs)
      : item.endMs;
    const baseStart = item.overrideId
      ? (axis.project.stateOverrides?.find(entry => entry.id === item.overrideId)?.startMs ?? item.startMs)
      : item.startMs;
    const range = computeStateMoveRange(baseStart, baseEnd, nextStartMs);
    if (range) patchOrCreateStateOverride(item, range, '状态移动失败。');
  }

  function handleResizeInterval(item: ProjectedStateItem, edge: 'start' | 'end', nextMs: number) {
    if (editor.lockedLayers.state) {
      statusHint.value = '已取消操作：状态层已锁定';
      return;
    }
    const range = computeStateResizeRange(item.startMs, item.endMs, edge, nextMs);
    if (range) patchOrCreateStateOverride(item, range, '状态时长调整失败。');
  }

  function deleteSelectedStateOverride(): boolean {
    if (!editor.selectedStateItemId.startsWith('state-override:')) return false;
    if (editor.lockedLayers.state) {
      statusHint.value = '已取消操作：状态层已锁定';
      return false;
    }
    const overrideId = editor.selectedStateItemId.slice('state-override:'.length);
    axis.command(draft => {
      removeStateOverride(draft, overrideId);
    }, { skipSpawn: true, skipBuffSpawn: true });
    editor.clearStateItemSelection();
    statusHint.value = '已删除状态';
    error.value = '';
    return true;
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
    handleUpdateEnemy: (nextEnemy: Enemy) => {
      axis.command(draft => {
        draft.enemy = nextEnemy;
      });
    },
    openMonsterEditor: () => {
      editor.visibleLayers.monster = true;
      editor.monsterEditorOpen = true;
    },
    ...createEnergyAndTimingHandlers(ctx),
  };
}
