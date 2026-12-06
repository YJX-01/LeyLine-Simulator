<script setup lang="ts">
import { computed } from 'vue';
import type { Element } from '@leyline/schema';
import type {
  ProjectedBuffBar,
  ProjectedEnergyItem,
  ProjectedEnergyPoint,
} from '../../domain/workbench/timeline-projection';

const props = withDefaults(defineProps<{
  mode: 'energy-h' | 'buffs-h' | 'subcol-v';
  element: Element;
  scale: number;
  lengthPx: number;
  leadPx?: number;
  selectedIds?: readonly string[];
  energyCurve: readonly ProjectedEnergyPoint[];
  energyWarnings: readonly { timeMs: number; label: string }[];
  energyItems?: readonly ProjectedEnergyItem[];
  buffs: readonly ProjectedBuffBar[];
  showEnergy?: boolean;
  showBuffs?: boolean;
}>(), {
  leadPx: 0,
  selectedIds: () => [],
  energyItems: () => [],
});

const emit = defineEmits<{
  'select-buff': [event: MouseEvent, recordId: string, ownerId: string];
  'context-buff': [event: MouseEvent, recordId: string];
}>();

const selectedSet = computed(() => new Set(props.selectedIds));

const energyPolylineH = computed(() => {
  if (props.energyCurve.length < 2) return '';
  return props.energyCurve
    .map(pt => `${props.leadPx + Math.round(pt.timeMs / 1000 * props.scale)},${Math.round(48 - pt.ratio * 38)}`)
    .join(' ');
});

const energyPolylineV = computed(() => {
  if (props.energyCurve.length < 2) return '';
  return props.energyCurve
    .map(pt => `${Math.round(6 + pt.ratio * 28)},${props.leadPx + Math.round(pt.timeMs / 1000 * props.scale)}`)
    .join(' ');
});

const energyConnectorsH = computed(() =>
  props.energyItems
    .filter(item => item.sourceTimeMs !== undefined && item.timeMs >= item.sourceTimeMs)
    .map(item => ({
      id: item.id,
      x1: posPx(item.sourceTimeMs!),
      x2: posPx(item.timeMs),
    })),
);

function posPx(ms: number): number {
  return props.leadPx + Math.round(ms / 1000 * props.scale);
}

function spanPx(ms: number): number {
  return Math.round(ms / 1000 * props.scale);
}
</script>

<template>
  <template v-if="mode === 'energy-h'">
    <svg
      v-if="energyPolylineH || energyConnectorsH.length"
      class="energy-svg"
      :viewBox="`0 0 ${lengthPx} 54`"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <line
        v-for="conn in energyConnectorsH"
        :key="`conn-${conn.id}`"
        :x1="conn.x1"
        y1="26"
        :x2="conn.x2"
        y2="26"
        :stroke="`var(--element-${element}-deep)`"
        stroke-width="1.5"
        stroke-dasharray="4 3"
        opacity="0.7"
      />
      <polyline
        v-if="energyPolylineH"
        fill="none"
        :stroke="`var(--element-${element}-primary)`"
        stroke-width="2"
        :points="energyPolylineH"
      />
    </svg>
    <span
      v-for="(warn, index) in energyWarnings"
      :key="`${warn.timeMs}-${index}`"
      class="energy-warn-line"
      :style="{ left: `${posPx(warn.timeMs)}px` }"
      :title="warn.label"
    ></span>
  </template>

  <template v-else-if="mode === 'buffs-h'">
    <div
      v-for="bar in buffs"
      :key="bar.id"
      class="buff-bar"
      :class="[
        `cat-${bar.category}`,
        {
          unconfirmed: bar.unconfirmed || bar.requiresApplication,
          interactive: Boolean(bar.recordId),
          selected: Boolean(bar.recordId && selectedSet.has(bar.recordId)),
        },
      ]"
      :data-record-id="bar.recordId"
      :style="{
        left: `${posPx(bar.startMs)}px`,
        width: `${Math.max(48, spanPx(bar.endMs - bar.startMs))}px`,
        top: `${4 + bar.row * 24}px`,
      }"
      :title="`${bar.label}\n${(bar.startMs / 1000).toFixed(2)}s 至 ${(bar.endMs / 1000).toFixed(2)}s${bar.recordId ? '\n点击选中 / 右键删除或编辑' : ''}`"
      @click.stop="bar.recordId ? emit('select-buff', $event, bar.recordId, bar.ownerId) : undefined"
      @contextmenu.prevent.stop="bar.recordId ? emit('context-buff', $event, bar.recordId) : undefined"
    >
      <span class="buff-label">{{ bar.label }}</span>
      <span v-if="bar.snapshot" class="buff-badge" data-ui-badge="mini">锁</span>
      <span v-if="bar.unconfirmed || bar.requiresApplication" class="buff-badge" data-ui-badge="mini">待确认</span>
    </div>
  </template>

  <template v-else>
    <svg
      v-if="showEnergy && energyPolylineV"
      class="energy-svg"
      :viewBox="`0 0 42 ${lengthPx}`"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <polyline
        fill="none"
        :stroke="`var(--element-${element}-primary)`"
        stroke-width="2"
        :points="energyPolylineV"
      />
    </svg>
    <span
      v-for="(warn, index) in showEnergy ? energyWarnings : []"
      :key="`${warn.timeMs}-${index}`"
      class="energy-warn-line-v"
      :style="{ top: `${posPx(warn.timeMs)}px` }"
      :title="warn.label"
    ></span>
    <template v-if="showBuffs">
      <div
        v-for="bar in buffs"
        :key="bar.id"
        class="buff-strip-v"
        :class="[
          `cat-${bar.category}`,
          {
            unconfirmed: bar.unconfirmed || bar.requiresApplication,
            interactive: Boolean(bar.recordId),
            selected: Boolean(bar.recordId && selectedSet.has(bar.recordId)),
          },
        ]"
        :data-record-id="bar.recordId"
        :style="{
          top: `${posPx(bar.startMs)}px`,
          height: `${Math.max(16, spanPx(bar.endMs - bar.startMs))}px`,
          left: `${4 + (bar.row % 3) * 12}px`,
        }"
        :title="`${bar.label}\n${(bar.startMs / 1000).toFixed(2)}s 至 ${(bar.endMs / 1000).toFixed(2)}s${bar.recordId ? '\n点击选中 / 右键删除或编辑' : ''}`"
        @click.stop="bar.recordId ? emit('select-buff', $event, bar.recordId, bar.ownerId) : undefined"
        @contextmenu.prevent.stop="bar.recordId ? emit('context-buff', $event, bar.recordId) : undefined"
      ></div>
    </template>
  </template>
