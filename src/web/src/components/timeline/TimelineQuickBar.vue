<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { Project } from '@leyline/schema';
import {
  clampScale,
  cursorInputStep,
  formatCursorInputValue,
  parseCursorInputValue,
  type ActorActionPalette,
  type ActorStateVariableOption,
  type FocusLayerId,
  type PaletteActionChoice,
  type PaletteSlotId,
  type TimelineLayerId,
  type TimelineOrientation,
  type TimelineQuickBuffOption,
  type TimelineQuickDamageOption,
  type TimelineShortcutActionId,
  type TimeUnit,
} from '../../domain/timeline';
import { realElementLabel } from '../../domain/shared/workbench-labels';
import { useLibraryPreferencesStore } from '../../stores/library-preferences';
import ChoiceGroup from '../ui/ChoiceGroup.vue';
import GameIcon from '../ui/GameIcon.vue';
import TimelineQuickInputPalette from './TimelineQuickInputPalette.vue';
import TimelineQuickTransportRow from './TimelineQuickTransportRow.vue';

const props = defineProps<{
  project: Project;
  actorId: string;
  onFieldActorId?: string;
  focusLayer: FocusLayerId;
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
  quickBuffs: readonly TimelineQuickBuffOption[];
  quickStates?: readonly ActorStateVariableOption[];
}>();

