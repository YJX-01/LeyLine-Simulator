<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { DEFAULT_PROJECT_TIMING, type ProjectTimingSettings } from '@leyline/schema';
import { useTimelineEditorActions } from '../../composables/use-timeline-editor-actions';
import { useTimelineEditorCommands } from '../../composables/use-timeline-editor-commands';
import { defaultEnemy } from '../../domain/workbench/axis-input';
import {
  buildTimelineBuffChoices,
  buildTimelineDamageChoices,
  createOnFieldResolver,
  projectTimelineView,
} from '../../domain/timeline';
import { useAxisEditorStore } from '../../stores/axis-editor';
import { useAxisWorkspaceStore } from '../../stores/axis-workspace';
import { useLibraryPreferencesStore } from '../../stores/library-preferences';
import CalculatorDamagePicker from '../../components/calculator/CalculatorDamagePicker.vue';
import CalculatorEnemySettings from '../../components/calculator/CalculatorEnemySettings.vue';
import ContextMenu from '../../components/ui/ContextMenu.vue';
import WorkbenchDialog from '../../components/ui/WorkbenchDialog.vue';
import TimelineBuffPickerDialog from '../../components/timeline/TimelineBuffPickerDialog.vue';
import TimelineCanvas from '../../components/timeline/TimelineCanvas.vue';
import TimelineObservationDrawer from '../../components/timeline/TimelineObservationDrawer.vue';
import TimelineQuickBar from '../../components/timeline/TimelineQuickBar.vue';
import TimelineShortcutsDialog from '../../components/timeline/TimelineShortcutsDialog.vue';
import TimelineTeamPickerDialog from '../../components/timeline/TimelineTeamPickerDialog.vue';
import TimelineTimingDialog from '../../components/timeline/TimelineTimingDialog.vue';

const emit = defineEmits<{
  'navigate-team': [];
}>();

const axis = useAxisWorkspaceStore();
const editor = useAxisEditorStore();
const preferences = useLibraryPreferencesStore();
const canvasRef = ref<InstanceType<typeof TimelineCanvas>>();

const effectiveProjectTiming = computed<ProjectTimingSettings>(() =>
  axis.project.timing ?? DEFAULT_PROJECT_TIMING,
);

const selectedSkillId = ref('');
const hitIndex = ref(0);
const error = ref('');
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

const damageChoicesBundle = computed(() => buildTimelineDamageChoices(axis.project, axis.actorId));
const buffChoicesBundle = computed(() => buildTimelineBuffChoices(axis.project, axis.actorId));

watch(() => axis.project.id, id => {
  editor.syncProject(id, { resetCursor: true });
});

