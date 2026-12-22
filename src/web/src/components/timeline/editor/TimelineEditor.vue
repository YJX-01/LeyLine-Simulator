<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { DEFAULT_PROJECT_TIMING, definitionKey, type Project, type ProjectTimingSettings } from '@leyline/schema';
import type { ActiveContextMenu } from '../../../composables/timeline/context-menu-builders';
import { createTimelineContextMenuHandlers } from '../../../composables/timeline/context-menu-handlers';
import { createTimelineEditorRecordActions } from '../../../composables/timeline/editor-record-actions';
import { createTimelineEditorStateBuffActions } from '../../../composables/timeline/editor-state-buff-actions';
import {
  createTimelineKeydownHandler,
  handlePointerClickRelease,
  isKeyboardFocusedControl,
} from '../../../composables/timeline/keyboard-shortcuts';
import { useErrorToast } from '../../../composables/ui/use-error-toast';
import { defaultEnemy } from '../../../domain/workbench/axis-input';
import {
  buildActorActionPalette,
  buildTimelineBuffChoices,
  buildTimelineDamageChoices,
  createOnFieldResolver,
  listActorStateVariables,
  projectTimelineView,
  type TimelineBatchContext,
} from '../../../domain/timeline';
import { useAxisEditorStore } from '../../../stores/axis/axis-editor';
import { useAxisWorkspaceStore } from '../../../stores/axis/axis-workspace';
import { useLibraryPreferencesStore } from '../../../stores/library/library-preferences';
import CalculatorBuffPicker from '../../calculator/CalculatorBuffPicker.vue';
import CalculatorDamagePicker from '../../calculator/CalculatorDamagePicker.vue';
import CalculatorEnemySettings from '../../calculator/CalculatorEnemySettings.vue';
import LibraryEmptyState from '../../library/LibraryEmptyState.vue';
import ContextMenu from '../../ui/ContextMenu.vue';
import WorkbenchDialog from '../../ui/WorkbenchDialog.vue';
import TimelineCanvas from '../canvas/TimelineCanvas.vue';
import TimelineQuickBar from '../toolbar/TimelineQuickBar.vue';
import TimelineSettingsDialog from '../toolbar/TimelineSettingsDialog.vue';
import TimelineStateOverrideDialog from '../toolbar/TimelineStateOverrideDialog.vue';
import TimelineTeamPickerDialog from '../toolbar/TimelineTeamPickerDialog.vue';

import type { TimelineTimeRange } from '../../../stores/axis/axis-editor';

const emit = defineEmits<{
  'navigate-team': [];
  'navigate-settings': [];
  'open-analysis': [target: 'analysis' | 'optimizer', payload: { scope: 'selection' | 'time-range'; recordIds: string[]; timeRange?: TimelineTimeRange }];
}>();

const axis = useAxisWorkspaceStore();
const editor = useAxisEditorStore();
const preferences = useLibraryPreferencesStore();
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
useErrorToast(error, { onDismiss: () => { error.value = ''; } });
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
  listActorStateVariables(axis.project, axis.projectionResult, axis.actorId),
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
  const preserveBuffBar = Boolean(isTimelineBuff && editor.selectedBuffBarId);
  if (!editor.selectedIds.includes(id)) {
    editor.setSelection([id], { preserveBuffBar });
  } else if (!preserveBuffBar && editor.selectedBuffBarId) {
    editor.clearBuffBarSelection();
  }
}, { immediate: true });

const onFieldResolver = computed(() => createOnFieldResolver(axis.project));

const projection = computed(() =>
  projectTimelineView(axis.project, axis.projectionResult, editor.customDurations, onFieldResolver.value, {
    showPermanentBuffs: editor.showPermanentBuffs,
  }),
);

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

function batchContext(): TimelineBatchContext {
  return {
    project: axis.project,
    selectedIds: editor.selectedIds.length ? editor.selectedIds : axis.selectedId ? [axis.selectedId] : [],
    lockedLayers: editor.lockedLayers,
    customDurations: editor.customDurations,
    timing: axis.project.timing,
    command: (edit: (draft: Project) => void, cmdOptions?: { skipSpawn?: boolean; skipBuffSpawn?: boolean }) =>
      axis.command(edit, { alreadyExpanded: true, ...cmdOptions }),
    applySelection: (ids: string[], activeId?: string) => {
      editor.setSelection(ids);
      axis.selectedId = activeId ?? ids[0] ?? '';
    },
  };
}

