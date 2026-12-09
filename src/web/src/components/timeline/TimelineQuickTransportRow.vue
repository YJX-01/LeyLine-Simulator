<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import {
  cursorInputStep,
  formatCursorInputValue,
  parseCursorInputValue,
  type FocusLayerId,
  type TimelineLayerId,
  type TimelineOrientation,
  type TimeUnit,
} from '../../domain/timeline';
import ChoiceGroup from '../ui/ChoiceGroup.vue';
import CornerBadge from '../ui/CornerBadge.vue';
import GameIcon from '../ui/GameIcon.vue';

const props = defineProps<{
  focusLayer: FocusLayerId;
  visibleLayers: Record<TimelineLayerId, boolean>;
  snapEnabled: boolean;
  orientation: TimelineOrientation;
  timeUnit: TimeUnit;
  fps: number;
  cursorMs: number;
  playing: boolean;
}>();

const emit = defineEmits<{
  'toggle-layer': [layer: TimelineLayerId];
  'toggle-snap': [];
  'update-orientation': [orientation: TimelineOrientation];
  'update-time-unit': [unit: TimeUnit];
  'update-fps': [fps: number];
  'update-cursor': [ms: number];
  'toggle-play': [];
  'add-marker': [];
}>();

const timePopOpen = ref(false);
const timePopRef = ref<HTMLElement>();
const fpsDraft = ref(String(props.fps));
watch(() => props.fps, next => { fpsDraft.value = String(next); });

const layerDefs: { id: TimelineLayerId; label: string; key: string; statIcon: string; desc: string }[] = [
  { id: 'action', label: '动作', key: 'F1', statIcon: 'attack', desc: '角色出招、切人与取消动作' },
  { id: 'damage', label: '伤害', key: 'F2', statIcon: 'critDamage', desc: '伤害命中时间点与快捷录入' },
  { id: 'buffs', label: '增益', key: 'F3', statIcon: 'attackPercent', desc: '队伍增益覆盖与主动触发记录' },
  { id: 'energy', label: '充能', key: 'F4', statIcon: 'energyRecharge', desc: '能量曲线、微粒拾取与能量读数' },
  { id: 'auras', label: '附着', key: 'F5', statIcon: 'elementalMastery', desc: '目标元素附着观测轨' },
  { id: 'monster', label: '怪物', key: 'F6', statIcon: 'defense', desc: '怪物等级、减防与各元素抗性' },
  { id: 'state', label: '状态', key: 'F7', statIcon: 'cooldownReduction', desc: '状态区间、护盾与战斗观测事件' },
];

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
  return `${def.label}层 (${def.key})：${on ? '已开启' : '已关闭'}\n${def.desc}\n点击或按 ${def.key} 切换显隐`;
}

function handleCursorInput(event: Event) {
  const raw = Number((event.target as HTMLInputElement).value);
  if (!Number.isFinite(raw)) return;
  emit('update-cursor', parseCursorInputValue(raw, props.timeUnit, props.fps));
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
  <!-- ROW 2: Left = Layer Filter Toggles (F1-F7, stat icons) | Right = Orientation Switch, Snap, Marker + Transport/Timecode -->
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
        <CornerBadge small transparent>{{ def.key }}</CornerBadge>
      </button>
    </div>

    <div class="global-right">
      <!-- Explicit Segmented Orientation Switch + Click-only Snap & Marker -->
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
          class="tool-btn"
          :class="{ active: snapEnabled }"
          :aria-pressed="snapEnabled"
          :title="snapEnabled
            ? '智能磁吸：已开启\n拖动时自动对齐边界、标记与网格，按住 Alt 可临时精确到 1ms'
            : '智能磁吸：已关闭\n拖动按精确毫秒自由放置，点击开启吸附'"
          @click="emit('toggle-snap')"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 4v7a6 6 0 0 0 12 0V4M6 8h4M14 8h4" /></svg>
          <span>磁吸</span>
        </button>

        <button
          type="button"
          class="tool-btn"
          :title="`时间标记\n在当前播放头添加或移除标记点`"
          @click="emit('add-marker')"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4h11l4 5-4 5H5Z" /><path d="M5 4v17" /></svg>
          <span>标记</span>
        </button>
      </div>

      <span class="deck-sep" aria-hidden="true"></span>

      <!-- Far-right Transport + Optically Centered Unit-Aware Timecode -->
      <div class="transport-group">
        <button
          type="button"
          class="ui-action icon-btn"
          data-size="md"
          :data-accent="playing ? 'pyro' : 'anemo'"
          :aria-pressed="playing"
          :aria-label="playing ? '暂停播放头' : '播放时间轴'"
          :title="playing ? '暂停播放头\n快捷键 Space' : '播放时间轴\n快捷键 Space'"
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
              @keydown.enter="handleCursorInput"
            >
            <button
              type="button"
              class="timecode-unit-btn"
              aria-label="时间刻度与帧率设置"
              :aria-expanded="timePopOpen"
              :title="`计时单位与帧率\n当前：${unitLabel}（${fps} FPS）\n点击切换 秒 / 毫秒 / 帧 或自定义帧率`"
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
                class="quick-input"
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
  border-color: var(--element-hydro-primary);
}

.layer-toggle.active {
  background: var(--element-hydro-light);
  border-color: var(--element-hydro-primary);
  color: var(--element-hydro-deep);
}

.layer-toggle.active.focused {
  background: var(--element-anemo-light);
  border-color: var(--element-anemo-primary);
  color: var(--element-anemo-deep);
}

.tool-btn {
  height: var(--control-height-md);
  min-height: var(--control-height-md);
  padding: 0 7px;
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

.tool-btn svg {
  width: 15px;
  height: 15px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.9;
  stroke-linecap: round;
  stroke-linejoin: round;
  flex-shrink: 0;
}

.tool-btn:hover {
  color: var(--ink);
  border-color: var(--element-anemo-primary);
}

.tool-btn.active {
  background: var(--element-anemo-light);
  border-color: var(--element-anemo-primary);
  color: var(--element-anemo-deep);
}

.icon-btn {
  width: var(--control-height-md);
  padding: 0;
}

.icon-btn svg {
  width: 15px;
  height: 15px;
  fill: currentColor;
  stroke: none;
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
  z-index: 30;
  width: 224px;
  padding: 10px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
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

input.quick-input {
  height: var(--control-height-md);
  min-height: var(--control-height-md);
  padding: 0 8px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface-raised);
  color: var(--ink);
  font-size: var(--font-timeline-compact);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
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
