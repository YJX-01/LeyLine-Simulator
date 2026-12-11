<script setup lang="ts">
import { computed } from 'vue';
import type { Project } from '@leyline/schema';
import {
  clampScale,
  type FocusLayerId,
  type QuickActionKind,
  type TimelineLayerId,
  type TimelineOrientation,
  type TimelineQuickBuffOption,
  type TimelineQuickDamageOption,
  type TimelineShortcutActionId,
  type TimeUnit,
} from '../../domain/timeline';
import { realElementLabel } from '../../domain/shared/workbench-labels';
import { useLibraryPreferencesStore } from '../../stores/library-preferences';
import GameIcon from '../ui/GameIcon.vue';
import TimelineQuickInputPalette from './TimelineQuickInputPalette.vue';
import TimelineQuickTransportRow from './TimelineQuickTransportRow.vue';

const props = defineProps<{
  project: Project;
  actorId: string;
  onFieldActorId?: string;
  focusLayer: FocusLayerId;
  visibleLayers: Record<TimelineLayerId, boolean>;
  showPermanentBuffs: boolean;
  orientation: TimelineOrientation;
  timeUnit: TimeUnit;
  fps: number;
  cursorMs: number;
  scale: number;
  playing: boolean;
  comboStep: number;
  quickDamages: readonly TimelineQuickDamageOption[];
  quickBuffs: readonly TimelineQuickBuffOption[];
  timingMode?: 'optimal' | 'practical';
}>();

const emit = defineEmits<{
  'select-actor': [actorId: string];
  'quick-action': [kind: QuickActionKind];
  'expand-actions': [];
  'open-timing': [];
  'record-damage-choice': [option: TimelineQuickDamageOption];
  'open-damage-picker': [];
  'record-buff-choice': [option: TimelineQuickBuffOption];
  'open-buff-picker': [];
  'open-monster-editor': [];
  'record-particle-pickup': [source: string, effect?: string];
  'record-energy': [energy: number];
  'open-observation': [tab: 'combat' | 'aura' | 'reaction' | 'scene' | 'interval' | 'advanced'];
  'toggle-layer': [layer: TimelineLayerId];
  'focus-layer': [layer: FocusLayerId];
  'toggle-permanent-buffs': [];
  'update-orientation': [orientation: TimelineOrientation];
  'update-time-unit': [unit: TimeUnit];
  'update-fps': [fps: number];
  'update-cursor': [ms: number];
  'update-scale': [scale: number];
  'fit-scale': [];
  'open-shortcuts': [];
  'toggle-play': [];
  'add-marker': [];
  'open-team-picker': [];
}>();

const preferences = useLibraryPreferencesStore();

const inputModeOptions: { id: FocusLayerId; label: string }[] = [
  { id: 'action', label: '动作输入' },
  { id: 'damage', label: '伤害输入' },
  { id: 'buffs', label: '增益输入' },
  { id: 'monster', label: '怪物状态' },
  { id: 'energy', label: '充能记录' },
  { id: 'state', label: '状态观测' },
];

const actorShortcutIds: readonly TimelineShortcutActionId[] = ['actor1', 'actor2', 'actor3', 'actor4'];

const cycleModeKey = computed(() => preferences.shortcutKeycap('cycleInputMode'));
const zoomOutKey = computed(() => preferences.shortcutKeycap('zoomOut'));
const zoomInKey = computed(() => preferences.shortcutKeycap('zoomIn'));
const fitKey = computed(() => preferences.shortcutKeycap('fitScale'));
const shortcutsKey = computed(() => preferences.shortcutKeycap('openShortcuts'));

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
</script>

<template>
  <section class="studio-deck" aria-label="快捷输入与视图控制">
    <TimelineQuickTransportRow
      :focus-layer="focusLayer"
      :visible-layers="visibleLayers"
      :show-permanent-buffs="showPermanentBuffs"
      :orientation="orientation"
      :time-unit="timeUnit"
      :fps="fps"
      :cursor-ms="cursorMs"
      :playing="playing"
      @toggle-layer="emit('toggle-layer', $event)"
      @toggle-permanent-buffs="emit('toggle-permanent-buffs')"
      @update-orientation="emit('update-orientation', $event)"
      @update-time-unit="emit('update-time-unit', $event)"
      @update-fps="emit('update-fps', $event)"
      @update-cursor="emit('update-cursor', $event)"
      @toggle-play="emit('toggle-play')"
      @add-marker="emit('add-marker')"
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
            :aria-pressed="actorId === actor.id"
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
          <button
            type="button"
            class="axis-tool-btn"
            aria-label="适配全轴宽度"
            :title="`一键适配全轴宽度${fitKey ? ` (${fitKey})` : ''}`"
            @click="emit('fit-scale')"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" /></svg>
            <span>全轴宽</span>
            <kbd v-if="fitKey" class="axis-kbd" data-ui-badge="normal">{{ fitKey }}</kbd>
          </button>
        </div>

        <button
          type="button"
          class="ui-action soft shortcut-trigger-btn"
          data-size="md"
          data-accent="hydro"
          aria-label="快捷键调试与设置"
          :title="`快捷键调试与设置${shortcutsKey ? ` (${shortcutsKey})` : ''}`"
          @click="emit('open-shortcuts')"
        >
          <span>快捷键</span>
          <kbd v-if="shortcutsKey" class="axis-kbd" data-ui-badge="normal">{{ shortcutsKey }}</kbd>
        </button>
      </div>
    </div>

    <TimelineQuickInputPalette
      :project="project"
      :focus-layer="focusLayer"
      :cursor-ms="cursorMs"
      :combo-step="comboStep"
      :quick-damages="quickDamages"
      :quick-buffs="quickBuffs"
      :timing-mode="timingMode"
      @quick-action="emit('quick-action', $event)"
      @expand-actions="emit('expand-actions')"
      @open-timing="emit('open-timing')"
      @record-damage-choice="emit('record-damage-choice', $event)"
      @open-damage-picker="emit('open-damage-picker')"
      @record-buff-choice="emit('record-buff-choice', $event)"
      @open-buff-picker="emit('open-buff-picker')"
      @open-monster-editor="emit('open-monster-editor')"
      @record-particle-pickup="(source, effect) => emit('record-particle-pickup', source, effect)"
      @record-energy="emit('record-energy', $event)"
      @open-observation="emit('open-observation', $event)"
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
  gap: 5px 6px;
  padding: 5px 10px;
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
  gap: 5px;
  min-width: 0;
}

.meta-right {
  margin-left: auto;
  gap: 6px 8px;
}

.deck-sep {
  width: 1px;
  height: 20px;
  background: var(--line);
  flex-shrink: 0;
}

.studio-deck .zoom-btn {
  min-width: var(--control-height-md);
  padding: 0 7px;
  gap: 4px;
}

.studio-deck .shortcut-trigger-btn {
  padding: 0 8px;
  gap: 5px;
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
  min-width: 94px;
  padding: 0 22px 0 10px;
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
  padding: 0 5px;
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
  width: 84px;
  height: 20px;
  min-height: 0;
  padding: 0;
  border: 0;
  background: transparent;
  accent-color: var(--element-anemo-deep);
  cursor: pointer;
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
}
</style>