const stateBuffActions = createTimelineEditorStateBuffActions({ session, projection, batchContext });
const recordActions = createTimelineEditorRecordActions({
  session,
  selection: { effectiveProjectTiming, activeActorActionPalette, onFieldActorId, selectedSkillId, hitIndex },
  batchContext,
  deleteSelectedStateOverride: stateBuffActions.deleteSelectedStateOverride,
});
const {
  selectActorSmart, handleQuickAction, handleSelectPaletteAction, handleToggleStance,
  handleRecordDamageChoice, handleRecordStandaloneReaction, handleSelectRecord, handleSelectMany,
  handleClearSelection, isRecordLocked, handleMoveRecord, handleShiftSelection, handleResizeAction,
  deleteActiveSelection, cutActiveSelection, copyActiveSelection, pasteClipboard, cloneActiveSelection,
} = recordActions;
const {
  handleRecordBuffChoice, handleUpdateEnemy, openMonsterEditor, handleParticlePickup, handleEnergyReading,
  handleSelectBuffBar, handleSelectStateItem, handleQuickStateChoice, handleMoveStateOverride,
  handleMoveBuffToActor, handleResizeInterval, handleResizeBuff, handleSaveProjectTiming,
  handleSaveDefaultTiming, handleResetDefaultTiming, loadSavedTeam,
} = stateBuffActions;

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
  onOpenAnalysis: (target, payload) => emit('open-analysis', target, payload),
});

const handleKeydown = createTimelineKeydownHandler({
  session,
  choices: { projection, damageChoices: damageChoicesBundle, buffChoices: buffChoicesBundle },
  transport: { pause, togglePlay, fitScale, ensureCursorVisible: () => canvasRef.value?.ensureCursorVisible() },
  actions: commandActions,
  clearContextMenu: () => { contextMenu.value = null; },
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
      :combo-step="editor.comboStep"
      :action-palette="activeActorActionPalette"
      :quick-damages="damageChoicesBundle.quick"
      :quick-buffs="buffChoicesBundle.quick"
      :quick-states="activeActorStates"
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
      @update-orientation="editor.setOrientation($event)"
      @update-time-unit="editor.setTimeUnit($event)"
      @update-fps="editor.setFps($event)"
      @update-cursor="pause(); editor.setCursor($event)"
      @update-scale="editor.setScale($event)"
      @fit-scale="fitScale"
      @open-settings="editor.openSettings('delay')"
      @toggle-play="togglePlay"
      @add-marker="editor.addOrJumpMarker()"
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
      :markers="editor.markers"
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
      @move-state-override="handleMoveStateOverride"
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
      <div class="empty-team-actions">
        <button type="button" class="ui-action" data-accent="hydro" @click="editor.teamPickerOpen = true">从队伍载入</button>
        <button type="button" class="ui-action soft" @click="emit('navigate-team')">前往队伍</button>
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

    <WorkbenchDialog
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
        <div class="dialog-footer-actions">
          <button v-if="axis.project.enemy" type="button" class="ui-action soft" data-accent="pyro" @click="axis.command(draft => { delete draft.enemy; })">清空目标配置</button>
          <button v-else type="button" class="ui-action" @click="handleUpdateEnemy(defaultEnemy(100))">使用默认目标（Lv.100）</button>
        </div>
      </template>
    </WorkbenchDialog>

    <ContextMenu
      v-if="contextMenu"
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
      :result="axis.projectionResult"
      :active-actor-id="editor.stateOverrideDialogActorId ?? axis.actorId"
      :cursor-ms="editor.stateOverrideDialogStartMs ?? editor.cursorMs"
      @select="(option, insertOptions) => handleQuickStateChoice(option, insertOptions)"
      @close="editor.stateOverrideDialogOpen = false"
    />

    <TimelineTeamPickerDialog
      v-if="editor.teamPickerOpen"
      :has-existing-timeline="axis.project.timeline.length > 0 || (axis.project.buffs?.length ?? 0) > 0 || axis.project.candidate.actors.length > 0"
      @load="loadSavedTeam"
      @navigate-team="emit('navigate-team')"
      @close="editor.teamPickerOpen = false"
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

<style scoped>
.editing-desk {
  display: grid;
  min-width: 0;
}

.empty-team-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 8px;
}

.monster-dialog-body :deep(.library-section.monster) {
  padding: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
}

.monster-dialog-body :deep(.disclosure-heading) {
  display: none;
}

.dialog-footer-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
</style>
