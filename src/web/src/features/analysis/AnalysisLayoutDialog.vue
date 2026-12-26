<script setup lang="ts">
import { computed, ref } from 'vue';
import {
  ANALYSIS_PANEL_DEFS,
  moveAnalysisPanel,
  reorderAnalysisPanel,
  type AnalysisPanelId,
} from '../../domain/analysis/panel-order';
import WorkbenchDialog from '../../components/ui/WorkbenchDialog.vue';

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
    <ul class="ui-plain-list an-layout-list" aria-label="伤害分析区块排序列表" @dragleave="onListDragLeave">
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
        <div class="ui-control-row order-title-group">
          <span class="order-label">{{ item.label }}</span>
          <span v-if="item.timelineOnly && !isTimelineSource" class="ui-meta-pill order-scope-tag">仅时间轴</span>
        </div>
        <div class="ui-control-row order-actions">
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
      <div class="ui-panel-head an-layout-footer">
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
