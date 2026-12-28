<script setup lang="ts">
import { computed } from 'vue';
import type { OptimizerProgress, OptimizerSearchMode } from '@leyline/engine';
import { formatAnalysisProgressPhase } from '../../entities/project/analysis/use-analysis-worker';
import { useErrorToast } from '../../shared/overlays/use-error-toast';
import { formatExpected } from '../../entities/combat';
import ChoiceGroup from '../../shared/workbench/ChoiceGroup.vue';
import UiBadge from '../../shared/ui/UiBadge.vue';
import UiBanner from '../../shared/ui/UiBanner.vue';
import UiButton from '../../shared/ui/UiButton.vue';
import UiCard from '../../shared/ui/UiCard.vue';
import UiField from '../../shared/ui/UiField.vue';
import {
  exactDamageTooltip,
  formatCount,
  minLevelOptions,
  searchModeOptions,
} from './optimizer-view-model';

const props = defineProps<{
  objectiveLabel?: string;
  effectiveBaselineDisplay: number | null;
  hasResult: boolean;
  running: boolean;
  canOptimize: boolean;
  previewCandidateCount: number;
  onlyMaxLevel: boolean;
  fiveStarOnly: boolean;
  excludeEquippedByOthers: boolean;
  favoritesOnly: boolean;
  minLevelSelect: number;
  searchMode: OptimizerSearchMode;
  prefilterLimitPerBucket: number;
  progress: OptimizerProgress | null;
  error: string;
  hasNonMonotonicWarning: boolean;
  warningMessage?: string;
}>();

const emit = defineEmits<{
  clear: [];
  cancel: [];
  start: [];
  'update:onlyMaxLevel': [value: boolean];
  'update:fiveStarOnly': [value: boolean];
  'update:excludeEquippedByOthers': [value: boolean];
  'update:favoritesOnly': [value: boolean];
  'update:minLevelSelect': [value: number];
  'update:searchMode': [value: OptimizerSearchMode];
  'update:prefilterLimitPerBucket': [value: number];
}>();

useErrorToast(() => props.error);
useErrorToast(
  () => (props.hasNonMonotonicWarning
    ? (props.warningMessage || '检测到非单调效果，精确分支定界已关闭上界剪枝，可切换启发式高速预筛加速。')
    : ''),
  { tone: 'warning' },
);

const progressPercent = computed(() => {
  const ratio = props.progress?.ratio ?? 0;
  if (!Number.isFinite(ratio)) return 0;
  return Math.max(0, Math.min(100, Math.round(ratio * 100)));
});

const progressPhaseLabel = computed(() => formatAnalysisProgressPhase(props.progress?.phase));

function readChecked(event: Event): boolean {
  return (event.target as HTMLInputElement).checked;
}

function readNumericValue(event: Event): number {
  return Number((event.target as HTMLInputElement | HTMLSelectElement).value);
}
</script>

