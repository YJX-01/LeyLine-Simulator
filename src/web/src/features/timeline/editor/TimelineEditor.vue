<script setup lang="ts">
import { createDefaultEnemy, createOnFieldResolver, estimateActionTiming } from '@leyline/engine';
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { DEFAULT_PROJECT_TIMING, definitionKey, type Project, type ProjectTimingSettings, type TimelineSnippet } from '@leyline/schema';
import { createTimelineContextMenuHandlers, type ActiveContextMenu } from '../composables/context-menu-handlers';
import { createTimelineEditorRecordActions } from '../composables/editor-record-actions';
import { createTimelineEditorStateBuffActions } from '../composables/editor-state-buff-actions';
import { createTimelineBatchContext } from '../composables/timeline-command-context';
import {
  createTimelineKeydownHandler,
  handlePointerClickRelease,
  isKeyboardFocusedControl,
} from '../composables/keyboard-shortcuts';
import { useErrorToast } from '../../../shared/overlays/use-error-toast';
import {
  buildActorActionPalette,
  buildTimelineBuffChoices,
  buildTimelineDamageChoices,
  cloneTimelineMutableProject,
  copyTimelineRecords,
  listActorStateVariables,
  pasteTimelineSnippet,
  projectTimelineView,
  resolveTimelineCutTargets,
  runRepeatTimelineSelection,
} from '../domain';
import {
  collectTimelineDiffAgainstLocks,
  emptyImpact,
  formatLockedLayerMessage,
  recordLayerOf,
  type TimelineClipboard,
  type TimelineTimeRange,
} from '../../../entities/project/timeline';
import { useAccountStore } from '../../../entities/account/stores/account';
import { useTimelineEditorStore } from '../../../entities/project/stores/timeline-editor';
import { useTimelineProjectStore } from '../../../entities/project/stores/timeline-project';
import { useTimelinePreferencesStore } from '../../../entities/project/stores/timeline-preferences';
import CalculatorBuffPicker from '../../../entities/combat/ui/CalculatorBuffPicker.vue';
import CalculatorDamagePicker from '../../../entities/combat/ui/CalculatorDamagePicker.vue';
import CalculatorEnemySettings from '../../../entities/combat/ui/CalculatorEnemySettings.vue';
import LibraryEmptyState from '../../../shared/workbench/LibraryEmptyState.vue';
import ContextMenu from '../../../shared/overlays/ContextMenu.vue';
import UiButton from '../../../shared/ui/UiButton.vue';
import OverlayDialog from '../../../shared/overlays/OverlayDialog.vue';
import TimelineCanvas from '../canvas/TimelineCanvas.vue';
import TimelineQuickBar from '../toolbar/TimelineQuickBar.vue';
import TimelineRepeatDialog from '../toolbar/TimelineRepeatDialog.vue';
import TimelineSettingsDialog from '../toolbar/TimelineSettingsDialog.vue';
import TimelineSnippetDialog from '../toolbar/TimelineSnippetDialog.vue';
import TimelineStateOverrideDialog from '../toolbar/TimelineStateOverrideDialog.vue';
import TimelineTeamPickerDialog from '../toolbar/TimelineTeamPickerDialog.vue';

defineProps<{
  floatingInspectorOpen?: boolean;
}>();

const emit = defineEmits<{
  'navigate-team': [];
  'navigate-settings': [];
  'open-analysis': [target: 'analysis' | 'optimizer', payload: { scope: 'selection' | 'time-range'; recordIds: string[]; timeRange?: TimelineTimeRange }];
  'toggle-floating-inspector': [];
}>();

const accountStore = useAccountStore();
const axis = useTimelineProjectStore();
const editor = useTimelineEditorStore();
const preferences = useTimelinePreferencesStore();
const canvasRef = ref<InstanceType<typeof TimelineCanvas>>();
const quickBarRef = ref<InstanceType<typeof TimelineQuickBar>>();

const effectiveProjectTiming = computed<ProjectTimingSettings>(() =>
  axis.project.timing ?? DEFAULT_PROJECT_TIMING,
);

const activeActorActionPalette = computed(() => {
  const actorId = axis.actor?.id ?? axis.project.candidate.actors[0]?.id;
  if (!actorId) return null;
  const activeStanceId = editor.actorStances[actorId] ?? null;
  return buildActorActionPalette(axis.project, actorId, activeStanceId, editor.comboStep);
});

