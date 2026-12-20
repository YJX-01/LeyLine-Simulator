import type { ComputedRef, Ref, WritableComputedRef } from 'vue';
import type { Project, ProjectTimingSettings } from '@leyline/schema';
import { getReactionCalculationBundle, stellarSwirlCoefficients } from '@leyline/game-data';
import { defaultTransformativeElement, type CalculatorHitChoice } from '../domain/calculator';
import {
  copyTimelineRecords,
  editTimelineRecord,
  formatLockedLayerMessage,
  isEditableLayer,
  moveTimelineRecord,
  planMoveOrShiftImpact,
  recordLayerOf,
  runBatchCloneSelection,
  runBatchDeleteSelection,
  runBatchShiftSelection,
  runMoveRecord,
  runPasteClipboard,
  runQuickAddAction,
  sortTimelineRecords,
  type ActorActionPalette,
  type PaletteActionChoice,
  type QuickActionKind,
} from '../domain/timeline';
import {
  addSelectedHit,
  addSingleContributorReaction,
  singleContributorLunarElements,
  type SingleContributorReaction,
} from '../domain/workbench/real-project';
import type { useAxisEditorStore } from '../stores/axis-editor';
import type { useAxisWorkspaceStore } from '../stores/axis-workspace';

export interface TimelineEditorBatchContext {
  project: Project;
  selectedIds: string[];
  fallbackSelectedId: string;
  lockedLayers: ReturnType<typeof useAxisEditorStore>['lockedLayers'];
  customDurations: ReturnType<typeof useAxisEditorStore>['customDurations'];
  timing: Project['timing'];
  command: (edit: (draft: Project) => void, cmdOptions?: { skipSpawn?: boolean; skipBuffSpawn?: boolean }) => void;
  setSelection: (ids: string[]) => void;
  setSelectedId: (id: string) => void;
}

export interface TimelineEditorRecordActionsContext {
  axis: ReturnType<typeof useAxisWorkspaceStore>;
  editor: ReturnType<typeof useAxisEditorStore>;
  effectiveProjectTiming: ComputedRef<ProjectTimingSettings>;
  activeActorActionPalette?: ComputedRef<ActorActionPalette | null>;
  onFieldActorId: ComputedRef<string | undefined>;
  selectedSkillId: Ref<string>;
  hitIndex: Ref<number>;
  error: Ref<string>;
  statusHint: WritableComputedRef<string>;
  batchContext: () => TimelineEditorBatchContext;
  deleteSelectedStateOverride: () => boolean;
}

export function createTimelineEditorRecordActions(ctx: TimelineEditorRecordActionsContext) {
  const {
    axis,
    editor,
    effectiveProjectTiming,
    activeActorActionPalette,
    onFieldActorId,
    selectedSkillId,
    hitIndex,
    error,
    statusHint,
    batchContext,
    deleteSelectedStateOverride,
  } = ctx;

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

  return {
    selectActorSmart,
    handleToggleStance,
    handleQuickAction,
    handleSelectPaletteAction,
    handleRecordDamageChoice,
    handleRecordStandaloneReaction,
    handleSelectRecord,
    handleSelectMany,
    handleClearSelection,
    isRecordLocked,
    handleMoveRecord,
    handleShiftSelection,
    handleResizeAction,
    deleteActiveSelection,
    cutActiveSelection,
    copyActiveSelection,
    pasteClipboard,
    cloneActiveSelection,
  };
}
