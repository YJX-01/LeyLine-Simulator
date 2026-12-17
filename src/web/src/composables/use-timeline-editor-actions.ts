import type { ComputedRef, Ref, WritableComputedRef } from 'vue';
import type { Enemy, Project, ProjectTimingSettings, StateOverride, Value } from '@leyline/schema';
import { getReactionCalculationBundle, stellarSwirlCoefficients } from '@leyline/game-data';
import { defaultTransformativeElement, type CalculatorHitChoice } from '../domain/calculator';
import {
  addTimelineBuff,
  copyTimelineRecords,
  defaultOverrideValueForVariable,
  editProjectBuff,
  editTimelineRecord,
  formatLockedLayerMessage,
  isEditableLayer,
  moveTimelineRecord,
  planMoveOrShiftImpact,
  prepareProjectFromTeam,
  recordLayerOf,
  runBatchCloneSelection,
  runBatchDeleteSelection,
  runBatchShiftSelection,
  runMoveRecord,
  runPasteClipboard,
  runQuickAddAction,
  runUpdateProjectTiming,
  sortTimelineRecords,
  type ActorActionPalette,
  type ActorStateVariableOption,
  type PaletteActionChoice,
  type ProjectedBuffBar,
  type ProjectedStateItem,
  type QuickActionKind,
  type TimelineProjection,
  type TimelineQuickBuffOption,
} from '../domain/timeline';
import {
  nextStateOverrideId,
  removeStateOverride,
  updateStateOverride,
  upsertStateOverrideInterval,
} from '../domain/workbench/state-override';
import {
  addFieldChange,
  addParticlePickup,
  addSelectedHit,
  addSingleContributorReaction,
  singleContributorLunarElements,
  type SingleContributorReaction,
} from '../domain/workbench/real-project';
import type { useAxisEditorStore } from '../stores/axis-editor';
import type { useAxisWorkspaceStore } from '../stores/axis-workspace';
import type { useLibraryPreferencesStore } from '../stores/library-preferences';
import type { SavedTeam } from '../stores/saved-teams';

export interface TimelineBuffInsertOptions {
  startMs?: number;
  durationMs?: number;
}

export interface UseTimelineEditorActionsOptions {
  axis: ReturnType<typeof useAxisWorkspaceStore>;
  editor: ReturnType<typeof useAxisEditorStore>;
  preferences: ReturnType<typeof useLibraryPreferencesStore>;
  effectiveProjectTiming: ComputedRef<ProjectTimingSettings>;
  activeActorActionPalette?: ComputedRef<ActorActionPalette | null>;
  projection: ComputedRef<TimelineProjection>;
  onFieldActorId: ComputedRef<string | undefined>;
  selectedSkillId: Ref<string>;
  hitIndex: Ref<number>;
  error: Ref<string>;
  statusHint: WritableComputedRef<string>;
}