const selectedSkillId = ref('');
const hitIndex = ref(0);
const error = ref('');
useErrorToast(error);
const statusHint = computed({
  get: () => editor.statusHint,
  set: (value: string) => { editor.statusHint = value; },
});
const playing = ref(false);
let frame = 0;

const skills = computed(() => axis.actor?.build?.character.talents ?? []);

watch(skills, list => {
  if (!list.some(item => item.id === selectedSkillId.value)) {
    selectedSkillId.value = list[0]?.id ?? '';
    hitIndex.value = 0;
  }
}, { immediate: true });

const teamActors = shallowRef(axis.project.candidate.actors);
watch(
  () => axis.project.candidate.actors,
  next => {
    const prev = teamActors.value;
    if (
      prev.length === next.length
      && prev.every((actor, index) =>
        actor.id === next[index].id
        && actor.name === next[index].name
        && actor.element === next[index].element
        && actor.build === next[index].build,
      )
    ) {
      return;
    }
    teamActors.value = next;
  },
  { flush: 'sync' },
);
const teamChoicesProject = computed(() => ({ candidate: { actors: teamActors.value } }) as Project);
const damageChoicesBundle = computed(() => buildTimelineDamageChoices(teamChoicesProject.value, axis.actorId));
const buffChoicesBundle = computed(() =>
  buildTimelineBuffChoices(teamChoicesProject.value, axis.actorId, { preferGlobal: editor.focusGlobalBuffs }),
);
const activeActorStates = computed(() =>
  listActorStateVariables(axis.project, axis.actorId),
);

watch(() => axis.project.id, id => {
  editor.syncProject(id, { resetCursor: true });
});

watch(() => axis.selectedId, id => {
  if (!id) {
    if (editor.selectedIds.length <= 1 && !editor.selectedBuffBarId && !editor.selectedStateItemId) editor.setSelection([]);
    return;
  }
  const isTimelineBuff = Boolean(axis.project.buffs?.some(entry => entry.id === id));
  const isTimelineStateOverride = Boolean(axis.project.stateOverrides?.some(entry => entry.id === id));
  const preserveBuffBar = Boolean(isTimelineBuff && editor.selectedBuffBarId);
  const preserveStateItem = Boolean(isTimelineStateOverride && editor.selectedStateItemId);
  if (!editor.selectedIds.includes(id)) {
    editor.setSelection([id], { preserveBuffBar, preserveStateItem });
  } else {
    if (!preserveBuffBar && editor.selectedBuffBarId) editor.clearBuffBarSelection();
    if (!preserveStateItem && editor.selectedStateItemId) editor.clearStateItemSelection();
  }
}, { immediate: true });

const onFieldResolver = computed(() => createOnFieldResolver(axis.project));

const projection = computed(() =>
  projectTimelineView(axis.project, axis.projectionResult, editor.customDurations, onFieldResolver.value, {
    showPermanentBuffs: editor.showPermanentBuffs,
  }),
);

const cutPreview = computed(() => {
  const resolved = resolveTimelineCutTargets({
    project: axis.project,
    projection: projection.value,
    cursorMs: editor.cursorMs,
    selectedIds: editor.selectedIds,
    selectedBuffBarId: editor.selectedBuffBarId,
    selectedStateItemId: editor.selectedStateItemId,
    lockedLayers: editor.lockedLayers,
  });
  return {
    count: resolved.targets.length,
    hasSelection: resolved.hasSelection,
    ...(resolved.targets.length === 0 && resolved.lockedLayers.length > 0
      ? { lockedReason: formatLockedLayerMessage(resolved.lockedLayers, false) }
      : {}),
  };
});

const onFieldActorId = computed(() => onFieldResolver.value.resolveAt(editor.cursorMs).actorId);

const pickerActors = computed(() =>
  axis.project.candidate.actors.map(actor => ({
    id: actor.id,
    name: actor.name ?? actor.build?.character.identity.name ?? actor.id,
    portraitId: actor.build?.character.derivedFrom?.id ?? actor.build?.character.id,
  })),
);

