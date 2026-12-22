import type { ComputedRef, Ref } from 'vue';
import type { ProjectTimingSettings } from '@leyline/schema';
import { getReactionCalculationBundle, stellarSwirlCoefficients } from '@leyline/game-data';
import { defaultTransformativeElement, type CalculatorHitChoice } from '../../domain/calculator';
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
  type TimelineBatchContext,
} from '../../domain/timeline';
import {
  addSelectedHit,
  addSingleContributorReaction,
  singleContributorLunarElements,
  type SingleContributorReaction,
} from '../../domain/workbench/project-mutations';
import {
  resolveActionResizeBounds,
  resolveNextActorStance,
  resolveRangeSelectionIds,
} from './editor-rules';
import type { TimelineEditorSession } from './keyboard-shortcuts';

export type TimelineEditorRecordActionsContext = {
  session: TimelineEditorSession;
  selection: {
    effectiveProjectTiming: ComputedRef<ProjectTimingSettings>;
    activeActorActionPalette?: ComputedRef<ActorActionPalette | null>;
    onFieldActorId: ComputedRef<string | undefined>;
    selectedSkillId: Ref<string>;
    hitIndex: Ref<number>;
  };
  batchContext: () => TimelineBatchContext;
  deleteSelectedStateOverride: () => boolean;
};

function applyOutcomeFeedback(
  ctx: TimelineEditorRecordActionsContext,
  outcome: { status: string; message?: string },
): void {
  const { error, statusHint } = ctx.session.feedback;
  if (outcome.status === 'conflict') error.value = outcome.message ?? '';
  else if (outcome.status === 'applied') error.value = '';
  if (outcome.message) statusHint.value = outcome.message;
}

function createClipboardHandlers(ctx: TimelineEditorRecordActionsContext) {
  const { axis, editor, feedback } = ctx.session;
  const { error, statusHint } = feedback;

  function deleteActiveSelection(): boolean {
    if (ctx.deleteSelectedStateOverride()) return true;
    const outcome = runBatchDeleteSelection(ctx.batchContext());
    if (outcome.status === 'applied') editor.clearBuffBarSelection();
    applyOutcomeFeedback(ctx, outcome);
    return outcome.status === 'applied';
  }

  function cutActiveSelection(): boolean {
    const outcome = runBatchDeleteSelection(ctx.batchContext(), 'cut');
    if (outcome.status === 'applied') editor.clearBuffBarSelection();
    applyOutcomeFeedback(ctx, outcome);
    if (!('clipboard' in outcome) || !outcome.clipboard) return false;
    editor.clipboard = outcome.clipboard;
    return true;
  }

  function copyActiveSelection(): boolean {
    const activeIds = editor.selectedIds.length ? editor.selectedIds : axis.selectedId ? [axis.selectedId] : [];
    const copied = copyTimelineRecords(axis.project, new Set(activeIds));
    if (!copied) return false;
    editor.clipboard = copied;
    statusHint.value = `已复制 ${copied.records.length + (copied.buffs?.length ?? 0)} 条记录`;
    return true;
  }

  function pasteClipboard(targetMs = editor.cursorMs) {
    if (!editor.clipboard) return;
    try {
      applyOutcomeFeedback(ctx, runPasteClipboard(ctx.batchContext(), editor.clipboard, targetMs));
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : '粘贴失败。';
    }
  }

  function cloneActiveSelection() {
    try {
      applyOutcomeFeedback(ctx, runBatchCloneSelection(ctx.batchContext()));
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : '克隆失败。';
    }
  }

  return { deleteActiveSelection, cutActiveSelection, copyActiveSelection, pasteClipboard, cloneActiveSelection };
}

