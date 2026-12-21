<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { AccountArtifact } from '../../domain/account/account';
import type { AnalysisSourceKind } from '../../domain/analysis/types';
import { damageNumber } from '../../domain/calculator/factors';
import {
  damageVisualAttrs,
  formatCritical,
  formatExpected,
  type DamageNumberVisual,
} from '../../domain/calculator';
import { TIMELINE_MAX_MS, type TimelineDamageSelectionSummary } from '../../domain/timeline';
import type { TimelineTimeRange } from '../../stores/axis/axis-editor';
import type { TimelineAnalysisScope } from '../../stores/workspace/calculator-session';
import ArtifactSetSummary from '../account/artifacts/ArtifactSetSummary.vue';
import ChoiceGroup from '../ui/ChoiceGroup.vue';

const props = withDefaults(defineProps<{
  source?: AnalysisSourceKind;
  artifacts: readonly AccountArtifact[];
  roleName?: string;
  teamName?: string;
  working: boolean;
  selectedLabel: string;
  standaloneElementLabel?: string;
  criticalValue?: number | null;
  expectedValue?: number | null;
  damageVisual?: DamageNumberVisual;
  timelineScope?: TimelineAnalysisScope;
  timelineScopeCounts?: Readonly<Record<TimelineAnalysisScope, number>>;
  timelineSummary?: TimelineDamageSelectionSummary | null;
  timeRange?: TimelineTimeRange | null;
  timelineMaxMs?: number;
}>(), {
  source: 'calculator',
  timelineScope: 'all',
  timelineScopeCounts: undefined,
  timelineSummary: null,
  timeRange: null,
  timelineMaxMs: 0,
});

const emit = defineEmits<{
  'update:timelineScope': [scope: TimelineAnalysisScope];
  'update:timeRange': [range: TimelineTimeRange | null];
}>();

const isTimeline = computed(() => props.source === 'timeline');
const isMultiHit = computed(() => isTimeline.value && (props.timelineSummary?.hitCount ?? 0) > 1);
const maxRangeMs = computed(() => Math.min(
  TIMELINE_MAX_MS,
  Math.max(props.timelineMaxMs, props.timeRange?.endMs ?? 0, 1000),
));
const maxRangeSec = computed(() => Number((maxRangeMs.value / 1000).toFixed(2)));
const unifiedDps = computed(() => {
  const durationMs = props.timelineSummary?.durationMs;
  if (props.expectedValue != null && Number.isFinite(props.expectedValue) && durationMs != null && durationMs > 0) {
    return props.expectedValue / (durationMs / 1000);
  }
  return props.timelineSummary?.dps ?? null;
});

const scopeOptions = computed(() => {
  const counts = props.timelineScopeCounts;
  return [
    { value: 'selection', label: counts ? `框选 (${counts.selection})` : '框选' },
    { value: 'time-range', label: counts ? `区间 (${counts['time-range']})` : '区间' },
    { value: 'objective', label: counts ? `目标 (${counts.objective})` : '目标' },
    { value: 'all', label: counts ? `全轴 (${counts.all})` : '全轴' },
  ];
});

const startSecInput = ref('');
const endSecInput = ref('');

watch(
  () => [props.timeRange?.startMs, props.timeRange?.endMs] as const,
  ([startMs, endMs]) => {
    startSecInput.value = startMs != null ? (startMs / 1000).toFixed(2) : '';
    endSecInput.value = endMs != null ? (endMs / 1000).toFixed(2) : '';
  },
  { immediate: true },
);

function commitRangeInputs() {
  const startText = startSecInput.value.trim();
  const endText = endSecInput.value.trim();
  if (!startText || !endText) {
    startSecInput.value = props.timeRange ? (props.timeRange.startMs / 1000).toFixed(2) : '';
    endSecInput.value = props.timeRange ? (props.timeRange.endMs / 1000).toFixed(2) : '';
    return;
  }
  const startSec = Number(startText);
  const endSec = Number(endText);
  if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || startSec < 0 || endSec <= startSec) {
    startSecInput.value = props.timeRange ? (props.timeRange.startMs / 1000).toFixed(2) : '';
    endSecInput.value = props.timeRange ? (props.timeRange.endMs / 1000).toFixed(2) : '';
    return;
  }
  const startMs = Math.max(0, Math.min(TIMELINE_MAX_MS, Math.round(startSec * 1000)));
  const endMs = Math.max(0, Math.min(TIMELINE_MAX_MS, Math.round(endSec * 1000)));
  if (endMs <= startMs) {
    startSecInput.value = props.timeRange ? (props.timeRange.startMs / 1000).toFixed(2) : '';
    endSecInput.value = props.timeRange ? (props.timeRange.endMs / 1000).toFixed(2) : '';
    return;
  }
  startSecInput.value = (startMs / 1000).toFixed(2);
  endSecInput.value = (endMs / 1000).toFixed(2);
  emit('update:timeRange', { startMs, endMs });
}
</script>