const activeBuffKeysAtCursor = computed(() => {
  const active = new Set<string>();
  const at = editor.cursorMs;
  const activeEffectIdsByOwner = new Map<string, Set<string>>();
  const recordActiveId = (ownerId: string, refId: string) => {
    let bucket = activeEffectIdsByOwner.get(ownerId);
    if (!bucket) {
      bucket = new Set();
      activeEffectIdsByOwner.set(ownerId, bucket);
    }
    bucket.add(refId);
  };
  for (const lane of projection.value.byActor.values()) {
    for (const bar of lane.buffs) {
      if (bar.disabled || bar.startMs > at || bar.endMs < at) continue;
      if (bar.meta.effectRef) {
        active.add(`${bar.ownerId}/${definitionKey(bar.meta.effectRef)}`);
        recordActiveId(bar.ownerId, bar.meta.effectRef.id);
      }
    }
  }
  for (const bar of projection.value.globalBuffs) {
    if (bar.disabled || bar.startMs > at || bar.endMs < at) continue;
    if (bar.meta.effectRef) {
      active.add(`${bar.ownerId}/${definitionKey(bar.meta.effectRef)}`);
      recordActiveId(bar.ownerId, bar.meta.effectRef.id);
    }
  }
  for (const entry of axis.project.buffs ?? []) {
    if (entry.disabled) continue;
    if (entry.startMs <= at && at <= entry.endMs) {
      active.add(`${entry.actorId}/${definitionKey(entry.buff)}`);
      recordActiveId(entry.actorId, entry.buff.id);
    }
  }
  for (const option of buffChoicesBundle.value.all) {
    const ownerIds = activeEffectIdsByOwner.get(option.actorId);
    if (ownerIds && (ownerIds.has(option.ref.id) || ownerIds.has(option.effectIdentity.id))) {
      active.add(option.key);
    }
  }
  return active;
});

function pause() {
  playing.value = false;
  cancelAnimationFrame(frame);
}

function togglePlay() {
  if (playing.value) {
    pause();
    return;
  }
  const origin = performance.now();
  const start = editor.cursorMs;
  playing.value = true;
  const tick = () => {
    editor.setCursor(start + performance.now() - origin);
    canvasRef.value?.ensureCursorVisible();
    if (editor.cursorMs >= 3600000) {
      pause();
      return;
    }
    frame = requestAnimationFrame(tick);
  };
  frame = requestAnimationFrame(tick);
}

function fitScale() {
  if (canvasRef.value) {
    editor.setScale(canvasRef.value.computeFitScale());
  }
}

const session = { axis, editor, preferences, feedback: { error, statusHint } };
const batchContext = () => createTimelineBatchContext(axis, editor);

const stateBuffActions = createTimelineEditorStateBuffActions({ session, projection });
const recordActions = createTimelineEditorRecordActions({
  session,
  selection: { onFieldActorId, selectedSkillId, hitIndex },
  batchContext,
});
const {
  selectActorSmart, handleQuickAction, handleSelectPaletteAction, handleToggleStance,
  handleRecordDamageChoice, handleRecordStandaloneReaction, handleSelectRecord, handleSelectMany,
  handleClearSelection, isRecordLocked, handleMoveRecord, handleShiftSelection, handleResizeAction,
  deleteActiveSelection, cutActiveSelection, copyActiveSelection, pasteClipboard, cloneActiveSelection,
} = recordActions;
const {
  handleRecordBuffChoice, handleUpdateEnemy, openMonsterEditor, handleParticlePickup, handleEnergyReading,
  handleSelectBuffBar, handleSelectStateItem, handleQuickStateChoice,
  handleMoveBuffToActor, handleResizeInterval, handleResizeBuff,
  handleTrimLeftAtCursor, handleSplitAtCursor, handleTrimRightAtCursor,
  handleSplitStateAtCursor, handleSplitBuffAtCursor, handleTrimBuffAtCursor, handleTrimStateAtCursor,
  handleSaveProjectTiming, handleSaveDefaultTiming, handleResetDefaultTiming, loadSavedTeam,
} = stateBuffActions;

const ACTION_KIND_LABELS: Record<string, string> = {
  normal: '普攻',
  charged: '重击',
  plunge: '下落',
  skill: '战技',
  burst: '爆发',
  switch: '切人',
  dash: '闪避',
  jump: '跳跃',
  entry: '入场',
};