export function useTimelineEditorActions(options: UseTimelineEditorActionsOptions) {
  const {
    axis,
    editor,
    preferences,
    effectiveProjectTiming,
    activeActorActionPalette,
    projection,
    onFieldActorId,
    selectedSkillId,
    hitIndex,
    error,
    statusHint,
  } = options;

  function batchContext() {
    return {
      project: axis.project,
      selectedIds: editor.selectedIds,
      fallbackSelectedId: axis.selectedId,
      lockedLayers: editor.lockedLayers,
      customDurations: editor.customDurations,
      timing: axis.project.timing,
      command: (edit: (draft: Project) => void, cmdOptions?: { skipSpawn?: boolean; skipBuffSpawn?: boolean }) =>
        axis.command(edit, { alreadyExpanded: true, ...cmdOptions }),
      setSelection: editor.setSelection,
      setSelectedId: (id: string) => { axis.selectedId = id; },
    };
  }

  function selectActorSmart(actorId: string) {
    editor.focusGlobalBuffs = false;
    axis.actorId = actorId;
    editor.comboStep = 1;
    editor.pendingSmartSwitch = Boolean(onFieldActorId.value && onFieldActorId.value !== actorId);
    statusHint.value = editor.pendingSmartSwitch ? '已切换目标队员，按下技能键时将自动衔接切人' : '';
  }

  function syncActorStanceAfterAction(
    actorId: string,
    kind: QuickActionKind,
    resolvedActionId: string | undefined,
    previousOnFieldId: string | undefined,
    didSwitch: boolean,
  ) {
    if (kind === 'switch') {
      if (previousOnFieldId && previousOnFieldId !== actorId) {
        editor.setActorStance(previousOnFieldId, null);
      }
      return;
    }
    if (didSwitch && previousOnFieldId && previousOnFieldId !== actorId) {
      editor.setActorStance(previousOnFieldId, null);
    }
    if (!resolvedActionId) return;
    const stances = axis.project.actionStates?.find(s => s.actorId === actorId)?.actions.stances ?? [];
    if (!stances.length) return;
    const currentStanceId = editor.actorStances[actorId] ?? null;
    for (const stance of stances) {
      if (stance.entersOnActionIds?.includes(resolvedActionId)) {
        if (currentStanceId !== stance.id) {
          editor.setActorStance(actorId, stance.id);
          editor.comboStep = 1;
        }
        return;
      }
    }
    if (currentStanceId) {
      const activeStance = stances.find(s => s.id === currentStanceId);
      if (activeStance?.exitsOnActionIds?.includes(resolvedActionId)) {
        editor.setActorStance(actorId, null);
        editor.comboStep = 1;
      }
    }
  }

  function handleToggleStance(stanceId: string | null) {
    const actorId = axis.actor?.id;
    if (!actorId) return;
    editor.setActorStance(actorId, stanceId);
    editor.comboStep = 1;
  }

  function submitQuickAction(params: {
    kind: QuickActionKind;
    atMs?: number;
    actorOverride?: string;
    actionId?: string;
    actionVariant?: string;
    holdDurationMs?: number;
    normalMaxSteps?: number;
  }) {
    if (editor.lockedLayers.action) {
      statusHint.value = '动作层已锁定，解锁后再编辑';
      return;
    }
    const actorId = params.actorOverride ?? axis.actor?.id;
    if (!actorId) {
      error.value = '请先准备队伍并选择队员。';
      return;
    }
    const previousOnFieldId = onFieldActorId.value;
    try {
      const outcome = runQuickAddAction(batchContext(), {
        actorId,
        kind: params.kind,
        timeMs: params.atMs ?? editor.cursorMs,
        comboStep: editor.comboStep,
        normalMaxSteps: params.normalMaxSteps ?? activeActorActionPalette?.value?.normalMaxSteps,
        actionId: params.actionId,
        actionVariant: params.actionVariant,
        holdDurationMs: params.holdDurationMs,
        smartSwitch: true,
        timing: effectiveProjectTiming.value,
        explicitAnchor: Boolean(params.actorOverride),
      });
      if (outcome.status === 'conflict') {
        error.value = outcome.message;
        statusHint.value = outcome.message;
        return;
      }
      if (outcome.status !== 'applied' || !outcome.result) {
        if (outcome.message) statusHint.value = outcome.message;
        return;
      }
      const { recordId: createdId, switchRecordId, nextCursorMs: nextCursor, nextComboStep: nextCombo, notice = '' } = outcome.result;
      editor.setSelection([createdId]);
      axis.selectedId = createdId;
      const createdRecord = axis.project.timeline.find(entry => entry.id === createdId);
      if (createdRecord?.skillId) {
        selectedSkillId.value = createdRecord.skillId;
        hitIndex.value = 0;
      }
      editor.setCursor(nextCursor);
      editor.comboStep = nextCombo;
      syncActorStanceAfterAction(
        actorId,
        params.kind,
        createdRecord?.actionId ?? params.actionId,
        previousOnFieldId,
        Boolean(switchRecordId),
      );
      editor.pendingSmartSwitch = false;
      statusHint.value = notice;
      error.value = '';
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : '动作记录无效。';
    }
  }

  function handleQuickAction(kind: QuickActionKind, atMs = editor.cursorMs, actorOverride?: string) {
    submitQuickAction({ kind, atMs, actorOverride });
  }

  function handleSelectPaletteAction(choice: PaletteActionChoice, opts?: { holdDurationMs?: number }) {
    submitQuickAction({
      kind: choice.quickKind,
      actionId: choice.actionId,
      actionVariant: choice.variant,
      holdDurationMs: opts?.holdDurationMs,
      normalMaxSteps: activeActorActionPalette?.value?.normalMaxSteps,
    });
  }

  function handleRecordDamageChoice(choice: CalculatorHitChoice, atMs = editor.cursorMs) {
    if (editor.lockedLayers.damage) {
      statusHint.value = '伤害层已锁定，解锁后再编辑';
      return;
    }
    const owner = axis.actor;
    if (!owner) {
      error.value = '请先选择队员。';
      return;
    }
    try {
      let id = '';
      axis.command(draft => {
        id = addSelectedHit(draft, owner.id, choice.ref, Math.round(atMs));
      });
      editor.setSelection([id]);
      axis.selectedId = id;
      editor.damagePickerOpen = false;
      statusHint.value = `已记录伤害：${choice.alias || choice.name}`;
      error.value = '';
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : '伤害记录无效。';
    }
  }

  async function handleRecordStandaloneReaction(family: SingleContributorReaction) {
    if (editor.lockedLayers.damage) {
      statusHint.value = '伤害层已锁定，解锁后再编辑';
      return;
    }
    const owner = axis.actor;
    if (!owner?.build) {
      error.value = '请先选择队员。';
      return;
    }
    const projectId = axis.project.id;
    const ownerId = owner.id;
    const atMs = Math.round(editor.cursorMs);
    try {
      const rules = axis.project.reactionRules ?? await getReactionCalculationBundle();
      if (axis.project.id !== projectId) return;
      const element = family === 'lunar-charged' || family === 'lunar-crystallize'
        ? singleContributorLunarElements[family]
        : family === 'stellar-swirl'
          ? 'pyro'
          : defaultTransformativeElement(axis.project.candidate.actors, family);
      const coefficient = family === 'stellar-swirl' ? stellarSwirlCoefficients.initialAnemo : undefined;
      let id = '';
      axis.command(draft => {
        id = addSingleContributorReaction(draft, ownerId, family, element, atMs, rules, undefined, coefficient);
      });
      editor.setSelection([id]);
      axis.selectedId = id;
      editor.damagePickerOpen = false;
      error.value = '';
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : '无法记录独立反应伤害。';
    }
  }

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

  function handleSelectRecord(id: string, actorId: string, additive: boolean, range: boolean) {
    editor.focusGlobalBuffs = false;
    axis.actorId = actorId;
    if (range && axis.selectedId) {
      const sorted = sortTimelineRecords(axis.project.timeline);
      const startIdx = sorted.findIndex(item => item.id === axis.selectedId);
      const endIdx = sorted.findIndex(item => item.id === id);
      if (startIdx >= 0 && endIdx >= 0) {
        const [lo, hi] = startIdx <= endIdx ? [startIdx, endIdx] : [endIdx, startIdx];
        editor.setSelection(sorted.slice(lo, hi + 1).map(item => item.id));
        axis.selectedId = id;
        return;
      }
    }
    if (additive) {
      editor.toggleSelection(id);
      axis.selectedId = id;
    } else {
      editor.setSelection([id]);
      axis.selectedId = id;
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

  function handleSelectMany(ids: string[]) {
    editor.setSelection(ids);
    if (ids.length) axis.selectedId = ids[0];
  }

  function handleClearSelection() {
    editor.setSelection([]);
    axis.selectedId = '';
  }

  function isRecordLocked(record: typeof axis.project.timeline[number]): boolean {
    const layer = recordLayerOf(record);
    return isEditableLayer(layer) && editor.lockedLayers[layer];
  }

  function handleMoveRecord(id: string, nextMs: number) {
    const outcome = runMoveRecord(batchContext(), id, nextMs);
    if (outcome.status === 'conflict') error.value = outcome.message;
    else if (outcome.status === 'applied') error.value = '';
    if (outcome.message) statusHint.value = outcome.message;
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

  function handleShiftSelection(deltaMs: number) {
    const outcome = runBatchShiftSelection(batchContext(), deltaMs);
    if (outcome.status === 'conflict') error.value = outcome.message;
    else if (outcome.status === 'applied') error.value = '';
    if (outcome.message) statusHint.value = outcome.message;
  }

  function handleResizeAction(actionId: string, nextStartMs: number, nextDurationMs: number) {
    if (editor.lockedLayers.action) {
      statusHint.value = '已取消操作：动作层已锁定';
      return;
    }
    const existing = axis.project.timeline.find(item => item.id === actionId);
    if (!existing || recordLayerOf(existing) !== 'action') return;
    const duration = Math.max(50, Math.round(nextDurationMs));
    const startMs = Math.max(0, Math.round(nextStartMs));
    if (startMs !== existing.timeMs) {
      const impact = planMoveOrShiftImpact(axis.project, new Map([[actionId, startMs]]), editor.lockedLayers);
      if (impact.blockedLayers.length > 0) {
        statusHint.value = formatLockedLayerMessage(impact.blockedLayers, true);
        return;
      }
    }
    try {
      axis.command(draft => {
        if (startMs !== existing.timeMs) {
          moveTimelineRecord(draft, { recordId: actionId, nextTimeMs: startMs });
        }
        editTimelineRecord(draft, actionId, { field: 'durationOverrideMs', value: duration });
      }, { alreadyExpanded: true, skipSpawn: true, skipBuffSpawn: true });
      error.value = '';
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : '动作时长调整失败。';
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
    const value: Value = item.value ?? (item.valueType.kind === 'boolean'
      ? { kind: 'boolean', value: true }
      : item.valueType.kind === 'quantity'
        ? { kind: 'quantity', unit: item.valueType.unit, value: item.capacity ?? 1 }
        : { kind: 'enum', value: item.valueType.values[0] ?? 'default' });
    handleCreateStateOverride({
      actor: item.actorId,
      stateKey: item.stateKey,
      startMs: clampedStart,
      endMs: clampedStart + durationMs,
      value,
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
    const value: Value = item.value ?? (item.valueType.kind === 'boolean'
      ? { kind: 'boolean', value: true }
      : item.valueType.kind === 'quantity'
        ? { kind: 'quantity', unit: item.valueType.unit, value: item.capacity ?? 1 }
        : { kind: 'enum', value: item.valueType.values[0] ?? 'default' });
    handleCreateStateOverride({
      actor: item.actorId,
      stateKey: item.stateKey,
      startMs,
      endMs,
      value,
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

  function deleteActiveSelection(): boolean {
    if (deleteSelectedStateOverride()) return true;
    const outcome = runBatchDeleteSelection(batchContext());
    if (outcome.status === 'conflict') error.value = outcome.message;
    else if (outcome.status === 'applied') {
      editor.clearBuffBarSelection();
      error.value = '';
    }
    if (outcome.message) statusHint.value = outcome.message;
    return outcome.status === 'applied';
  }

  function cutActiveSelection(): boolean {
    const outcome = runBatchDeleteSelection(batchContext(), 'cut');
    if (outcome.status === 'conflict') error.value = outcome.message;
    else if (outcome.status === 'applied') {
      editor.clearBuffBarSelection();
      error.value = '';
    }
    if (outcome.message) statusHint.value = outcome.message;
    if (!outcome.clipboard) return false;
    editor.clipboard = outcome.clipboard;
    return true;
  }

  function copyActiveSelection(): boolean {
    const activeIds = editor.selectedIds.length
      ? editor.selectedIds
      : axis.selectedId ? [axis.selectedId] : [];
    const copied = copyTimelineRecords(axis.project, new Set(activeIds));
    if (!copied) return false;
    editor.clipboard = copied;
    const totalCount = copied.records.length + (copied.buffs?.length ?? 0);
    statusHint.value = `已复制 ${totalCount} 条记录`;
    return true;
  }

  function pasteClipboard(targetMs = editor.cursorMs) {
    const clipboard = editor.clipboard;
    if (!clipboard) return;
    try {
      const outcome = runPasteClipboard(batchContext(), clipboard, targetMs);
      if (outcome.status === 'conflict') {
        error.value = outcome.message;
        statusHint.value = outcome.message;
        return;
      }
      if (outcome.message) statusHint.value = outcome.message;
      if (outcome.status === 'applied') error.value = '';
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : '粘贴失败。';
    }
  }

  function cloneActiveSelection() {
    try {
      const outcome = runBatchCloneSelection(batchContext());
      if (outcome.status === 'conflict') error.value = outcome.message;
      else if (outcome.status === 'applied') error.value = '';
      if (outcome.message) statusHint.value = outcome.message;
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : '克隆失败。';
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
    selectActorSmart,
    handleQuickAction,
    handleSelectPaletteAction,
    handleToggleStance,
    handleRecordDamageChoice,
    handleRecordStandaloneReaction,
    handleRecordBuffChoice,
    handleUpdateEnemy,
    openMonsterEditor,
    handleParticlePickup,
    handleEnergyReading,
    handleSelectRecord,
    handleSelectBuffBar,
    handleSelectStateItem,
    handleCreateStateOverride,
    handleQuickStateChoice,
    handleMoveStateOverride,
    handleSelectMany,
    handleClearSelection,
    isRecordLocked,
    handleMoveRecord,
    handleMoveBuffToActor,
    handleShiftSelection,
    handleResizeAction,
    handleResizeInterval,
    handleResizeBuff,
    deleteActiveSelection,
    cutActiveSelection,
    copyActiveSelection,
    pasteClipboard,
    cloneActiveSelection,
    handleSaveProjectTiming,
    handleSaveDefaultTiming,
    handleResetDefaultTiming,
    loadSavedTeam,
  };
}
