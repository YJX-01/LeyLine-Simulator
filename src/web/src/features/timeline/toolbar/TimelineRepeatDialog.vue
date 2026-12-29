<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue';
import {
  formatTimelineTime,
  TIMELINE_MAX_MS,
  type TimeUnit,
} from '../../../entities/project/timeline';
import OverlayDialog from '../../../shared/overlays/OverlayDialog.vue';
import UiBanner from '../../../shared/ui/UiBanner.vue';
import UiButton from '../../../shared/ui/UiButton.vue';
import UiCancelButton from '../../../shared/ui/UiCancelButton.vue';
import UiField from '../../../shared/ui/UiField.vue';
import UiNumberStepper from '../../../shared/ui/UiNumberStepper.vue';
import UiPanel from '../../../shared/ui/UiPanel.vue';

const props = defineProps<{
  open: boolean;
  sourceLabel: string;
  originMs: number;
  spanMs: number;
  defaultCycleMs: number;
  timeUnit: TimeUnit;
  fps: number;
}>();

const emit = defineEmits<{
  close: [];
  confirm: [payload: { count: number; cycleMs: number }];
}>();

const cycleInputId = useId();
const count = ref(1);
const cycleSec = ref(toCycleSeconds(props.defaultCycleMs));

function toCycleSeconds(ms: number): number {
  const safe = Math.max(100, Math.round(Number.isFinite(ms) ? ms : 1000));
  return Number((safe / 1000).toFixed(2));
}

watch(
  () => [props.open, props.defaultCycleMs] as const,
  ([open, nextCycleMs]) => {
    if (!open) return;
    count.value = 1;
    cycleSec.value = toCycleSeconds(nextCycleMs);
  },
  { immediate: true },
);

const safeCount = computed(() => Math.max(1, Math.min(10, Math.round(count.value))));
const cycleMs = computed(() => (Number.isFinite(cycleSec.value) ? Math.round(cycleSec.value * 1000) : 0));
const isCycleValid = computed(() => Number.isFinite(cycleSec.value) && cycleMs.value >= 100);
const effectiveSpanMs = computed(() => Math.max(0, Math.round(props.spanMs)));
const safeOriginMs = computed(() => Math.max(0, Math.round(props.originMs)));
const totalEndMs = computed(() => safeOriginMs.value + safeCount.value * cycleMs.value + effectiveSpanMs.value);
const totalDurationMs = computed(() => Math.max(0, totalEndMs.value - safeOriginMs.value));
const exceedsLimit = computed(() => isCycleValid.value && totalEndMs.value > TIMELINE_MAX_MS);
const overlapsPreviousCycle = computed(() => isCycleValid.value && effectiveSpanMs.value > cycleMs.value);
const canConfirm = computed(() => isCycleValid.value && !exceedsLimit.value);

const previewStartText = computed(() => formatTimelineTime(safeOriginMs.value, props.timeUnit, props.fps));
const previewEndText = computed(() =>
  totalEndMs.value > TIMELINE_MAX_MS
    ? `${(totalEndMs.value / 1000).toFixed(1)}s`
    : formatTimelineTime(totalEndMs.value, props.timeUnit, props.fps),
);
const previewDurationText = computed(() => `${(totalDurationMs.value / 1000).toFixed(1)}s`);

function handleConfirm() {
  if (!canConfirm.value) return;
  emit('confirm', { count: safeCount.value, cycleMs: cycleMs.value });
}
</script>

<template>
  <OverlayDialog v-if="open" compact title="重复轮次" sticky-footer @close="emit('close')">
    <div class="ui-stack" data-gap="lg">
      <div class="ui-split">
        <span class="ui-field-label">重复次数</span>
        <UiNumberStepper
          v-model="count"
          label="重复次数"
          :minimum="1"
          :maximum="10"
          :step="1"
        />
      </div>

      <UiField
        label="周期时长（秒）"
        :for-id="cycleInputId"
        unit="s"
        hint="默认取当前内容跨度，可在一次撤销中回退全部新增轮次。"
      >
        <input
          :id="cycleInputId"
          v-model.number="cycleSec"
          type="number"
          min="0.1"
          step="0.1"
          aria-label="周期时长（秒）"
        >
      </UiField>

      <UiPanel as="div" surface="base">
        <div class="ui-stack" data-gap="sm">
          <div class="ui-split">
            <span>复制范围</span>
            <strong>{{ sourceLabel }}</strong>
          </div>
          <div v-if="isCycleValid" class="ui-split">
            <span>重复区间</span>
            <span>{{ previewStartText }} → {{ previewEndText }}</span>
          </div>
          <div v-if="isCycleValid" class="ui-split">
            <span>预计总跨度</span>
            <span>{{ previewDurationText }}（含原有 1 轮 + 新增 {{ safeCount }} 轮）</span>
          </div>
        </div>
      </UiPanel>

      <UiBanner v-if="!isCycleValid" tone="danger" variant="status" as="p">
        请输入不小于 0.1 秒的周期时长。
      </UiBanner>
      <UiBanner v-else-if="exceedsLimit" tone="danger" variant="status" as="p">
        重复后结束时刻（{{ previewEndText }}）超过时间轴上限（3600s），请减少轮次或缩短周期。
      </UiBanner>
      <UiBanner v-else-if="overlapsPreviousCycle" tone="info" variant="status" as="p">
        周期短于单轮时长，跨轮重叠的增益与状态将自动衔接裁剪。
      </UiBanner>
    </div>

    <template #footer>
      <div class="confirmation-actions">
        <UiCancelButton size="md" @click="emit('close')" />
        <UiButton size="md" tone="primary" :disabled="!canConfirm" @click="handleConfirm">
          重复 {{ safeCount }} 轮
        </UiButton>
      </div>
    </template>
  </OverlayDialog>
</template>