const repeatDialogOpen = ref(false);
const repeatSourceIds = shallowRef<ReadonlySet<string>>(new Set());
const repeatOriginMs = ref(0);
const repeatSpanMs = ref(1000);
const repeatDefaultCycleMs = ref(1000);
const repeatSourceLabel = ref('整轴内容');

const snippetDialogOpen = ref(false);
const snippetDialogMode = ref<'save' | 'library'>('library');
const snippetSourceIds = shallowRef<string[]>([]);
const snippetTargetTimeMs = ref(0);
const snippetDefaultName = ref('');

function collectAllTimelineItemIds(project: Project): Set<string> {
  const ids = new Set<string>();
  for (const record of project.timeline) ids.add(record.id);
  for (const buff of project.buffs ?? []) ids.add(buff.id);
  for (const state of project.stateOverrides ?? []) ids.add(state.id);
  return ids;
}

function computeClipboardSpan(project: Project, clipboard: TimelineClipboard): { originMs: number; spanMs: number } {
  let maxEndMs = clipboard.originMs;
  for (const entry of clipboard.records) {
    const duration = recordLayerOf(entry) === 'action'
      ? estimateActionTiming(project, entry, editor.customDurations).windupMs
      : 100;
    maxEndMs = Math.max(maxEndMs, entry.timeMs + duration);
  }
  for (const buff of clipboard.buffs ?? []) {
    maxEndMs = Math.max(maxEndMs, buff.endMs);
  }
  for (const state of clipboard.stateOverrides ?? []) {
    maxEndMs = Math.max(maxEndMs, state.endMs ?? state.startMs + 100);
  }
  return { originMs: clipboard.originMs, spanMs: Math.max(100, Math.round(maxEndMs - clipboard.originMs)) };
}

function openRepeatDialog(ids?: ReadonlySet<string>) {
  const candidateIds = ids && ids.size > 0
    ? new Set(ids)
    : editor.selectedIds.length > 0
      ? new Set(editor.selectedIds)
      : new Set<string>();
  const targetIds = candidateIds.size > 0 ? candidateIds : collectAllTimelineItemIds(axis.project);
  const clipboard = copyTimelineRecords(axis.project, targetIds);
  if (!clipboard) {
    statusHint.value = '当前没有可重复的时间轴记录';
    return;
  }
  const { originMs, spanMs } = computeClipboardSpan(axis.project, clipboard);
  repeatSourceIds.value = candidateIds;
  repeatOriginMs.value = originMs;
  repeatSpanMs.value = spanMs;
  repeatDefaultCycleMs.value = spanMs;
  const totalItems = clipboard.records.length + (clipboard.buffs?.length ?? 0) + (clipboard.stateOverrides?.length ?? 0);
  repeatSourceLabel.value = candidateIds.size > 0 ? `当前选区（${totalItems} 项）` : `整轴内容（${totalItems} 项）`;
  repeatDialogOpen.value = true;
}

function handleConfirmRepeat(payload: { count: number; cycleMs: number }) {
  try {
    const outcome = runRepeatTimelineSelection(batchContext(), {
      ids: repeatSourceIds.value.size > 0 ? repeatSourceIds.value : undefined,
      count: payload.count,
      cycleMs: payload.cycleMs,
    });
    if (outcome.message) statusHint.value = outcome.message;
    if (outcome.status === 'applied') error.value = '';
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '重复轮次失败。';
  } finally {
    repeatDialogOpen.value = false;
  }
}

function buildDefaultSnippetName(clipboard: TimelineClipboard): string {
  const actorIds = new Set<string>();
  for (const record of clipboard.records) actorIds.add(record.actor);
  for (const buff of clipboard.buffs ?? []) actorIds.add(buff.actorId);
  for (const state of clipboard.stateOverrides ?? []) actorIds.add(state.actor);
  const { spanMs } = computeClipboardSpan(axis.project, clipboard);
  const durationLabel = `${(spanMs / 1000).toFixed(1)}s`;
  if (actorIds.size === 1) {
    const [onlyActorId] = actorIds;
    const actor = axis.project.candidate.actors.find(entry => entry.id === onlyActorId);
    const actorName = actor?.name ?? actor?.build?.character.identity.name ?? onlyActorId;
    if (clipboard.records.length === 1 && clipboard.records[0].actionKind) {
      const actionText = ACTION_KIND_LABELS[clipboard.records[0].actionKind] ?? clipboard.records[0].actionKind;
      return `${actorName} ${actionText}`.slice(0, 60);
    }
    return `${actorName} ${durationLabel} 片段`.slice(0, 60);
  }
  return `${actorIds.size}人 ${durationLabel} 片段`.slice(0, 60);
}