const emit = defineEmits<{
  'select-actor': [actorId: string];
  'select-action': [choice: PaletteActionChoice, options?: { holdDurationMs?: number }];
  'toggle-stance': [stanceId: string | null];
  'status-hint': [message: string];
  'record-damage-choice': [option: TimelineQuickDamageOption];
  'open-damage-picker': [];
  'record-buff-choice': [option: TimelineQuickBuffOption];
  'open-buff-picker': [];
  'open-monster-editor': [];
  'record-particle-pickup': [source: string, effect?: string];
  'record-energy': [energy: number];
  'record-state-choice': [option: ActorStateVariableOption];
  'open-state-picker': [];
  'toggle-layer': [layer: TimelineLayerId];
  'focus-layer': [layer: FocusLayerId];
  'toggle-permanent-buffs': [];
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

const preferences = useLibraryPreferencesStore();
const paletteRef = ref<InstanceType<typeof TimelineQuickInputPalette>>();
const timePopOpen = ref(false);
const timePopRef = ref<HTMLElement>();
const fpsDraft = ref(String(props.fps));
watch(() => props.fps, next => { fpsDraft.value = String(next); });

const inputModeOptions: { id: FocusLayerId; label: string }[] = [
  { id: 'action', label: '动作输入' },
  { id: 'damage', label: '伤害输入' },
  { id: 'buffs', label: '增益输入' },
  { id: 'monster', label: '怪物状态' },
  { id: 'energy', label: '充能记录' },
  { id: 'state', label: '角色状态' },
];

const actorShortcutIds: readonly TimelineShortcutActionId[] = ['actor1', 'actor2', 'actor3', 'actor4'];

const cycleModeKey = computed(() => preferences.shortcutKeycap('cycleInputMode'));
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

function handleInputModeChange(event: Event) {
  const select = event.target as HTMLSelectElement;
  emit('focus-layer', select.value as FocusLayerId);
  select.blur();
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
  closeOverlays: () => paletteRef.value?.closeOverlays(),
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
      @fit-scale="emit('fit-scale')"
      @open-settings="emit('open-settings')"
    />

    <div class="deck-row deck-row-meta">
      <div class="meta-left">
        <div class="mode-select-wrap" :title="`当前输入模式${cycleModeKey ? `\n按 ${cycleModeKey} 键在动作 / 伤害 / 增益间循环切换` : ''}`">
          <select
            class="mode-select"
            aria-label="当前快捷输入模式"
            :value="focusLayer"
            @change="handleInputModeChange"
          >
            <option v-for="opt in inputModeOptions" :key="opt.id" :value="opt.id">
              {{ opt.label }}
            </option>
          </select>
          <span v-if="cycleModeKey" class="mode-key-slot" aria-hidden="true">
            <kbd class="axis-kbd" data-ui-badge="normal">{{ cycleModeKey }}</kbd>
          </span>
        </div>

        <span class="deck-sep" aria-hidden="true"></span>

        <div v-if="project.candidate.actors.length" class="squad-strip" role="group" aria-label="时间轴队员">
          <button
            v-for="(actor, index) in project.candidate.actors"
            :key="actor.id"
            type="button"
            class="avatar-tile"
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
            <kbd v-if="actorShortcut(index)" class="axis-kbd squad-num" data-ui-badge="mini">{{ actorShortcut(index) }}</kbd>
            <span v-if="onFieldActorId === actor.id" class="onfield-dot" aria-hidden="true"></span>
            <span class="axis-sr-only">{{ actor.name ?? actor.build?.character.identity.name ?? `队员${index + 1}` }}</span>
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
          tone="anemo"
          :model-value="orientation"
          :options="[{ value: 'horizontal', label: '横排' }, { value: 'vertical', label: '竖排' }]"
          @update:model-value="emit('update-orientation', $event as TimelineOrientation)"
        />

        <div class="zoom-cluster" role="group" aria-label="时间轴缩放控制">
          <button
            type="button"
            class="ui-action soft zoom-btn"
            data-size="md"
            aria-label="缩小时间轴"
            :title="`缩小时间轴${zoomOutKey ? ` (${zoomOutKey})` : ''}`"
            @click="emit('update-scale', clampScale(scale * 0.85))"
          >
            <span>−</span>
            <kbd v-if="zoomOutKey && zoomOutKey !== '-'" class="axis-kbd" data-ui-badge="normal">{{ zoomOutKey }}</kbd>
          </button>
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
          <button
            type="button"
            class="ui-action soft zoom-btn"
            data-size="md"
            aria-label="放大时间轴"
            :title="`放大时间轴${zoomInKey ? ` (${zoomInKey})` : ''}`"
            @click="emit('update-scale', clampScale(scale * 1.18))"
          >
            <span>+</span>
            <kbd v-if="zoomInKey && zoomInKey !== '+'" class="axis-kbd" data-ui-badge="normal">{{ zoomInKey }}</kbd>
          </button>
        </div>

        <button
          type="button"
          class="ui-action play-btn"
          data-size="md"
          :data-accent="playing ? 'pyro' : 'anemo'"
          :aria-pressed="playing"
          :aria-label="playing ? '暂停播放头' : '播放时间轴'"
          :title="`${playing ? '暂停播放头' : '播放时间轴'}${playKey ? ` (${playKey})` : ''}`"
          @click="emit('toggle-play')"
        >
          <svg v-if="playing" viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="5" width="4" height="14" /><rect x="14" y="5" width="4" height="14" /></svg>
          <svg v-else viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5v14l12-7Z" /></svg>
        </button>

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
              tone="hydro"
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

<style scoped>
.studio-deck,
.studio-deck *,
.studio-deck *::before,
.studio-deck *::after {
  box-sizing: border-box;
}

.studio-deck {
  display: grid;
  border-bottom: 1px solid var(--line);
  background: var(--surface-subtle);
  min-width: 0;
  font-size: var(--font-timeline-compact);
}

.studio-deck :deep(.ui-action) {
  font-size: var(--font-timeline-compact);
  line-height: 1;
}

.studio-deck :deep(.choice-group button) {
  font-size: var(--font-timeline-compact);
}

.deck-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 5px;
  padding: 5px 8px;
  min-width: 0;
}

.deck-row-meta {
  justify-content: space-between;
  border-bottom: 1px solid color-mix(in srgb, var(--line) 65%, transparent);
  background: var(--surface-subtle);
}

.meta-left,
.meta-right,
.squad-strip,
.zoom-cluster,
.roster-empty {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  min-width: 0;
}

.meta-right {
  margin-left: auto;
  gap: 5px;
}

.deck-sep {
  width: 1px;
  height: 20px;
  background: var(--line);
  flex-shrink: 0;
}

.orient-choice :deep(button) {
  padding: 0 6px;
}

.studio-deck .zoom-btn {
  min-width: 26px;
  padding: 0 5px;
  gap: 3px;
}

.studio-deck .play-btn {
  width: var(--control-height-md);
  min-width: var(--control-height-md);
  padding: 0;
}

.play-btn svg {
  width: 14px;
  height: 14px;
  fill: currentColor;
  stroke: none;
  flex-shrink: 0;
}

.mode-select-wrap {
  display: inline-flex;
  align-items: stretch;
  height: var(--control-height-md);
  border: 1px solid var(--element-anemo-primary);
  border-radius: var(--control-radius);
  background: var(--element-anemo-light);
  overflow: hidden;
}

.studio-deck select.mode-select {
  height: 100%;
  min-height: 0;
  width: auto;
  min-width: 90px;
  padding: 0 20px 0 8px;
  border: 0;
  border-radius: 0;
  background: transparent;
  color: var(--element-anemo-deep);
  font-size: var(--font-timeline-compact);
  font-weight: 700;
  line-height: normal;
  cursor: pointer;
}

.mode-key-slot {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0 4px;
  border-left: 1px solid color-mix(in srgb, var(--element-anemo-primary) 45%, transparent);
  color: var(--element-anemo-deep);
  pointer-events: none;
}

.avatar-tile {
  --button-hover-border: var(--el-primary);
  position: relative;
  width: 32px;
  height: 32px;
  min-height: 32px;
  padding: 0;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface-raised);
  display: grid;
  place-items: center;
  overflow: visible;
  cursor: pointer;
}

