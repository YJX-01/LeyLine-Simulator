<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { Project } from '@leyline/schema';
import type {
  ActorStateVariableOption,
  TimelineQuickDamageOption,
} from '../domain';
import {
  clampScale,
  cursorInputStep,
  formatCursorInputValue,
  formatShortcutKeycap,
  parseCursorInputValue,
  type ActorActionPalette,
  type FocusLayerId,
  type PaletteActionChoice,
  type PaletteSlotId,
  type TimelineLayerId,
  type TimelineOrientation,
  type TimelineShortcutActionId,
  type TimeUnit,
} from '../../../entities/project/timeline';
import type { QuickBuffOption } from '../../../entities/combat';
import { realElementLabel } from '../../../shared/lib/workbench-labels';
import { useTimelinePreferencesStore } from '../../../entities/project/stores/timeline-preferences';
import ChoiceGroup from '../../../shared/workbench/ChoiceGroup.vue';
import GameIcon from '../../../shared/game/GameIcon.vue';
import UiBadge from '../../../shared/ui/UiBadge.vue';
import UiButton from '../../../shared/ui/UiButton.vue';
import TimelineInputModePicker from './TimelineInputModePicker.vue';
import TimelineQuickInputPalette from './TimelineQuickInputPalette.vue';
import TimelineQuickTransportRow from './TimelineQuickTransportRow.vue';

const props = defineProps<{
  project: Project;
  actorId: string;
  onFieldActorId?: string;
  focusLayer: FocusLayerId;
  cycleInputModes: readonly FocusLayerId[];
  focusGlobalBuffs?: boolean;
  visibleLayers: Record<TimelineLayerId, boolean>;
  showPermanentBuffs: boolean;
  orientation: TimelineOrientation;
  timeUnit: TimeUnit;
  fps: number;
  cursorMs: number;
  scale: number;
  playing: boolean;
  comboStep: number;
  actionPalette?: ActorActionPalette | null;
  quickDamages: readonly TimelineQuickDamageOption[];
  quickBuffs: readonly QuickBuffOption[];
  quickStates?: readonly ActorStateVariableOption[];
}>();

const emit = defineEmits<{
  'select-actor': [actorId: string];
  'select-action': [choice: PaletteActionChoice, options?: { holdDurationMs?: number }];
  'toggle-stance': [stanceId: string | null];
  'status-hint': [message: string];
  'record-damage-choice': [option: TimelineQuickDamageOption];
  'open-damage-picker': [];
  'record-buff-choice': [option: QuickBuffOption];
  'open-buff-picker': [];
  'open-monster-editor': [];
  'record-particle-pickup': [source: string, effect?: string];
  'record-energy': [energy: number];
  'record-state-choice': [option: ActorStateVariableOption];
  'open-state-picker': [];
  'toggle-layer': [layer: TimelineLayerId];
  'focus-layer': [layer: FocusLayerId];
  'toggle-cycle-mode': [layer: FocusLayerId];
  'toggle-permanent-buffs': [];
  'open-repeat': [];
  'open-snippets': [];
  'update-orientation': [orientation: TimelineOrientation];
  'update-time-unit': [unit: TimeUnit];
  'update-fps': [fps: number];
  'update-cursor': [ms: number];
  'update-scale': [scale: number];
  'fit-scale': [];
  'open-settings': [];
  'toggle-play': [];
  'add-marker': [];
  'open-team-picker': [];
}>();

const preferences = useTimelinePreferencesStore();
const modePickerRef = ref<InstanceType<typeof TimelineInputModePicker>>();
const paletteRef = ref<InstanceType<typeof TimelineQuickInputPalette>>();
const timePopOpen = ref(false);
const timePopRef = ref<HTMLElement>();
const fpsDraft = ref(String(props.fps));
watch(() => props.fps, next => { fpsDraft.value = String(next); });

const actorShortcutIds: readonly TimelineShortcutActionId[] = ['actor1', 'actor2', 'actor3', 'actor4'];