<template>
  <header class="ui-panel-head ui-split">
    <div class="ui-panel-title-group">
      <h2>圣遗物优化</h2>
      <UiBadge tone="primary">{{ objectiveLabel || '优化目标：期望伤害' }}</UiBadge>
      <UiBadge
        v-if="effectiveBaselineDisplay !== null"
        class="baseline-badge"
        :title="exactDamageTooltip(effectiveBaselineDisplay)"
      >当前基准 {{ formatExpected(effectiveBaselineDisplay) }}</UiBadge>
    </div>
    <div class="ui-panel-controls">
      <UiButton
        v-if="hasResult && !running"
        variant="soft"
        tone="info"
        size="md"
        @click="emit('clear')"
      >清空结果</UiButton>
      <UiButton
        v-if="running"
        tone="danger"
        @click="emit('cancel')"
      >停止计算</UiButton>
      <UiButton
        v-else
        tone="primary"
        :disabled="!canOptimize"
        @click="emit('start')"
      >开始优化</UiButton>
    </div>
  </header>

  <div class="ui-section-stack ui-stack" data-gap="lg">
    <slot />

    <UiCard role="region" surface="base" padding="md" class="config-block" aria-label="背包范围与搜索算法">
      <div class="ui-split">
        <h3 class="subblock-title">背包范围与搜索算法</h3>
        <UiBadge
          data-testid="optimizer-candidate-count"
          :tone="previewCandidateCount < 5 ? 'warning' : 'info'"
        >候选圣遗物 {{ formatCount(previewCandidateCount) }} 件</UiBadge>
      </div>

      <div class="ui-stack" data-gap="md">
        <div class="ui-cluster scope-toggles" role="group" aria-label="背包过滤开关">
          <label class="toggle-item">
            <input
              :checked="onlyMaxLevel"
              type="checkbox"
              @change="emit('update:onlyMaxLevel', readChecked($event))"
            >
            <span>仅满级（+20）</span>
          </label>
          <label class="toggle-item">
            <input
              :checked="fiveStarOnly"
              type="checkbox"
              @change="emit('update:fiveStarOnly', readChecked($event))"
            >
            <span>仅 5 星</span>
          </label>
          <label class="toggle-item">
            <input
              :checked="excludeEquippedByOthers"
              type="checkbox"
              @change="emit('update:excludeEquippedByOthers', readChecked($event))"
            >
            <span>排除他人已穿戴</span>
          </label>
          <label class="toggle-item">
            <input
              :checked="favoritesOnly"
              type="checkbox"
              @change="emit('update:favoritesOnly', readChecked($event))"
            >
            <span>仅收藏</span>
          </label>
        </div>

        <div class="scope-selects">
          <UiField label="最低强化等级" for-id="opt-min-level">
            <select
              id="opt-min-level"
              :value="minLevelSelect"
              class="ui-control"
              :disabled="onlyMaxLevel"
              aria-label="最低强化等级"
              @change="emit('update:minLevelSelect', readNumericValue($event))"
            >
              <option
                v-for="opt in minLevelOptions"
                :key="opt.value"
                :value="opt.value"
              >{{ opt.label }}</option>
            </select>
          </UiField>

          <UiField label="搜索算法模式">
            <div class="ui-cluster search-mode-controls">
              <ChoiceGroup
                joined
                small
                tone="info"
                label="搜索算法模式"
                :model-value="searchMode"
                :options="searchModeOptions"
                @update:model-value="emit('update:searchMode', $event as OptimizerSearchMode)"
              />
              <UiField
                v-if="searchMode === 'heuristic-prefilter'"
                label="每桶上限"
                inline
                for-id="opt-prefilter-limit"
                class="prefilter-limit-field"
              >
                <input
                  id="opt-prefilter-limit"
                  :value="prefilterLimitPerBucket"
                  type="number"
                  min="2"
                  max="100"
                  step="1"
                  class="ui-control ui-tabular"
                  aria-label="每桶保留上限"
                  @input="emit('update:prefilterLimitPerBucket', readNumericValue($event))"
                >
              </UiField>
            </div>
          </UiField>
        </div>
      </div>
    </UiCard>
  </div>

  <UiBanner v-if="running" variant="preview" tone="info" as="section" class="an-progress" aria-label="优化计算进度">
    <div class="ui-split progress-head">
      <span class="progress-phase" role="status">{{ progressPhaseLabel }}</span>
      <strong class="ui-tabular progress-percent">{{ progressPercent }}%</strong>
    </div>
    <div
      class="progress-track"
      role="progressbar"
      :aria-valuenow="progressPercent"
      aria-valuemin="0"
      aria-valuemax="100"
    >
      <i :style="{ width: `${progressPercent}%` }" />
    </div>
    <dl class="ui-auto-grid progress-metrics" data-gap="md">
      <UiCard surface="raised" padding="sm" class="progress-metric">
        <dt class="ui-kpi-label">已求值节点</dt>
        <dd class="ui-kpi-value ui-tabular">{{ formatCount(progress?.evaluated ?? 0) }}</dd>
      </UiCard>
      <UiCard surface="raised" padding="sm" class="progress-metric">
        <dt class="ui-kpi-label">剪枝节点</dt>
        <dd class="ui-kpi-value ui-tabular">{{ formatCount(progress?.pruned ?? 0) }}</dd>
      </UiCard>
      <UiCard surface="raised" padding="sm" class="progress-metric">
        <dt class="ui-kpi-label">当前最优期望</dt>
        <dd class="ui-kpi-value ui-tabular is-accent">{{ progress?.bestScore ? formatExpected(progress.bestScore) : '—' }}</dd>
      </UiCard>
    </dl>
  </UiBanner>
</template>