<template>
  <section class="library-section analysis-context" :class="{ 'is-timeline': isTimeline }" aria-label="分析对象">
    <div class="context-identity">
      <ArtifactSetSummary
        v-if="!isTimeline"
        class="context-sets"
        :data-empty="!artifacts.length || undefined"
        :artifacts="artifacts"
        :size="48"
      />
      <div class="context-meta">
        <div class="context-heading">
          <h2 class="context-role">{{ roleName || (isTimeline ? '未命名轴项目' : '未命名角色') }}</h2>
          <span v-if="teamName" class="context-team">{{ teamName }}</span>
          <span v-if="working" class="library-page-status" role="status">计算中</span>
        </div>

        <div v-if="isTimeline" class="timeline-scope-row">
          <ChoiceGroup
            joined
            small
            tone="hydro"
            label="时间轴选区"
            :model-value="timelineScope"
            :options="scopeOptions"
            @update:model-value="emit('update:timelineScope', $event as TimelineAnalysisScope)"
          />
          <div v-if="timelineScope === 'time-range'" class="range-inputs">
            <label class="range-field">
              <span>起点</span>
              <input
                v-model="startSecInput"
                type="number"
                min="0"
                :max="maxRangeSec"
                step="0.1"
                aria-label="时间区间起点（秒）"
                @change="commitRangeInputs"
              >
              <span class="range-unit">s</span>
            </label>
            <span class="range-sep" aria-hidden="true">–</span>
            <label class="range-field">
              <span>终点</span>
              <input
                v-model="endSecInput"
                type="number"
                min="0"
                :max="maxRangeSec"
                step="0.1"
                aria-label="时间区间终点（秒）"
                @change="commitRangeInputs"
              >
              <span class="range-unit">s</span>
            </label>
          </div>
        </div>

        <p v-if="selectedLabel" class="context-target">
          {{ selectedLabel }}<template v-if="standaloneElementLabel">（{{ standaloneElementLabel }}）</template>
          <template v-if="isMultiHit && timelineSummary?.byActor.length">
            <span v-for="row in timelineSummary.byActor" :key="row.actorId" class="actor-chip">
              {{ row.actorName }} {{ row.hitCount }} 段
            </span>
          </template>
        </p>
      </div>
    </div>

    <dl v-if="isMultiHit" class="context-damages">
      <div class="damage-stat expected-stat">
        <dt>期望总伤</dt>
        <dd
          class="damage-expected-value"
          :title="expectedValue != null ? '精确值：' + damageNumber(expectedValue) : undefined"
        >{{ formatExpected(expectedValue) }}</dd>
      </div>
      <div v-if="unifiedDps != null" class="damage-stat expected-stat">
        <dt>{{ timelineScope === 'time-range' ? '区间 DPS' : '跨度 DPS' }}</dt>
        <dd class="damage-expected-value">{{ formatExpected(unifiedDps) }}/s</dd>
      </div>
    </dl>
    <dl v-else class="context-damages">
      <div class="damage-stat critical-stat">
        <dt class="damage-label-styled" :data-damage-element="damageVisual?.element">暴击伤害</dt>
        <dd
          :class="criticalValue != null ? 'damage-number-styled' : undefined"
          v-bind="criticalValue != null ? damageVisualAttrs(damageVisual) : {}"
          :title="criticalValue != null ? '精确值：' + damageNumber(criticalValue) : undefined"
        >{{ formatCritical(criticalValue) }}</dd>
      </div>
      <div class="damage-stat expected-stat">
        <dt>期望伤害</dt>
        <dd
          class="damage-expected-value"
          :title="expectedValue != null ? '精确值：' + damageNumber(expectedValue) : undefined"
        >{{ formatExpected(expectedValue) }}</dd>
      </div>
    </dl>
  </section>
</template>

<style scoped>
.analysis-context {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 12px 24px;
}

.context-identity {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}

.context-sets[data-empty] {
  border: 1px dashed var(--line);
  border-radius: var(--control-radius);
  background: var(--surface);
}

.context-meta {
  display: grid;
  gap: 6px;
  min-width: 0;
}

.context-heading {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 10px;
  min-width: 0;
}

.context-role {
  margin: 0;
  font-size: var(--font-control);
  font-weight: 700;
  line-height: 1.3;
  overflow-wrap: anywhere;
}

.context-team {
  display: inline-flex;
  align-items: center;
  min-height: 24px;
  padding: 0 8px;
  border-radius: var(--control-radius);
  background: var(--element-hydro-light);
  color: var(--element-hydro-deep);
  font-size: var(--font-body);
  font-weight: 700;
  overflow-wrap: anywhere;
}

.timeline-scope-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
  min-width: 0;
}

.range-inputs {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-variant-numeric: tabular-nums;
}

.range-field {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--muted);
  font-size: var(--font-body);
}

.range-field input {
  width: 78px;
  height: var(--control-height-md);
  min-height: var(--control-height-md);
  padding: 0 8px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface);
  color: var(--ink);
  font-size: var(--font-body);
  font-variant-numeric: tabular-nums;
}

.range-sep,
.range-unit {
  color: var(--muted);
}

.context-target {
  margin: 0;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  color: var(--muted);
  font-size: var(--font-body);
  line-height: 1.4;
  overflow-wrap: anywhere;
}

.actor-chip {
  display: inline-flex;
  align-items: center;
  min-height: 24px;
  padding: 0 8px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface);
  color: var(--ink);
  font-size: var(--font-body);
  font-variant-numeric: tabular-nums;
}

.context-damages {
  display: flex;
  align-items: center;
  gap: 12px 24px;
  min-width: 0;
  margin: 0;
  padding-left: 20px;
  border-left: 1px solid var(--line);
  font-variant-numeric: tabular-nums;
}

.damage-stat {
  display: grid;
  gap: 2px;
  min-width: 0;
  justify-items: start;
}

.damage-stat dt {
  font-size: var(--font-body);
}

.expected-stat dt {
  color: var(--muted);
}

.damage-stat dd {
  margin: 0;
  font-size: var(--font-dialog);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}

.expected-stat dd {
  color: var(--ink);
}

@media (max-width: 700px) {
  .analysis-context {
    grid-template-columns: minmax(0, 1fr);
    gap: 12px;
  }

  .context-damages {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    padding-top: 12px;
    padding-left: 0;
    border-top: 1px solid var(--line);
    border-left: 0;
  }
}
</style>