function openSaveSnippetDialog(ids: ReadonlySet<string>) {
  const targetIds = ids.size > 0 ? ids : collectAllTimelineItemIds(axis.project);
  const clipboard = copyTimelineRecords(axis.project, targetIds);
  if (!clipboard) {
    statusHint.value = '当前没有可保存的时间轴记录';
    return;
  }
  snippetSourceIds.value = [...ids];
  snippetDefaultName.value = buildDefaultSnippetName(clipboard);
  snippetTargetTimeMs.value = editor.cursorMs;
  snippetDialogMode.value = 'save';
  snippetDialogOpen.value = true;
}

function openInsertSnippetDialog(targetMs?: number) {
  snippetTargetTimeMs.value = targetMs ?? editor.cursorMs;
  snippetSourceIds.value = [];
  snippetDefaultName.value = '';
  snippetDialogMode.value = 'library';
  snippetDialogOpen.value = true;
}

function handleSnippetSaved(summary: { name: string }) {
  statusHint.value = `已保存轴片段「${summary.name}」`;
}

function handleInsertSnippet(payload: { snippet: TimelineSnippet; targetTimeMs: number }) {
  const scratch = cloneTimelineMutableProject(axis.project);
  const dryInserted = pasteTimelineSnippet(scratch, payload.snippet, payload.targetTimeMs, { skipValidate: true });
  if (!dryInserted.length) {
    snippetDialogOpen.value = false;
    return;
  }
  const impact = emptyImpact();
  collectTimelineDiffAgainstLocks(axis.project, scratch, editor.lockedLayers, impact);
  if (impact.blockedIds.size > 0) {
    statusHint.value = formatLockedLayerMessage(impact.blockedLayers, true);
    snippetDialogOpen.value = false;
    return;
  }
  let inserted: string[] = [];
  axis.command(draft => {
    inserted = pasteTimelineSnippet(draft, payload.snippet, payload.targetTimeMs, { skipValidate: true });
  }, { skipSpawn: true, skipBuffSpawn: true, skipStateSpawn: true });
  if (inserted.length) {
    editor.setSelection(inserted);
    axis.selectedId = inserted[0];
  }
  snippetDialogOpen.value = false;
}

