<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import {
  cursorInputStep,
  formatCursorInputValue,
  parseCursorInputValue,
  type FocusLayerId,
  type TimelineLayerId,
  type TimelineOrientation,
  type TimelineShortcutActionId,
  type TimeUnit,
} from '../../domain/timeline';
import { useLibraryPreferencesStore } from '../../stores/library-preferences';
import ChoiceGroup from '../ui/ChoiceGroup.vue';
import GameIcon from '../ui/GameIcon.vue';

const props = defineProps<{
  focusLayer: FocusLayerId;
  visibleLayers: Record<TimelineLayerId, boolean>;
  snapEnabled: boolean;
  showPermanentBuffs: boolean;
  orientation: TimelineOrientation;
  timeUnit: TimeUnit;
  fps: number;
  cursorMs: number;
  playing: boolean;
}>();

const emit = defineEmits<{
  'toggle-layer': [layer: TimelineLayerId];
  'toggle-snap': [];
  'toggle-permanent-buffs': [];
  'update-orientation': [orientation: TimelineOrientation];
  'update-time-unit': [unit: TimeUnit];
  'update-fps': [fps: number];
  'update-cursor': [ms: number];
  'toggle-play': [];
  'add-marker': [];
}>();

const preferences = useLibraryPreferencesStore();
const timePopOpen = ref(false);
const timePopRef = ref<HTMLElement>();
const fpsDraft = ref(String(props.fps));
watch(() => props.fps, next => { fpsDraft.value = String(next); });

const layerDefs: { id: TimelineLayerId; actionId: TimelineShortcutActionId; label: string; statIcon: string; desc: string }[] = [
  { id: 'action', actionId: 'layerAction', label: '动作', statIcon: 'attack', desc: '角色出招、切人与取消动作' },
  { id: 'damage', actionId: 'layerDamage', label: '伤害', statIcon: 'critDamage', desc: '伤害命中时间点与快捷录入' },
  { id: 'buffs', actionId: 'layerBuffs', label: '增益', statIcon: 'attackPercent', desc: '角色与全局增益覆盖及主动触发记录' },
  { id: 'energy', actionId: 'layerEnergy', label: '充能', statIcon: 'energyRecharge', desc: '能量曲线、微粒拾取与能量读数' },
  { id: 'auras', actionId: 'layerAuras', label: '附着', statIcon: 'elementalMastery', desc: '目标元素附着观测轨' },
  { id: 'monster', actionId: 'layerMonster', label: '怪物', statIcon: 'defense', desc: '怪物等级、减防与各元素抗性' },
  { id: 'state', actionId: 'layerState', label: '状态', statIcon: 'cooldownReduction', desc: '状态区间、护盾与战斗观测事件' },
];

const snapKey = computed(() => preferences.shortcutKeycap('toggleSnap'));
const permanentKey = computed(() => preferences.shortcutKeycap('togglePermanentBuffs'));
const markerKey = computed(() => preferences.shortcutKeycap('addMarker'));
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

