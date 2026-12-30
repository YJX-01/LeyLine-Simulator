import { splitTimelineBuffInterval } from '@leyline/engine';
import type { ComputedRef } from 'vue';
import type { Enemy, Project, ProjectTimingSettings, TimelineBuff, Value } from '@leyline/schema';
import type { QuickBuffOption } from '../../../entities/combat';
import {
  applyTimelineCutAtCursor,
  defaultOverrideValueForVariable,
  effectiveStateOverrideEndMs,
  prepareProjectFromTeam,
  resolveTimelineCutTargets,
  type ActorStateVariableOption,
  type ProjectedBuffBar,
  type ProjectedStateItem,
  type TimelineCutMode,
  type TimelineCutResult,
  type TimelineProjection,
} from '../domain';
import {
  addTimelineBuff,
  editProjectBuff,
  formatLockedLayerMessage,
  formatTimelineTime,
  sortTimelineRecords,
} from '../../../entities/project/timeline';
import { applyTimelineStateOverrideEdit } from './timeline-command-context';
import { addFieldChange, addParticlePickup } from '../../../entities/combat/project/mutations';
import type { SavedTeam } from '../../../entities/account/stores/saved-teams';
import {
  computeBuffResizeRange,
  computeStateResizeRange,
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
      const nextTiming: ProjectTimingSettings = { ...next, delaysMs: { ...next.delaysMs } };
      axis.command(draft => {
        draft.timing = nextTiming;
      }, { skipSpawn: true, skipBuffSpawn: true });
      error.value = '';
      statusHint.value = `已保存当前轴操作延迟设置（${next.mode === 'optimal' ? '理论 0ms' : '实战延迟'}）`;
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

function resolveOrderedRangeSelection(
  primaryIds: readonly string[],
  timeline: Project['timeline'],
  anchorId: string,
  targetId: string,
): string[] | null {
  return resolveRangeSelectionIds(primaryIds, anchorId, targetId)
    ?? resolveRangeSelectionIds(sortTimelineRecords(timeline).map(entry => entry.id), anchorId, targetId);
}

export function createTimelineEditorStateBuffActions(ctx: {
  session: TimelineEditorSession;
  projection: ComputedRef<TimelineProjection>;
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
      const orderedBuffIds = [...(axis.project.buffs ?? [])]
        .sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs || a.id.localeCompare(b.id))
        .map(entry => entry.id);
      const rangeIds = resolveOrderedRangeSelection(orderedBuffIds, axis.project.timeline, axis.selectedId, bar.recordId);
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

  function handleSelectStateItem(item: ProjectedStateItem, additive: boolean, range: boolean) {
    const stateId = item.overrideId;
    editor.focusGlobalBuffs = false;
    axis.actorId = item.actorId;
    if (additive) {
      editor.toggleSelection(stateId, { preserveStateItem: true });
      const stillSelected = editor.selectedIds.includes(stateId);
      if (!stillSelected && editor.selectedStateItemId === stateId) {
        editor.clearStateItemSelection();
      }
      axis.selectedId = stillSelected ? stateId : (editor.selectedIds[0] ?? '');
      return;
    }
    if (range && axis.selectedId) {
      const orderedStateIds = [...(axis.project.stateOverrides ?? [])]
        .sort((a, b) => {
          const endA = a.endMs ?? Infinity;
          const endB = b.endMs ?? Infinity;
          return a.startMs - b.startMs
            || (endA === endB ? 0 : endA - endB)
            || a.stateKey.localeCompare(b.stateKey)
            || a.id.localeCompare(b.id);
        })
        .map(entry => entry.id);
      const rangeIds = resolveOrderedRangeSelection(orderedStateIds, axis.project.timeline, axis.selectedId, stateId);
      if (rangeIds) editor.setSelection(rangeIds);
      else editor.selectStateItem(stateId, [stateId]);
    } else {
      editor.selectStateItem(stateId, [stateId]);
    }
    axis.selectedId = stateId;
  }

  function handleCreateStateOverride(payload: { actor: string; stateKey: string; startMs: number; endMs?: number; value: Value }) {
    try {
      const outcome = applyTimelineStateOverrideEdit(axis, editor, { kind: 'create', ...payload }, {
        focusStateLayer: true,
        createdMessage: '已添加状态',
      });
      if (outcome.status === 'applied') error.value = '';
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

  function patchStateOverride(
    item: ProjectedStateItem,
    patch: { startMs?: number; endMs?: number },
    failureLabel: string,
  ) {
    const existing = axis.project.stateOverrides?.find(entry => entry.id === item.overrideId);
    if (!existing) return;
    try {
      applyTimelineStateOverrideEdit(axis, editor, { kind: 'update', id: existing.id, patch }, { checkLocked: false });
      error.value = '';
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : failureLabel;
    }
  }

  function handleResizeInterval(item: ProjectedStateItem, edge: 'start' | 'end', nextMs: number) {
    if (editor.lockedLayers.state) {
      statusHint.value = '已取消操作：状态层已锁定';
      return;
    }
    const existing = axis.project.stateOverrides?.find(entry => entry.id === item.overrideId);
    if (!existing) return;
    if (existing.endMs === undefined && edge === 'start') {
      const nextStart = Math.max(0, Math.round(nextMs));
      if (nextStart === existing.startMs) return;
      patchStateOverride(item, { startMs: nextStart, endMs: undefined }, '状态时长调整失败。');
      return;
    }
    if (existing.endMs === undefined && edge === 'end') {
      const nextEnd = Math.max(existing.startMs + 10, Math.round(nextMs));
      patchStateOverride(item, { startMs: existing.startMs, endMs: nextEnd }, '状态时长调整失败。');
      return;
    }
    const range = computeStateResizeRange(existing.startMs, existing.endMs ?? item.endMs, edge, nextMs);
    if (range) patchStateOverride(item, range, '状态时长调整失败。');
  }

  function handleSplitStateAtCursor(item: ProjectedStateItem): boolean {
    if (editor.lockedLayers.state) {
      statusHint.value = formatLockedLayerMessage(['state'], false);
      return false;
    }
    const existing = axis.project.stateOverrides?.find(entry => entry.id === item.overrideId);
    if (!existing) return false;
    const cutMs = Math.round(editor.cursorMs);
    if (!(cutMs > existing.startMs && cutMs < effectiveStateOverrideEndMs(axis.project.stateOverrides, existing))) {
      return false;
    }
    try {
      const outcome = applyTimelineStateOverrideEdit(axis, editor, {
        kind: 'split',
        id: existing.id,
        splitMs: cutMs,
      });
      if (outcome.status === 'applied' && outcome.createdId) {
        error.value = '';
        return true;
      }
      return false;
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : '拆分状态条失败。';
      return false;
    }
  }

  function handleTrimStateAtCursor(item: ProjectedStateItem, edge: 'start' | 'end'): boolean {
    if (editor.lockedLayers.state) {
      statusHint.value = formatLockedLayerMessage(['state'], false);
      return false;
    }
    const existing = axis.project.stateOverrides?.find(entry => entry.id === item.overrideId);
    if (!existing) return false;
    const cutMs = Math.round(editor.cursorMs);
    const effectiveEndMs = effectiveStateOverrideEndMs(axis.project.stateOverrides, existing);
    if (!(cutMs > existing.startMs && cutMs < effectiveEndMs)) {
      return false;
    }
    try {
      const outcome = applyTimelineStateOverrideEdit(
        axis,
        editor,
        edge === 'start'
          ? { kind: 'trim-start', id: existing.id, startMs: cutMs }
          : { kind: 'trim-end', id: existing.id, endMs: cutMs },
      );
      if (outcome.status === 'applied' && outcome.changed !== false) {
        const timeText = formatTimelineTime(cutMs, editor.timeUnit, editor.fps);
        statusHint.value = `已向${edge === 'start' ? '左' : '右'}剪裁状态条（${timeText}）`;
        error.value = '';
        return true;
      }
      return false;
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : '剪裁状态条失败。';
      return false;
    }
  }

  function handleTrimBuffAtCursor(bar: ProjectedBuffBar, edge: 'start' | 'end'): boolean {
    if (editor.lockedLayers.buffs) {
      statusHint.value = formatLockedLayerMessage(['buffs'], false);
      return false;
    }
    if (!bar.meta.isConfirmedRecord || !bar.recordId) return false;
    const existing = axis.project.buffs?.find(entry => entry.id === bar.recordId);
    if (!existing) return false;
    const cutMs = Math.round(editor.cursorMs);
    if (!(cutMs > existing.startMs && cutMs < existing.endMs)) return false;
    try {
      axis.command(draft => {
        editProjectBuff(draft, {
          kind: 'set-range',
          id: existing.id,
          startMs: edge === 'start' ? cutMs : existing.startMs,
          endMs: edge === 'end' ? cutMs : existing.endMs,
        });
      }, { skipSpawn: true, skipBuffSpawn: true, skipStateSpawn: true });
      const timeText = formatTimelineTime(cutMs, editor.timeUnit, editor.fps);
      statusHint.value = `已向${edge === 'start' ? '左' : '右'}剪裁增益条（${timeText}）`;
      error.value = '';
      return true;
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : '剪裁增益条失败。';
      return false;
    }
  }

  function handleSplitBuffAtCursor(bar: ProjectedBuffBar, recipientId?: string): boolean {
    if (editor.lockedLayers.buffs) {
      statusHint.value = formatLockedLayerMessage(['buffs'], false);
      return false;
    }
    if (!bar.meta.isConfirmedRecord || !bar.recordId) return false;
    const existing = axis.project.buffs?.find(entry => entry.id === bar.recordId);
    if (!existing) return false;
    const cutMs = Math.round(editor.cursorMs);
    if (!(cutMs > existing.startMs && cutMs < existing.endMs)) return false;
    try {
      let created = null as TimelineBuff | null;
      axis.command(draft => {
        created = splitTimelineBuffInterval(
          draft,
          existing.id,
          cutMs,
          recipientId !== undefined ? { recipientId } : undefined,
        );
      }, { skipSpawn: true, skipBuffSpawn: true, skipStateSpawn: true });
      const createdBuff = created as TimelineBuff | null;
      if (!createdBuff) return false;
      if (recipientId !== undefined) axis.actorId = recipientId;
      const preferredLaneId = recipientId ?? createdBuff.recipientId ?? createdBuff.actorId;
      const createdBar = findProjectedBuffBarByRecordId(
        projection.value,
        preferredLaneId,
        createdBuff.id,
        Boolean(bar.globalKind),
      );
      if (createdBar) editor.selectBuffBar(createdBar.id, [createdBuff.id]);
      else editor.setSelection([createdBuff.id]);
      axis.selectedId = createdBuff.id;
      const timeText = formatTimelineTime(cutMs, editor.timeUnit, editor.fps);
      statusHint.value = recipientId !== undefined
        ? `已于 ${timeText} 拆出后半段至 ${resolveRecordDisplayName(axis.project.candidate.actors, recipientId)} 轨`
        : '已拆分增益条';
      error.value = '';
      return true;
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : '拆分增益条失败。';
      return false;
    }
  }

  function handleCutAtCursor(mode: TimelineCutMode): boolean {
    const cutMs = Math.round(editor.cursorMs);
    const resolution = resolveTimelineCutTargets({
      project: axis.project,
      projection: projection.value,
      cursorMs: cutMs,
      selectedIds: editor.selectedIds,
      selectedBuffBarId: editor.selectedBuffBarId,
      selectedStateItemId: editor.selectedStateItemId,
      visibleLayers: editor.visibleLayers,
      lockedLayers: editor.lockedLayers,
      collapsedActors: editor.collapsedActors,
    });
    if (resolution.targets.length === 0) {
      if (resolution.lockedLayers.length > 0) {
        statusHint.value = formatLockedLayerMessage(resolution.lockedLayers, false);
      }
      return false;
    }
    try {
      let cutResult: TimelineCutResult = {
        affectedCount: 0,
        createdIds: [],
        createdBuffs: [],
        createdStateIds: [],
      };
      axis.command(draft => {
        cutResult = applyTimelineCutAtCursor(draft, resolution.targets, mode, cutMs);
      }, { skipSpawn: true, skipBuffSpawn: true, skipStateSpawn: true });
      if (cutResult.affectedCount === 0) return false;
      if (mode === 'split' && resolution.scope === 'selection' && cutResult.createdIds.length > 0) {
        if (cutResult.createdIds.length === 1) {
          if (cutResult.createdBuffs.length === 1) {
            const created = cutResult.createdBuffs[0];
            const createdBar = findProjectedBuffBarByRecordId(
              projection.value,
              created.laneId,
              created.id,
              Boolean(created.globalKind),
            );
            if (createdBar) editor.selectBuffBar(createdBar.id, [created.id]);
            else editor.setSelection([created.id]);
            axis.selectedId = created.id;
          } else if (cutResult.createdStateIds.length === 1) {
            const createdId = cutResult.createdStateIds[0];
            editor.selectStateItem(createdId, [createdId]);
            axis.selectedId = createdId;
          }
        } else {
          editor.setSelection(cutResult.createdIds);
          axis.selectedId = cutResult.createdIds[0];
        }
      }
      const timeText = formatTimelineTime(cutMs, editor.timeUnit, editor.fps);
      const actionVerb = mode === 'trim-left' ? '向左剪裁' : mode === 'trim-right' ? '向右剪裁' : '拆分';
      statusHint.value = `已${actionVerb} ${cutResult.affectedCount} 项（${timeText}）`;
      error.value = '';
      return true;
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : '播放头剪裁失败。';
      return false;
    }
  }

  const handleTrimLeftAtCursor = () => handleCutAtCursor('trim-left');
  const handleSplitAtCursor = () => handleCutAtCursor('split');
  const handleTrimRightAtCursor = () => handleCutAtCursor('trim-right');

  return {
    handleRecordBuffChoice,
    handleSelectBuffBar,
    handleMoveBuffToActor,
    handleResizeBuff,
    handleSelectStateItem,
    handleCreateStateOverride,
    handleQuickStateChoice,
    handleResizeInterval,
    handleTrimLeftAtCursor,
    handleSplitAtCursor,
    handleTrimRightAtCursor,
    handleSplitStateAtCursor,
    handleSplitBuffAtCursor,
    handleTrimBuffAtCursor,
    handleTrimStateAtCursor,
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