.avatar-tile:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 2px;
}

.avatar-tile[aria-pressed='true'] {
  background: var(--el-light);
  border-color: var(--el-primary);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--el-primary) 30%, transparent);
}

.squad-num {
  position: absolute;
  top: -5px;
  left: -5px;
  min-width: 15px;
  height: 15px;
  padding: 0 3px;
  pointer-events: none;
}

.onfield-dot {
  position: absolute;
  right: -3px;
  bottom: -3px;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--element-anemo-primary);
  border: 2px solid var(--surface-raised);
  pointer-events: none;
}

.studio-deck input.zoom-slider {
  width: 76px;
  height: 20px;
  min-height: 0;
  padding: 0;
  border: 0;
  background: transparent;
  accent-color: var(--element-anemo-deep);
  cursor: pointer;
}

.timecode-anchor {
  position: relative;
}

.timecode-box {
  display: inline-flex;
  align-items: stretch;
  height: var(--control-height-md);
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface-raised);
  overflow: hidden;
}

input.cursor-input {
  width: 58px;
  height: 100%;
  min-height: 0;
  padding: 0 5px;
  border: 0;
  border-radius: 0;
  background: transparent;
  color: var(--ink);
  font-size: var(--font-timeline-compact);
  font-weight: 700;
  line-height: normal;
  text-align: right;
  font-variant-numeric: tabular-nums;
}

input.cursor-input:focus {
  outline: none;
  background: var(--element-hydro-light);
}

.timecode-unit-btn {
  --button-hover-border: var(--line);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 100%;
  min-height: 0;
  padding: 0 7px;
  border: 0;
  border-left: 1px solid var(--line);
  border-radius: 0;
  background: var(--surface-subtle);
  color: var(--element-hydro-deep);
  font-size: var(--font-timeline-compact);
  font-weight: 700;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
}

.timecode-unit-btn:hover {
  background: var(--element-hydro-light);
}

.timecode-popover {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  z-index: 40;
  width: 224px;
  padding: 10px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--surface-raised);
  box-shadow: 0 10px 26px color-mix(in srgb, var(--ink) 16%, transparent);
  display: grid;
  gap: 10px;
}

.pop-field {
  display: grid;
  gap: 5px;
  font-size: var(--font-timeline-compact);
  color: var(--muted);
}

.strip-hint {
  color: var(--muted);
  font-size: var(--font-timeline-compact);
  line-height: 1.2;
}

@media (max-width: 700px) {
  .deck-row {
    padding: 6px 8px;
  }

  .meta-right {
    margin-left: 0;
  }

  .timecode-popover {
    right: auto;
    left: 0;
  }
}
</style>
