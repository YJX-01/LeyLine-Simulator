import { SINGLE_CONTRIBUTOR_LUNAR_ELEMENTS, type SingleContributorReaction } from '@leyline/engine';
import type { ComputedRef, Ref } from 'vue';
import { getReactionCalculationBundle, stellarSwirlCoefficients } from '@leyline/game-data';
import { defaultTransformativeElement, type CalculatorHitChoice } from '../../../entities/combat';
import {
  copyTimelineRecords,
  editTimelineRecord,
  moveTimelineRecord,
  planMoveOrShiftImpact,
  runBatchCloneSelection,
  runBatchDeleteSelection,
  runBatchShiftSelection,
  runMoveRecord,
  runPasteClipboard,
  runQuickAddAction,
} from '../domain';
import {
  formatLockedLayerMessage,
  isEditableLayer,
  recordLayerOf,
  sortTimelineRecords,
  type PaletteActionChoice,
  type QuickActionKind,
  type TimelineBatchContext,
} from '../../../entities/project/timeline';
import {
  addSelectedHit,
  addSingleContributorReaction,
} from '../../../entities/combat/project/mutations';
import {
  resolveActionResizeBounds,
  resolveNextActorStance,
  resolveRangeSelectionIds,
} from './editor-rules';
import type { TimelineEditorSession } from './keyboard-shortcuts';

function applyOutcomeFeedback(
  ctx: Parameters<typeof createTimelineEditorRecordActions>[0],
  outcome: { status: string; message?: string },
): void {
  const { error, statusHint } = ctx.session.feedback;
  if (outcome.status === 'conflict') error.value = outcome.message ?? '';
  else if (outcome.status === 'applied') error.value = '';
  if (outcome.message) statusHint.value = outcome.message;
}

function runBatchOutcome<T extends { status: string; message?: string }>(
  ctx: Parameters<typeof createTimelineEditorRecordActions>[0],
  run: () => T,
  fallbackError: string,
): T | undefined {
  try {
    const outcome = run();
    applyOutcomeFeedback(ctx, outcome);
    return outcome;
  } catch (cause) {
    ctx.session.feedback.error.value = cause instanceof Error ? cause.message : fallbackError;
    return undefined;
  }
}

function createClipboardHandlers(ctx: Parameters<typeof createTimelineEditorRecordActions>[0]) {
  const { axis, editor, feedback } = ctx.session;
  const { statusHint } = feedback;

  function deleteActiveSelection(): boolean {
    const outcome = runBatchDeleteSelection(ctx.batchContext());
    if (outcome.status === 'applied') {
      editor.clearBuffBarSelection();
      editor.clearStateItemSelection();
    }
    applyOutcomeFeedback(ctx, outcome);
    return outcome.status === 'applied';
  }

  function cutActiveSelection(): boolean {
    const outcome = runBatchDeleteSelection(ctx.batchContext(), 'cut');
    if (outcome.status === 'applied') {
      editor.clearBuffBarSelection();
      editor.clearStateItemSelection();
    }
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
    const totalCount = copied.records.length + (copied.buffs?.length ?? 0) + (copied.stateOverrides?.length ?? 0);
    statusHint.value = `已复制 ${totalCount} 条记录`;
    return true;
  }

  function pasteClipboard(targetMs = editor.cursorMs) {
    if (!editor.clipboard) return;
    const clipboard = editor.clipboard;
    runBatchOutcome(ctx, () => runPasteClipboard(ctx.batchContext(), clipboard, targetMs), '粘贴失败。');
  }

  function cloneActiveSelection() {
    runBatchOutcome(ctx, () => runBatchCloneSelection(ctx.batchContext()), '克隆失败。');
  }

  return { deleteActiveSelection, cutActiveSelection, copyActiveSelection, pasteClipboard, cloneActiveSelection };
}

function createActionSubmissionHandlers(ctx: Parameters<typeof createTimelineEditorRecordActions>[0]) {
  const { axis, editor, feedback } = ctx.session;
  const { error, statusHint } = feedback;
  const { onFieldActorId, selectedSkillId, hitIndex } = ctx.selection;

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
    const stances = axis.project.actorActions?.find(s => s.actorId === actorId)?.actions.stances ?? [];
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
    holdDurationMs?: number;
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
    const outcome = runBatchOutcome(
      ctx,
      () => runQuickAddAction(ctx.batchContext(), {
        actorId,
        kind: params.kind,
        timeMs: params.atMs ?? editor.cursorMs,
        comboStep: editor.comboStep,
        actionId: params.actionId,
        explicitAnchor: Boolean(params.actorOverride),
      }, params.holdDurationMs),
      '动作记录无效。',
    );
    if (!outcome || outcome.status !== 'applied' || !outcome.result) return;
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
  }

  return {
    handleQuickAction: (kind: QuickActionKind, atMs = editor.cursorMs, actorOverride?: string) => {
      submitQuickAction({ kind, atMs, actorOverride });
    },
    handleSelectPaletteAction: (choice: PaletteActionChoice, opts?: { holdDurationMs?: number }) => {
      submitQuickAction({
        kind: choice.quickKind,
        actionId: choice.actionId,
        holdDurationMs: opts?.holdDurationMs,
      });
    },
  };
}

export function createTimelineEditorRecordActions(ctx: {
  session: TimelineEditorSession;
  selection: {
    onFieldActorId: ComputedRef<string | undefined>;
    selectedSkillId: Ref<string>;
    hitIndex: Ref<number>;
  };
  batchContext: () => TimelineBatchContext;
}) {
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
    if (editor.lockedLayers.damage) {
      statusHint.value = '伤害层已锁定，解锁后再编辑';
      return;
    }
    if (!axis.actor) {
      error.value = '请先选择队员。';
      return;
    }
    try {
      let id = '';
      axis.command(draft => {
        id = addSelectedHit(draft, axis.actor!.id, choice.ref, Math.round(atMs));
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
        ? SINGLE_CONTRIBUTOR_LUNAR_ELEMENTS[family]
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
    runBatchOutcome(ctx, () => runMoveRecord(ctx.batchContext(), id, nextMs), '移动记录失败。');
  }

  function handleShiftSelection(deltaMs: number) {
    runBatchOutcome(ctx, () => runBatchShiftSelection(ctx.batchContext(), deltaMs), '平移记录失败。');
  }

  function handleResizeAction(actionId: string, nextStartMs: number, nextDurationMs: number) {
    if (editor.lockedLayers.action) {
      statusHint.value = '已取消操作：动作层已锁定';
      return;
    }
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
      }, { alreadyExpanded: true, skipSpawn: true, skipBuffSpawn: true, skipStateSpawn: true });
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