watch(() => axis.selectedId, id => {
  if (!id) {
    if (editor.selectedIds.length <= 1 && !editor.selectedBuffBarId) editor.setSelection([]);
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
  projectTimelineView(axis.project, axis.result, editor.customDurations, onFieldResolver.value),
);

const onFieldActorId = computed(() => onFieldResolver.value.resolveAt(editor.cursorMs).actorId);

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

const {
  selectActorSmart,
  handleQuickAction,
  handleRecordDamageChoice,
  handleRecordStandaloneReaction,
  handleRecordBuffChoice,
  handleUpdateEnemy,
  openMonsterEditor,
  handleParticlePickup,
  handleEnergyReading,
  handleSelectRecord,
  handleSelectBuffBar,
  handleSelectMany,
  handleClearSelection,
  isRecordLocked,
  handleMoveRecord,
  handleShiftSelection,
  handleResizeInterval,
  deleteActiveSelection,
  cutActiveSelection,
  copyActiveSelection,
  pasteClipboard,
  cloneActiveSelection,
  handleExpandActions,
  handleSaveProjectTiming,
  handleSaveDefaultTiming,
  handleResetDefaultTiming,
  loadSavedTeam,
} = useTimelineEditorActions({
  axis,
  editor,
  preferences,
  effectiveProjectTiming,
  projection,
  onFieldActorId,
  selectedSkillId,
  hitIndex,
  error,
  statusHint,
});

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

const {
  contextMenu,
  openRecordContextMenu,
  openBuffContextMenu,
  openLaneContextMenu,
  openRulerContextMenu,
  handleContextMenuSelect,
} = useTimelineEditorCommands({
  axis,
  editor,
  projection,
  damageChoicesBundle,
  buffChoicesBundle,
  error,
  statusHint,
  pause,
  togglePlay,
  fitScale,
  locateRecord,
  selectActorSmart,
  handleQuickAction,
  handleRecordDamageChoice,
  handleRecordBuffChoice,
  handleSelectBuffBar,
  handleClearSelection,
  isRecordLocked,
  handleMoveRecord,
  deleteActiveSelection,
  cutActiveSelection,
  copyActiveSelection,
  pasteClipboard,
  cloneActiveSelection,
});
</script>

<template>
  <section class="editing-desk" aria-label="剪辑式时间轴编辑">
    <TimelineQuickBar
      :project="axis.project"
      :actor-id="axis.actorId"
      :on-field-actor-id="onFieldActorId"
      :focus-layer="editor.focusLayer"
      :visible-layers="editor.visibleLayers"
      :snap-enabled="editor.snapEnabled"
      :orientation="editor.orientation"
      :time-unit="editor.timeUnit"
      :fps="editor.fps"
      :cursor-ms="editor.cursorMs"
      :scale="editor.scale"
      :playing="playing"
      :combo-step="editor.comboStep"
      :quick-damages="damageChoicesBundle.quick"
      :quick-buffs="buffChoicesBundle.quick"
      :changes="axis.result.combatChanges"
      :timing-mode="effectiveProjectTiming.mode"
      @select-actor="selectActorSmart"
      @quick-action="handleQuickAction"
      @expand-actions="handleExpandActions"
      @open-timing="editor.timingDialogOpen = true"
      @record-damage-choice="handleRecordDamageChoice($event.choice)"
      @open-damage-picker="editor.damagePickerOpen = true"
      @record-buff-choice="handleRecordBuffChoice"
      @open-buff-picker="editor.buffPickerOpen = true"
      @open-monster-editor="openMonsterEditor"
      @record-particle-pickup="handleParticlePickup"
      @record-energy="handleEnergyReading"
      @open-observation="editor.openObservations($event)"
      @toggle-layer="editor.toggleLayerChip($event)"
      @focus-layer="editor.setFocusLayer($event)"
      @toggle-snap="editor.setSnapEnabled(!editor.snapEnabled)"
      @update-orientation="editor.setOrientation($event)"
      @update-time-unit="editor.setTimeUnit($event)"
      @update-fps="editor.setFps($event)"
      @update-cursor="pause(); editor.setCursor($event)"
      @update-scale="editor.setScale($event)"
      @fit-scale="fitScale"
      @open-shortcuts="editor.shortcutsOpen = true"
      @toggle-play="togglePlay"
      @add-marker="editor.addOrJumpMarker()"
      @open-team-picker="editor.teamPickerOpen = true"
    />

    <p v-if="error" class="desk-alert" role="alert">{{ error }}</p>

    <TimelineCanvas
      v-if="axis.project.candidate.actors.length"
      ref="canvasRef"
      :project="axis.project"
      :projection="projection"
      :orientation="editor.orientation"
      :dock-collapsed="editor.dockCollapsed"
      :focus-layer="editor.focusLayer"
      :visible-layers="editor.visibleLayers"
      :locked-layers="editor.lockedLayers"
      :collapsed-actors="editor.collapsedActors"
      :selected-ids="editor.selectedIds"
      :selected-buff-bar-id="editor.selectedBuffBarId"
      :markers="editor.markers"
      :cursor-ms="editor.cursorMs"
      :scale="editor.scale"
      :time-unit="editor.timeUnit"
      :fps="editor.fps"
      :snap-enabled="editor.snapEnabled"
      @seek="pause(); editor.setCursor($event)"
      @select-record="handleSelectRecord"
      @select-buff="handleSelectBuffBar"
      @select-many="handleSelectMany"
      @clear-selection="handleClearSelection"
      @move-record="handleMoveRecord"
      @shift-selection="handleShiftSelection"
      @resize-interval="handleResizeInterval"
      @toggle-collapse="editor.toggleActorCollapse($event)"
      @toggle-lock="editor.toggleLayerLock($event)"
      @focus-layer="editor.setFocusLayer($event)"
      @open-monster-editor="openMonsterEditor"
      @zoom-scale="editor.setScale($event)"
      @context-record="openRecordContextMenu"
      @context-buff="openBuffContextMenu"
      @context-lane="openLaneContextMenu"
      @context-ruler="openRulerContextMenu"
    />
    <div v-else class="empty-team-stage">
      <p>载入一支队伍后即可开始多轨排轴</p>
      <div class="empty-team-actions">
        <button type="button" class="ui-action" data-accent="hydro" @click="editor.teamPickerOpen = true">从队伍载入</button>
        <button type="button" class="ui-action soft" @click="emit('navigate-team')">前往队伍</button>
      </div>
    </div>

    <CalculatorDamagePicker
      v-if="editor.damagePickerOpen"
      :choices="damageChoicesBundle.all"
      :group-settings="axis.actor?.build?.character.metadata.calculator?.groups"
      :reaction-rules="axis.project.reactionRules"
      @select="handleRecordDamageChoice($event)"
      @reaction="handleRecordStandaloneReaction($event)"
      @close="editor.damagePickerOpen = false"
    />

    <TimelineBuffPickerDialog
      v-if="editor.buffPickerOpen"
      :choices="buffChoicesBundle.all"
      :active-actor-id="axis.actorId"
      :cursor-ms="editor.cursorMs"
      @select="handleRecordBuffChoice"
      @close="editor.buffPickerOpen = false"
    />

    <WorkbenchDialog
      v-if="editor.monsterEditorOpen"
      title="怪物状态与元素抗性"
      @close="editor.monsterEditorOpen = false"
    >
      <CalculatorEnemySettings
        v-if="axis.project.enemy"
        :enemy="axis.project.enemy"
        @change="handleUpdateEnemy"
      />
      <button v-if="axis.project.enemy" type="button" class="ui-action soft" data-size="md" @click="axis.command(draft => { delete draft.enemy; })">清空目标配置</button>
      <button v-else type="button" class="ui-action" data-size="md" @click="handleUpdateEnemy(defaultEnemy(100))">使用默认目标（Lv.100）</button>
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

    <TimelineObservationDrawer
      v-if="editor.observationDrawerOpen"
      :tab="editor.observationTab"
      :cursor-ms="editor.cursorMs"
      :selected-skill-id="selectedSkillId"
      :hit-index="hitIndex"
      @update:tab="editor.observationTab = $event"
      @close="editor.observationDrawerOpen = false"
    />

    <TimelineTeamPickerDialog
      v-if="editor.teamPickerOpen"
      :has-existing-timeline="axis.project.timeline.length > 0 || (axis.project.buffs?.length ?? 0) > 0 || axis.project.candidate.actors.length > 0"
      @load="loadSavedTeam"
      @navigate-team="emit('navigate-team')"
      @close="editor.teamPickerOpen = false"
    />

    <TimelineShortcutsDialog
      v-if="editor.shortcutsOpen"
      @close="editor.shortcutsOpen = false"
    />

    <TimelineTimingDialog
      v-if="editor.timingDialogOpen"
      :project-timing="effectiveProjectTiming"
      :local-default-timing="preferences.timelineTiming"
      :has-project-timing="Boolean(axis.project.timing)"
      @save-project="handleSaveProjectTiming"
      @save-default="handleSaveDefaultTiming"
      @reset-default="handleResetDefaultTiming"
      @close="editor.timingDialogOpen = false"
    />
  </section>
</template>

<style scoped>
.editing-desk {
  display: grid;
  min-width: 0;
}

.desk-alert {
  padding: 5px 12px;
  border-bottom: 1px solid var(--line);
  background: var(--element-pyro-light);
  color: var(--element-pyro-deep);
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

.empty-team-stage {
  display: grid;
  place-items: center;
  gap: 12px;
  padding: 40px 16px;
  color: var(--muted);
  text-align: center;
}

.empty-team-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 8px;
}
</style>