const cycleModeKey = computed(() => preferences.shortcutKeycap('cycleInputMode'));
const cycleModeKeyLabel = computed(() =>
  preferences.timelineShortcuts.enabled
    ? formatShortcutKeycap(preferences.timelineShortcuts.bindings.cycleInputMode ?? '')
    : '',
);
const zoomOutKey = computed(() => preferences.shortcutKeycap('zoomOut'));
const zoomInKey = computed(() => preferences.shortcutKeycap('zoomIn'));
const playKey = computed(() => preferences.shortcutKeycap('playPause'));

const formattedCursorInput = computed(() => formatCursorInputValue(props.cursorMs, props.timeUnit, props.fps));
const cursorStep = computed(() => cursorInputStep(props.timeUnit));
const unitLabel = computed(() => {
  if (props.timeUnit === 'ms') return '毫秒';
  if (props.timeUnit === 'frame') return `${props.fps}帧`;
  return '秒';
});

const showQuickInputs = computed(() =>
  props.focusLayer === 'monster'
  || (props.project.candidate.actors.length > 0 && (props.focusLayer !== 'action' || Boolean(props.actionPalette))),
);

const cursorInputTitle = computed(() => {
  const unitText = props.timeUnit === 'ms' ? '毫秒 (ms)' : props.timeUnit === 'frame' ? `帧 (${props.fps} FPS)` : '秒 (s)';
  return `播放头当前时刻\n当前单位：${unitText}\n输入数值后按回车跳转`;
});

function actorShortcut(index: number): string {
  const actionId = actorShortcutIds[index];
  return actionId ? preferences.shortcutKeycap(actionId) : '';
}

function actorTitle(actor: Project['candidate']['actors'][number], index: number): string {
  const name = actor.name ?? actor.build?.character.identity.name ?? `队员${index + 1}`;
  const element = actor.build?.character.identity.element ?? actor.element;
  const elText = element ? realElementLabel(element) : '';
  const fieldText = props.onFieldActorId === actor.id ? '当前站场' : '按下技能键自动补切人';
  const key = actorShortcut(index);
  return `${name}${elText ? ` (${elText})` : ''}${key ? `\n快捷键 ${key}` : ''}\n${fieldText}`;
}

function handleScaleInput(event: Event) {
  const val = Number((event.target as HTMLInputElement).value);
  if (Number.isFinite(val)) emit('update-scale', val);
}

function releaseSliderFocus(event: PointerEvent) {
  (event.target as HTMLInputElement | null)?.blur();
}

function handleCursorInput(event: Event) {
  const input = event.target as HTMLInputElement;
  const raw = Number(input.value);
  if (!Number.isFinite(raw) || raw < 0) {
    input.value = formattedCursorInput.value;
    return;
  }
  emit('update-cursor', parseCursorInputValue(raw, props.timeUnit, props.fps));
}

function commitCursorInput(event: KeyboardEvent) {
  handleCursorInput(event);
  (event.target as HTMLInputElement).blur();
}

function resetCursorInput(event: KeyboardEvent) {
  const input = event.target as HTMLInputElement;
  input.value = formattedCursorInput.value;
  input.blur();
}

function handleFpsChange(event: Event) {
  const raw = (event.target as HTMLInputElement).value;
  fpsDraft.value = raw;
  const val = Number(raw);
  if (Number.isFinite(val) && val >= 1) emit('update-fps', val);
}

function onDocClick(event: MouseEvent) {
  if (timePopOpen.value && timePopRef.value && !timePopRef.value.contains(event.target as Node)) {
    timePopOpen.value = false;
  }
}

function onDocKeydown(event: KeyboardEvent) {
  if (timePopOpen.value && event.key === 'Escape') {
    timePopOpen.value = false;
    event.preventDefault();
    event.stopPropagation();
  }
}

onMounted(() => {
  document.addEventListener('pointerdown', onDocClick, true);
  document.addEventListener('keydown', onDocKeydown, true);
});
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocClick, true);
  document.removeEventListener('keydown', onDocKeydown, true);
});