function locateRecord(targetId: string, fallbackActorId: string) {
  const targetRecord = axis.project.timeline.find(entry => entry.id === targetId);
  handleSelectRecord(targetId, targetRecord?.actor ?? fallbackActorId, false, false);
  if (targetRecord) {
    pause();
    editor.setCursor(targetRecord.timeMs);
  }
  const root = canvasRef.value?.$el as HTMLElement | undefined;
  const escaped = typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
    ? CSS.escape(targetId)
    : targetId.replace(/"/g, '\\"');
  root?.querySelector<HTMLElement>(`[data-record-id="${escaped}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

const contextMenu = ref<ActiveContextMenu | null>(null);
const commandActions = {
  records: {
    selectActorSmart,
    handleQuickAction,
    triggerActionSlotShortcut: (slotId: Parameters<NonNullable<InstanceType<typeof TimelineQuickBar>['triggerSlotByShortcut']>>[0]) =>
      quickBarRef.value?.triggerSlotByShortcut(slotId) ?? false,
    handleMoveRecord,
    isRecordLocked,
    handleClearSelection,
  },
  inserts: {
    recordDamageChoice: handleRecordDamageChoice,
    recordBuffChoice: handleRecordBuffChoice,
    quickStateChoice: handleQuickStateChoice,
    selectBuffBar: handleSelectBuffBar,
  },
  clipboard: {
    deleteSelection: deleteActiveSelection,
    cutSelection: cutActiveSelection,
    copySelection: copyActiveSelection,
    pasteClipboard,
    cloneSelection: cloneActiveSelection,
    trimLeftAtCursor: handleTrimLeftAtCursor,
    splitAtCursor: handleSplitAtCursor,
    trimRightAtCursor: handleTrimRightAtCursor,
    openSnippets: () => openInsertSnippetDialog(),
  },
};

const {
  openRecordContextMenu,
  openBuffContextMenu,
  openStateContextMenu,
  openLaneContextMenu,
  openRulerContextMenu,
  handleContextMenuSelect,
} = createTimelineContextMenuHandlers({
  session,
  choices: { projection, buffChoices: buffChoicesBundle },
  contextMenu,
  transport: { pause, fitScale, locateRecord },
  actions: commandActions,
  nleActions: {
    onOpenRepeatDialog: openRepeatDialog,
    onOpenSaveSnippetDialog: openSaveSnippetDialog,
    onOpenInsertSnippetDialog: openInsertSnippetDialog,
    onSplitStateAtCursor: handleSplitStateAtCursor,
    onSplitBuffAtCursor: handleSplitBuffAtCursor,
    onTrimBuffAtCursor: handleTrimBuffAtCursor,
    onTrimStateAtCursor: handleTrimStateAtCursor,
  },
  onOpenAnalysis: (target, payload) => emit('open-analysis', target, payload),
});

const handleKeydown = createTimelineKeydownHandler({
  session,
  choices: { projection, damageChoices: damageChoicesBundle, buffChoices: buffChoicesBundle },
  transport: { pause, togglePlay, fitScale, ensureCursorVisible: () => canvasRef.value?.ensureCursorVisible() },
  actions: commandActions,
  clearContextMenu: () => {
    contextMenu.value = null;
  },
});

onMounted(() => {
  const active = document.activeElement;
  if (active instanceof HTMLElement && active.matches('button, [role="button"]') && !active.closest('dialog, [role="menu"]') && !isKeyboardFocusedControl(active)) {
    active.blur();
  }
  window.addEventListener('keydown', handleKeydown);
  window.addEventListener('click', handlePointerClickRelease, true);
});
onBeforeUnmount(() => {
  pause();
  window.removeEventListener('keydown', handleKeydown);
  window.removeEventListener('click', handlePointerClickRelease, true);
});
</script>

<template>
  <section class="editing-desk" aria-label="剪辑式时间轴编辑">
    <TimelineQuickBar
      ref="quickBarRef"
      :project="axis.project"
      :actor-id="axis.actorId"
      :on-field-actor-id="onFieldActorId"
      :focus-layer="editor.focusLayer"
      :cycle-input-modes="editor.cycleInputModes"
      :focus-global-buffs="editor.focusGlobalBuffs"
      :visible-layers="editor.visibleLayers"
      :show-permanent-buffs="editor.showPermanentBuffs"
      :orientation="editor.orientation"
      :time-unit="editor.timeUnit"
      :fps="editor.fps"
      :cursor-ms="editor.cursorMs"
      :scale="editor.scale"
      :playing="playing"
      :can-undo="axis.canUndo"
      :can-redo="axis.canRedo"
      :floating-inspector-open="floatingInspectorOpen"
      :combo-step="editor.comboStep"
      :action-palette="activeActorActionPalette"
      :quick-damages="damageChoicesBundle.quick"
      :quick-buffs="buffChoicesBundle.quick"
      :quick-states="activeActorStates"
      :cut-preview="cutPreview"
      @select-actor="selectActorSmart"
      @select-action="handleSelectPaletteAction"
      @toggle-stance="handleToggleStance"
      @status-hint="statusHint = $event"
      @record-damage-choice="handleRecordDamageChoice($event.choice)"
      @open-damage-picker="editor.damagePickerOpen = true"
      @record-buff-choice="handleRecordBuffChoice"
      @open-buff-picker="editor.buffPickerOpen = true"
      @open-monster-editor="openMonsterEditor"
      @record-particle-pickup="handleParticlePickup"
      @record-energy="handleEnergyReading"
      @record-state-choice="handleQuickStateChoice($event)"
      @open-state-picker="editor.openStateOverrideDialog({ actorId: axis.actorId, startMs: editor.cursorMs })"
      @toggle-layer="editor.toggleLayerChip($event)"
      @focus-layer="editor.setFocusLayer($event)"
      @toggle-cycle-mode="editor.toggleCycleInputMode($event)"
      @toggle-permanent-buffs="editor.toggleShowPermanentBuffs()"
      @toggle-floating-inspector="emit('toggle-floating-inspector')"
      @open-repeat="openRepeatDialog()"
      @open-snippets="openInsertSnippetDialog()"
      @undo="axis.undo()"
      @redo="axis.redo()"
      @trim-left-at-cursor="handleTrimLeftAtCursor()"
      @split-at-cursor="handleSplitAtCursor()"
      @trim-right-at-cursor="handleTrimRightAtCursor()"
      @update-orientation="editor.setOrientation($event)"
      @update-time-unit="editor.setTimeUnit($event)"
      @update-fps="editor.setFps($event)"
      @update-cursor="pause(); editor.setCursor($event)"
      @update-scale="editor.setScale($event)"
      @fit-scale="fitScale"
      @open-settings="editor.openSettings('delay')"
      @toggle-play="togglePlay"
      @open-team-picker="editor.teamPickerOpen = true"
    />

    <TimelineCanvas
      v-if="axis.project.candidate.actors.length"
      ref="canvasRef"
      :project="axis.project"
      :projection="projection"
      :orientation="editor.orientation"
      :active-actor-id="axis.actorId"
      :focus-layer="editor.focusLayer"
      :focus-global-buffs="editor.focusGlobalBuffs"
      :visible-layers="editor.visibleLayers"
      :locked-layers="editor.lockedLayers"
      :collapsed-actors="editor.collapsedActors"
      :selected-ids="editor.selectedIds"
      :selected-buff-bar-id="editor.selectedBuffBarId"
      :selected-state-item-id="editor.selectedStateItemId"
      :time-range="editor.timeRange"
      :cursor-ms="editor.cursorMs"
      :scale="editor.scale"
      :time-unit="editor.timeUnit"
      :fps="editor.fps"
      @seek="pause(); editor.setCursor($event)"
      @select-record="handleSelectRecord"
      @select-buff="handleSelectBuffBar"
      @select-state="handleSelectStateItem"
      @select-many="handleSelectMany"
      @clear-selection="handleClearSelection"
      @move-record="handleMoveRecord"
      @move-buff-to-actor="handleMoveBuffToActor"
      @shift-selection="handleShiftSelection"
      @resize-action="handleResizeAction"
      @resize-interval="handleResizeInterval"
      @resize-buff="handleResizeBuff"
      @set-time-range="range => { editor.setTimeRange(range); if (range) { editor.setSelection([]); axis.selectedId = ''; editor.inspectorOpen = true; } }"
      @inspect-time-range="() => { if (editor.timeRange) { editor.setSelection([]); axis.selectedId = ''; editor.inspectorOpen = true; } }"
      @toggle-collapse="editor.toggleActorCollapse($event)"
      @toggle-lock="editor.toggleLayerLock($event)"
      @focus-layer="(layer, actorId) => { if (actorId === '__global__') { editor.setFocusLayer('buffs', { global: true }); } else { editor.setFocusLayer(layer); if (actorId) axis.actorId = actorId; } }"
      @select-actor="actorId => { if (actorId === '__global__') { if (editor.focusLayer === 'buffs') editor.focusGlobalBuffs = true; } else { editor.focusGlobalBuffs = false; axis.actorId = actorId; } }"
      @open-monster-editor="openMonsterEditor"
      @zoom-scale="editor.setScale($event)"
      @context-record="openRecordContextMenu"
      @context-buff="openBuffContextMenu"
      @context-state="openStateContextMenu"
      @context-lane="openLaneContextMenu"
      @context-ruler="openRulerContextMenu"
    />
    <LibraryEmptyState
      v-else
      title="载入队伍后即可排轴"
    >
      <div class="ui-cluster" data-justify="center">
        <UiButton tone="info" @click="editor.teamPickerOpen = true">从队伍载入</UiButton>
        <UiButton variant="soft" @click="emit('navigate-team')">前往队伍</UiButton>
      </div>
    </LibraryEmptyState>

    <CalculatorDamagePicker
      v-if="editor.damagePickerOpen"
      :choices="damageChoicesBundle.all"
      :group-settings="axis.actor?.build?.character.metadata.calculator?.groups"
      :reaction-rules="axis.project.reactionRules"
      :actors="pickerActors"
      :active-actor-id="axis.actorId"
      @select="handleRecordDamageChoice($event)"
      @reaction="handleRecordStandaloneReaction($event)"
      @select-actor="selectActorSmart"
      @close="editor.damagePickerOpen = false"
    />

    <CalculatorBuffPicker
      v-if="editor.buffPickerOpen"
      mode="timeline"
      :timeline-choices="buffChoicesBundle.all"
      :active-actor-id="axis.actorId"
      :prefer-global="editor.focusGlobalBuffs"
      :cursor-ms="editor.cursorMs"
      :active-buff-keys="activeBuffKeysAtCursor"
      @select-timeline="handleRecordBuffChoice"
      @close="editor.buffPickerOpen = false"
    />

    <OverlayDialog
      v-if="editor.monsterEditorOpen"
      title="怪物状态与元素抗性"
      sticky-footer
      @close="editor.monsterEditorOpen = false"
    >
      <div class="monster-dialog-body">
        <CalculatorEnemySettings
          v-if="axis.project.enemy"
          :enemy="axis.project.enemy"
          @change="handleUpdateEnemy"
        />
        <LibraryEmptyState
          v-else
          title="尚未配置目标怪物"
        />
      </div>
      <template #footer>
        <div class="ui-cluster" data-justify="end">
          <UiButton v-if="axis.project.enemy" variant="soft" tone="danger" @click="axis.command(draft => { delete draft.enemy; })">清空目标配置</UiButton>
          <UiButton v-else @click="handleUpdateEnemy(createDefaultEnemy(100))">使用默认目标（Lv.100）</UiButton>
        </div>
      </template>
    </OverlayDialog>

    <ContextMenu
      v-if="contextMenu"
      compact
      :x="contextMenu.x"
      :y="contextMenu.y"
      :label="contextMenu.label"
      :options="contextMenu.options"
      @select="handleContextMenuSelect"
      @close="contextMenu = null"
    />

    <TimelineStateOverrideDialog
      v-if="editor.stateOverrideDialogOpen"
      :project="axis.project"
      :active-actor-id="editor.stateOverrideDialogActorId ?? axis.actorId"
      :cursor-ms="editor.stateOverrideDialogStartMs ?? editor.cursorMs"
      @select="(option, insertOptions) => handleQuickStateChoice(option, insertOptions)"
      @close="editor.stateOverrideDialogOpen = false"
    />

    <TimelineTeamPickerDialog
      v-if="editor.teamPickerOpen"
      :has-existing-timeline="axis.project.timeline.length > 0 || (axis.project.buffs?.length ?? 0) > 0 || (axis.project.stateOverrides?.length ?? 0) > 0 || axis.project.candidate.actors.length > 0"
      @load="loadSavedTeam"
      @navigate-team="emit('navigate-team')"
      @close="editor.teamPickerOpen = false"
    />

    <TimelineRepeatDialog
      :open="repeatDialogOpen"
      :source-label="repeatSourceLabel"
      :origin-ms="repeatOriginMs"
      :span-ms="repeatSpanMs"
      :default-cycle-ms="repeatDefaultCycleMs"
      :time-unit="editor.timeUnit"
      :fps="editor.fps"
      @close="repeatDialogOpen = false"
      @confirm="handleConfirmRepeat"
    />

    <TimelineSnippetDialog
      :open="snippetDialogOpen"
      :mode="snippetDialogMode"
      :account-id="accountStore.account.id"
      :project="axis.project"
      :target-time-ms="snippetTargetTimeMs"
      :default-save-name="snippetDefaultName"
      :source-ids="snippetSourceIds"
      :active-actor-id="axis.actorId"
      :time-unit="editor.timeUnit"
      :fps="editor.fps"
      @close="snippetDialogOpen = false"
      @saved="handleSnippetSaved"
      @insert="handleInsertSnippet"
    />

    <TimelineSettingsDialog
      v-if="editor.settingsOpen"
      :initial-tab="editor.settingsTab"
      :project-timing="effectiveProjectTiming"
      :local-default-timing="preferences.timelineTiming"
      :has-project-timing="Boolean(axis.project.timing)"
      @save-project="handleSaveProjectTiming"
      @save-default="handleSaveDefaultTiming"
      @reset-default="handleResetDefaultTiming"
      @open-app-settings="editor.settingsOpen = false; emit('navigate-settings')"
      @close="editor.settingsOpen = false"
    />
  </section>
</template>