</template>

<style scoped>
.energy-svg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
  z-index: 1;
}

.energy-warn-line {
  position: absolute;
  top: 2px;
  bottom: 2px;
  width: 2px;
  background: var(--element-pyro-deep);
  pointer-events: none;
  z-index: 2;
}

.energy-warn-line-v {
  position: absolute;
  left: 2px;
  right: 2px;
  height: 2px;
  background: var(--element-pyro-deep);
  pointer-events: none;
  z-index: 2;
}

.buff-bar {
  position: absolute;
  height: 20px;
  padding: 0 7px;
  border-radius: 5px;
  background: var(--element-geo-light);
  border: 1px solid var(--element-geo-primary);
  color: var(--element-geo-deep);
  font-size: var(--font-timeline-compact);
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  overflow: hidden;
  pointer-events: auto;
  z-index: 2;
}

.buff-bar.cat-character {
  background: var(--element-anemo-light);
  border-color: var(--element-anemo-primary);
  color: var(--element-anemo-deep);
}

.buff-bar.cat-weapon {
  background: var(--element-hydro-light);
  border-color: var(--element-hydro-primary);
  color: var(--element-hydro-deep);
}

.buff-bar.cat-artifact {
  background: var(--element-geo-light);
  border-color: var(--element-geo-primary);
  color: var(--element-geo-deep);
}

.buff-bar.cat-scene {
  background: var(--element-electro-light);
  border-color: var(--element-electro-primary);
  color: var(--element-electro-deep);
}

.buff-bar.unconfirmed {
  border-style: dashed;
  background: var(--surface);
}

.buff-bar.interactive,
.buff-strip-v.interactive {
  cursor: pointer;
}

.buff-bar.interactive:hover,
.buff-strip-v.interactive:hover {
  filter: brightness(0.95);
}

.buff-bar.selected,
.buff-strip-v.selected {
  box-shadow: 0 0 0 2px var(--element-hydro-deep);
  z-index: 4;
}

.buff-label {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.buff-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 14px;
  padding: 0 3px;
  border-radius: 3px;
  background: var(--surface-raised);
  color: var(--ink);
  font-size: var(--font-badge-mini);
  font-weight: 700;
  flex-shrink: 0;
}

.buff-strip-v {
  position: absolute;
  width: 9px;
  border-radius: 4px;
  background: var(--element-geo-primary);
  opacity: 0.85;
  z-index: 2;
}

.buff-strip-v.cat-character { background: var(--element-anemo-primary); }
.buff-strip-v.cat-weapon { background: var(--element-hydro-primary); }
.buff-strip-v.cat-scene { background: var(--element-electro-primary); }
.buff-strip-v.unconfirmed { opacity: 0.45; }
</style>