defineExpose({
  triggerSlotByShortcut: (slotId: PaletteSlotId) => paletteRef.value?.triggerSlotByShortcut(slotId) ?? false,
  closeOverlays: () => {
    modePickerRef.value?.close();
    paletteRef.value?.closeOverlays();
  },
});
</script>

<template>
  <section class="studio-deck" aria-label="快捷输入与视图控制">
    <TimelineQuickTransportRow
      :focus-layer="focusLayer"
      :visible-layers="visibleLayers"
      :show-permanent-buffs="showPermanentBuffs"
      @toggle-layer="emit('toggle-layer', $event)"
      @add-marker="emit('add-marker')"
      @toggle-permanent-buffs="emit('toggle-permanent-buffs')"
      @open-repeat="emit('open-repeat')"
      @open-snippets="emit('open-snippets')"
      @fit-scale="emit('fit-scale')"
      @open-settings="emit('open-settings')"
    />

    <div class="deck-row deck-row-meta">
      <div class="meta-left">
        <TimelineInputModePicker
          ref="modePickerRef"
          :focus-layer="focusLayer"
          :cycle-modes="cycleInputModes"
          :cycle-key="cycleModeKey"
          :cycle-key-label="cycleModeKeyLabel"
          @select-mode="emit('focus-layer', $event)"
          @toggle-cycle="emit('toggle-cycle-mode', $event)"
        />

        <span class="deck-sep" aria-hidden="true"></span>

        <div v-if="project.candidate.actors.length" class="squad-strip" role="group" aria-label="时间轴队员">
          <button
            v-for="(actor, index) in project.candidate.actors"
            :key="actor.id"
            type="button"
            class="avatar-tile"
            data-testid="timeline-avatar-tile"
            :data-element="actor.build?.character.identity.element ?? actor.element ?? 'anemo'"
            :aria-pressed="!(focusLayer === 'buffs' && focusGlobalBuffs) && actorId === actor.id"
            :title="actorTitle(actor, index)"
            @click="emit('select-actor', actor.id)"
          >
            <GameIcon
              kind="characters"
              :id="actor.build?.character.id"
              :name="actor.name"
              :size="28"
            />
            <UiBadge v-if="actorShortcut(index)" variant="kbd" size="sm" class="squad-num">{{ actorShortcut(index) }}</UiBadge>
            <span v-if="onFieldActorId === actor.id" class="onfield-dot" aria-hidden="true"></span>
            <span class="sr-only">{{ actor.name ?? actor.build?.character.identity.name ?? `队员${index + 1}` }}</span>
          </button>
        </div>
        <div v-else class="roster-empty">
          <span class="strip-hint">空队伍</span>
        </div>
      </div>

      <div class="meta-right">
        <ChoiceGroup
          joined
          small
          class="orient-choice"
          label="排版方向切换"
          tone="primary"
          :model-value="orientation"
          :options="[{ value: 'horizontal', label: '横排' }, { value: 'vertical', label: '竖排' }]"
          @update:model-value="emit('update-orientation', $event as TimelineOrientation)"
        />

        <div class="zoom-cluster" role="group" aria-label="时间轴缩放控制">
          <UiButton
            variant="soft"
            size="md"
            class="zoom-btn"
            aria-label="缩小时间轴"
            :title="`缩小时间轴${zoomOutKey ? ` (${zoomOutKey})` : ''}`"
            @click="emit('update-scale', clampScale(scale * 0.85))"
          >
            <span>−</span>
            <UiBadge v-if="zoomOutKey && zoomOutKey !== '-'" variant="kbd">{{ zoomOutKey }}</UiBadge>
          </UiButton>
          <input
            class="zoom-slider"
            type="range"
            min="24"
            max="240"
            aria-label="时间轴缩放"
            :value="scale"
            @input="handleScaleInput"
            @pointerup="releaseSliderFocus"
            @pointercancel="releaseSliderFocus"
          >
          <UiButton
            variant="soft"
            size="md"
            class="zoom-btn"
            aria-label="放大时间轴"
            :title="`放大时间轴${zoomInKey ? ` (${zoomInKey})` : ''}`"
            @click="emit('update-scale', clampScale(scale * 1.18))"
          >
            <span>+</span>
            <UiBadge v-if="zoomInKey && zoomInKey !== '+'" variant="kbd">{{ zoomInKey }}</UiBadge>
          </UiButton>
        </div>

        <UiButton
          size="md"
          class="play-btn"
          :tone="playing ? 'danger' : 'primary'"
          :pressed="playing"
          :aria-label="playing ? '暂停播放头' : '播放时间轴'"
          :title="`${playing ? '暂停播放头' : '播放时间轴'}${playKey ? ` (${playKey})` : ''}`"
          @click="emit('toggle-play')"
        >
          <svg v-if="playing" viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="5" width="4" height="14" /><rect x="14" y="5" width="4" height="14" /></svg>
          <svg v-else viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5v14l12-7Z" /></svg>
        </UiButton>

        <div ref="timePopRef" class="timecode-anchor">
          <div class="timecode-box">
            <input
              class="cursor-input"
              type="number"
              min="0"
              :step="cursorStep"
              aria-label="标注光标时间"
              :title="cursorInputTitle"
              :value="formattedCursorInput"
              @change="handleCursorInput"
              @keydown.enter.prevent="commitCursorInput"
              @keydown.esc.stop.prevent="resetCursorInput"
            >
            <button
              type="button"
              class="timecode-unit-btn"
              aria-label="时间刻度与帧率设置"
              :aria-expanded="timePopOpen"
              :title="`计时单位与帧率\n当前：${unitLabel}（${fps} FPS）`"
              @click="timePopOpen = !timePopOpen"
            >
              <span>{{ unitLabel }}</span>
            </button>
          </div>

          <div v-if="timePopOpen" class="timecode-popover" role="region" aria-label="时间刻度与帧率">
            <ChoiceGroup
              joined
              small
              label="时间刻度单位"
              tone="info"
              :model-value="timeUnit"
              :options="[{ value: 's', label: '秒' }, { value: 'ms', label: '毫秒' }, { value: 'frame', label: '帧' }]"
              @update:model-value="emit('update-time-unit', $event as TimeUnit)"
            />
            <label class="pop-field">
              <span>帧率（1 ~ 1000 FPS）</span>
              <input
                v-model="fpsDraft"
                class="axis-compact-input"
                type="number"
                min="1"
                max="1000"
                step="1"
                aria-label="自定义帧率"
                @change="handleFpsChange"
                @keydown.enter="handleFpsChange"
              >
            </label>
          </div>
        </div>
      </div>
    </div>

    <TimelineQuickInputPalette
      v-if="showQuickInputs"
      ref="paletteRef"
      :project="project"
      :focus-layer="focusLayer"
      :focus-global-buffs="focusGlobalBuffs"
      :cursor-ms="cursorMs"
      :combo-step="comboStep"
      :time-unit="timeUnit"
      :fps="fps"
      :action-palette="actionPalette"
      :quick-damages="quickDamages"
      :quick-buffs="quickBuffs"
      :quick-states="quickStates"
      @select-action="(choice, opts) => emit('select-action', choice, opts)"
      @toggle-stance="emit('toggle-stance', $event)"
      @status-hint="emit('status-hint', $event)"
      @record-damage-choice="emit('record-damage-choice', $event)"
      @open-damage-picker="emit('open-damage-picker')"
      @record-buff-choice="emit('record-buff-choice', $event)"
      @open-buff-picker="emit('open-buff-picker')"
      @open-monster-editor="emit('open-monster-editor')"
      @record-particle-pickup="(source, effect) => emit('record-particle-pickup', source, effect)"
      @record-energy="emit('record-energy', $event)"
      @record-state-choice="emit('record-state-choice', $event)"
      @open-state-picker="emit('open-state-picker')"
    />
  </section>
</template>