function createActionSubmissionHandlers(ctx: TimelineEditorRecordActionsContext) {
  const { axis, editor, feedback } = ctx.session;
  const { error, statusHint } = feedback;
  const { effectiveProjectTiming, activeActorActionPalette, onFieldActorId, selectedSkillId, hitIndex } = ctx.selection;

  function syncActorStanceAfterAction(
    actorId: string,
    kind: QuickActionKind,
    resolvedActionId: string | undefined,
    previousOnFieldId: string | undefined,
    didSwitch: boolean,
  ) {
    if ((kind === 'switch' || didSwitch) && previousOnFieldId && previousOnFieldId !== actorId) {
      editor.setActorStance(previousOnFieldId, null);
    }
    if (kind === 'switch') return;
    const stances = axis.project.actionStates?.find(s => s.actorId === actorId)?.actions.stances ?? [];
    const transition = resolveNextActorStance(stances, editor.actorStances[actorId] ?? null, resolvedActionId);
    if (transition.changed) {
      editor.setActorStance(actorId, transition.nextStanceId);
      editor.comboStep = 1;
    }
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
      const outcome = runQuickAddAction(ctx.batchContext(), {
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
      if (outcome.status !== 'applied' || !outcome.result) {
        applyOutcomeFeedback(ctx, outcome);
        return;
      }
      const { recordId: createdId, switchRecordId, nextCursorMs, nextComboStep, notice = '' } = outcome.result;
      editor.setSelection([createdId]);
      axis.selectedId = createdId;
      const createdRecord = axis.project.timeline.find(entry => entry.id === createdId);
      if (createdRecord?.skillId) {
        selectedSkillId.value = createdRecord.skillId;
        hitIndex.value = 0;
      }
      editor.setCursor(nextCursorMs);
      editor.comboStep = nextComboStep;
      syncActorStanceAfterAction(actorId, params.kind, createdRecord?.actionId ?? params.actionId, previousOnFieldId, Boolean(switchRecordId));
      editor.pendingSmartSwitch = false;
      statusHint.value = notice;
      error.value = '';
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : '动作记录无效。';
    }
  }

  return {
    handleQuickAction: (kind: QuickActionKind, atMs = editor.cursorMs, actorOverride?: string) => {
      submitQuickAction({ kind, atMs, actorOverride });
    },
    handleSelectPaletteAction: (choice: PaletteActionChoice, opts?: { holdDurationMs?: number }) => {
      submitQuickAction({
        kind: choice.quickKind,
        actionId: choice.actionId,
        actionVariant: choice.variant,
        holdDurationMs: opts?.holdDurationMs,
        normalMaxSteps: activeActorActionPalette?.value?.normalMaxSteps,
      });
    },
  };
}

export function createTimelineEditorRecordActions(ctx: TimelineEditorRecordActionsContext) {
  const { axis, editor, feedback } = ctx.session;
  const { error, statusHint } = feedback;
  const { onFieldActorId } = ctx.selection;

  function selectActorSmart(actorId: string) {
    editor.focusGlobalBuffs = false;
    axis.actorId = actorId;
    editor.comboStep = 1;
    editor.pendingSmartSwitch = Boolean(onFieldActorId.value && onFieldActorId.value !== actorId);
    statusHint.value = editor.pendingSmartSwitch ? '已切换目标队员，按下技能键时将自动衔接切人' : '';
  }

  function handleToggleStance(stanceId: string | null) {
    if (!axis.actor?.id) return;
    editor.setActorStance(axis.actor.id, stanceId);
    editor.comboStep = 1;
  }

  function handleRecordDamageChoice(choice: CalculatorHitChoice, atMs = editor.cursorMs) {
    if (editor.lockedLayers.damage) { statusHint.value = '伤害层已锁定，解锁后再编辑'; return; }
    if (!axis.actor) { error.value = '请先选择队员。'; return; }
    try {
      let id = '';
      axis.command(draft => { id = addSelectedHit(draft, axis.actor!.id, choice.ref, Math.round(atMs)); });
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
    if (editor.lockedLayers.damage) { statusHint.value = '伤害层已锁定，解锁后再编辑'; return; }
    const owner = axis.actor;
    if (!owner?.build) { error.value = '请先选择队员。'; return; }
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
      axis.command(draft => { id = addSingleContributorReaction(draft, ownerId, family, element, atMs, rules, undefined, coefficient); });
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
      const rangeIds = resolveRangeSelectionIds(sortTimelineRecords(axis.project.timeline).map(item => item.id), axis.selectedId, id);
      if (rangeIds) {
        editor.setSelection(rangeIds);
        axis.selectedId = id;
        return;
      }
    }
    if (additive) editor.toggleSelection(id);
    else editor.setSelection([id]);
    axis.selectedId = id;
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
    applyOutcomeFeedback(ctx, runMoveRecord(ctx.batchContext(), id, nextMs));
  }

  function handleShiftSelection(deltaMs: number) {
    applyOutcomeFeedback(ctx, runBatchShiftSelection(ctx.batchContext(), deltaMs));
  }

  function handleResizeAction(actionId: string, nextStartMs: number, nextDurationMs: number) {
    if (editor.lockedLayers.action) { statusHint.value = '已取消操作：动作层已锁定'; return; }
    const existing = axis.project.timeline.find(item => item.id === actionId);
    if (!existing || recordLayerOf(existing) !== 'action') return;
    const { startMs, durationMs } = resolveActionResizeBounds(nextStartMs, nextDurationMs);
    if (startMs !== existing.timeMs) {
      const impact = planMoveOrShiftImpact(axis.project, new Map([[actionId, startMs]]), editor.lockedLayers);
      if (impact.blockedLayers.length > 0) {
        statusHint.value = formatLockedLayerMessage(impact.blockedLayers, true);
        return;
      }
    }
    try {
      axis.command(draft => {
        if (startMs !== existing.timeMs) moveTimelineRecord(draft, { recordId: actionId, nextTimeMs: startMs });
        editTimelineRecord(draft, actionId, { field: 'durationOverrideMs', value: durationMs });
      }, { alreadyExpanded: true, skipSpawn: true, skipBuffSpawn: true });
      error.value = '';
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : '动作时长调整失败。';
    }
  }

  return {
    selectActorSmart,
    handleToggleStance,
    ...createActionSubmissionHandlers(ctx),
    handleRecordDamageChoice,
    handleRecordStandaloneReaction,
    handleSelectRecord,
    handleSelectMany,
    handleClearSelection,
    isRecordLocked,
    handleMoveRecord,
    handleShiftSelection,
    handleResizeAction,
    ...createClipboardHandlers(ctx),
  };
}
