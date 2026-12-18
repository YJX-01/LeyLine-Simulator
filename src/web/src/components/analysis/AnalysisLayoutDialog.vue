<script setup lang="ts">
import { computed, ref } from 'vue';
import {
  ANALYSIS_PANEL_DEFS,
  moveAnalysisPanel,
  reorderAnalysisPanel,
  type AnalysisPanelId,
} from '../../domain/analysis/panel-order';
import WorkbenchDialog from '../ui/WorkbenchDialog.vue';

const props = defineProps<{
  order: readonly AnalysisPanelId[];
  isTimelineSource?: boolean;
}>();

const emit = defineEmits<{
  'update:order': [order: AnalysisPanelId[]];
  reset: [];
  close: [];
}>();

const defById = new Map(ANALYSIS_PANEL_DEFS.map(def => [def.id, def]));
const draggingIndex = ref<number | null>(null);
const dropTargetIndex = ref<number | null>(null);

const items = computed(() =>
  props.order.map(id => defById.get(id) ?? { id, label: id }),
);

function move(id: AnalysisPanelId, delta: -1 | 1) {
  emit('update:order', moveAnalysisPanel(props.order, id, delta));
}

function onDragStart(index: number, event: DragEvent) {
  draggingIndex.value = index;
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', String(index));
  }
}

function onDragOver(index: number, event: DragEvent) {
  if (draggingIndex.value === null) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
  dropTargetIndex.value = index;
}

function onListDragLeave(event: DragEvent) {
  const current = event.currentTarget as HTMLElement | null;
  const related = event.relatedTarget as Node | null;
  if (current && related && current.contains(related)) return;
  dropTargetIndex.value = null;
}

function onDrop(index: number, event: DragEvent) {
  event.preventDefault();
  const from = draggingIndex.value;
  draggingIndex.value = null;
  dropTargetIndex.value = null;
  if (from === null || from === index) return;
  emit('update:order', reorderAnalysisPanel(props.order, from, index));
}

function onDragEnd() {
  draggingIndex.value = null;
  dropTargetIndex.value = null;
}
</script>

<template>
  <WorkbenchDialog title="分析区块顺序" size="filter" @close="emit('close')">
    <ul class="order-list" aria-label="伤害分析区块排序列表" @dragleave="onListDragLeave">
      <li
        v-for="(item, index) in items"
        :key="item.id"
        class="order-row"
        :class="{
          'is-dragging': draggingIndex === index,
          'is-drop-target': dropTargetIndex === index && draggingIndex !== index,
        }"
        draggable="true"
        @dragstart="onDragStart(index, $event)"
        @dragover="onDragOver(index, $event)"
        @drop="onDrop(index, $event)"
        @dragend="onDragEnd"
      >
        <span class="order-handle" aria-hidden="true">⋮⋮</span>
        <span class="order-index">{{ index + 1 }}</span>
        <div class="order-title-group">
          <span class="order-label">{{ item.label }}</span>
          <span v-if="item.timelineOnly && !isTimelineSource" class="order-scope-tag">仅时间轴</span>
        </div>
        <div class="order-actions">
          <button
            type="button"
            class="ui-action soft"
            data-accent="anemo"
            data-size="sm"
            :disabled="index === 0"
            :aria-label="`上移${item.label}`"
            @click="move(item.id, -1)"
          >上移</button>
          <button
            type="button"
            class="ui-action soft"
            data-accent="anemo"
            data-size="sm"
            :disabled="index === items.length - 1"
            :aria-label="`下移${item.label}`"
            @click="move(item.id, 1)"
          >下移</button>
        </div>
      </li>
    </ul>

    <template #footer>
      <div class="order-footer">
        <button
          type="button"
          class="ui-muted-button"
          @click="emit('reset')"
        >恢复默认</button>
        <button
          type="button"
          class="ui-action"
          data-accent="anemo"
          data-size="md"
          @click="emit('close')"
        >完成</button>
      </div>
    </template>
  </WorkbenchDialog>
</template>

<style scoped>
.order-list {
  display: grid;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.order-row {
  display: grid;
  grid-template-columns: auto 24px minmax(0, 1fr) auto;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface-raised);
  cursor: grab;
  transition: border-color 140ms ease, background-color 140ms ease, opacity 140ms ease;
}

.order-row:hover {
  border-color: var(--element-anemo-primary);
}

.order-row.is-dragging {
  opacity: 0.48;
  cursor: grabbing;
}

.order-row.is-drop-target {
  border-color: var(--element-hydro-primary);
  background: var(--element-hydro-light);
}

.order-handle {
  color: var(--muted);
  font-weight: 700;
  letter-spacing: -2px;
  user-select: none;
}

.order-index {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: var(--control-radius);
  background: var(--surface-subtle);
  color: var(--muted);
  font-size: var(--font-body);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.order-title-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.order-label {
  color: var(--ink);
  font-size: var(--font-body);
  font-weight: 700;
  overflow-wrap: anywhere;
}

.order-scope-tag {
  display: inline-flex;
  align-items: center;
  min-height: 24px;
  padding: 0 7px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface-subtle);
  color: var(--muted);
  font-size: var(--font-body);
  font-weight: 600;
}

.order-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.order-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
</style>