function layerTooltip(def: (typeof layerDefs)[number]): string {
  const on = props.visibleLayers[def.id];
  const key = preferences.shortcutKeycap(def.actionId);
  const keyText = key ? ` (${key})` : '';
  return `${def.label}层${keyText}：${on ? '已开启' : '已关闭'}\n${def.desc}`;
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
</script>

<template>
  <div class="deck-row deck-row-global">
    <div class="layer-chips" role="group" aria-label="轨道图层过滤">
      <button
        v-for="def in layerDefs"
        :key="def.id"
        type="button"
        class="layer-toggle"
        :class="{ active: visibleLayers[def.id], focused: def.id !== 'auras' && focusLayer === def.id && visibleLayers[def.id] }"
        :aria-label="`${def.label}层`"
        :aria-pressed="visibleLayers[def.id]"
        :title="layerTooltip(def)"
        @click="emit('toggle-layer', def.id)"
      >
        <GameIcon kind="stats" :id="def.statIcon" :size="15" />
        <span>{{ def.label }}</span>
        <kbd v-if="preferences.shortcutKeycap(def.actionId)" class="axis-kbd" data-ui-badge="normal">
          {{ preferences.shortcutKeycap(def.actionId) }}
        </kbd>
      </button>
    </div>

    <div class="global-right">
      <div class="tools-group" role="group" aria-label="视图与辅助工具">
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

        <button
          type="button"
          class="axis-tool-btn"
          :class="{ active: showPermanentBuffs }"
          :aria-pressed="showPermanentBuffs"
          aria-label="显示常驻增益"
          :title="showPermanentBuffs
            ? `常驻增益：已显示${permanentKey ? ` (${permanentKey})` : ''}\n在角色轨与全局增益轨中显示生效中的常驻效果`
            : `常驻增益：已隐藏${permanentKey ? ` (${permanentKey})` : ''}\n点击显示生效中的常驻机制增益与共鸣`"
          @click="emit('toggle-permanent-buffs')"
        >
          <GameIcon kind="stats" id="attackPercent" :size="14" />
          <span>常驻</span>
          <kbd v-if="permanentKey" class="axis-kbd" data-ui-badge="normal">{{ permanentKey }}</kbd>
        </button>

        <button
          type="button"
          class="axis-tool-btn"
          :class="{ active: snapEnabled }"
          :aria-pressed="snapEnabled"
          :title="snapEnabled
            ? '智能磁吸：已开启\n拖动时自动对齐边界、标记与网格，按住 Alt 可临时精确到 1ms'
            : '智能磁吸：已关闭\n拖动按精确毫秒自由放置，点击开启吸附'"
          @click="emit('toggle-snap')"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 4v7a6 6 0 0 0 12 0V4M6 8h4M14 8h4" /></svg>
          <span>磁吸</span>
          <kbd v-if="snapKey" class="axis-kbd" data-ui-badge="normal">{{ snapKey }}</kbd>
        </button>

        <button
          type="button"
          class="axis-tool-btn"
          title="在当前播放头添加或移除标记点"
          @click="emit('add-marker')"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4h11l4 5-4 5H5Z" /><path d="M5 4v17" /></svg>
          <span>标记</span>
          <kbd v-if="markerKey" class="axis-kbd" data-ui-badge="normal">{{ markerKey }}</kbd>
        </button>
      </div>

      <span class="deck-sep" aria-hidden="true"></span>

      <div class="transport-group">
        <button
          type="button"
          class="ui-action play-btn"
          data-size="md"
          :data-accent="playing ? 'pyro' : 'anemo'"
          :aria-pressed="playing"
          :aria-label="playing ? '暂停播放头' : '播放时间轴'"
          :title="playing ? '暂停播放头' : '播放时间轴'"
          @click="emit('toggle-play')"
        >
          <svg v-if="playing" viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="5" width="4" height="14" /><rect x="14" y="5" width="4" height="14" /></svg>
          <svg v-else viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5v14l12-7Z" /></svg>
          <kbd v-if="playKey" class="axis-kbd on-solid" data-ui-badge="normal">{{ playKey }}</kbd>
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
              @keydown.enter="handleCursorInput"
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
  </div>
</template>

<style scoped>
.deck-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px 6px;
  padding: 5px 10px;
  min-width: 0;
}

.deck-row-global {
  justify-content: space-between;
  border-bottom: 1px solid color-mix(in srgb, var(--line) 75%, transparent);
  background: var(--surface);
}

.layer-chips,
.global-right,
.tools-group,
.transport-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  min-width: 0;
}

.global-right {
  margin-left: auto;
  gap: 6px 8px;
}

.deck-sep {
  width: 1px;
  height: 20px;
  background: var(--line);
  flex-shrink: 0;
}

.layer-chips {
  gap: 4px;
}

.layer-toggle {
  --button-hover-border: var(--element-hydro-primary);
  height: var(--control-height-md);
  min-height: var(--control-height-md);
  padding: 0 6px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface-raised);
  color: var(--muted);
  font-size: var(--font-timeline-compact);
  font-weight: 700;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  cursor: pointer;
}

.layer-toggle :deep(.stats) {
  color: inherit;
}

.layer-toggle:hover {
  color: var(--ink);
}

.layer-toggle.active {
  background: var(--element-hydro-light);
  border-color: var(--element-hydro-primary);
  color: var(--element-hydro-deep);
}

.layer-toggle.active.focused {
  --button-hover-border: var(--element-anemo-primary);
  background: var(--element-anemo-light);
  border-color: var(--element-anemo-primary);
  color: var(--element-anemo-deep);
}

.play-btn {
  padding: 0 8px;
  gap: 5px;
}

.play-btn svg {
  width: 14px;
  height: 14px;
  fill: currentColor;
  stroke: none;
  flex-shrink: 0;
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
  width: 64px;
  height: 100%;
  min-height: 0;
  padding: 0 6px;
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
  padding: 0 10px;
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

@media (max-width: 700px) {
  .deck-row {
    padding: 6px 8px;
  }

  .global-right {
    margin-left: 0;
  }

  .timecode-popover {
    right: auto;
    left: 0;
  }
}
</style>
