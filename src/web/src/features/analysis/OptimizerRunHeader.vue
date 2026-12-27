<script setup lang="ts">
import { computed } from 'vue';
import type { OptimizerProgress, OptimizerSearchMode } from '@leyline/engine';
import { formatAnalysisProgressPhase } from '../../entities/project/analysis/use-analysis-worker';
import { useErrorToast } from '../../shared/ui/use-error-toast';
import { formatExpected } from '../../entities/combat';
import ChoiceGroup from '../../shared/ui/ChoiceGroup.vue';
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
  <header class="ui-panel-head optimizer-head">
    <div class="ui-panel-title-group optimizer-title-group">
      <h2>圣遗物优化</h2>
      <span class="ui-meta-pill objective-badge" data-tone="anemo">{{ objectiveLabel || '优化目标：期望伤害' }}</span>
      <span
        v-if="effectiveBaselineDisplay !== null"
        class="ui-meta-pill baseline-badge"
        :title="exactDamageTooltip(effectiveBaselineDisplay)"
      >当前基准 {{ formatExpected(effectiveBaselineDisplay) }}</span>
    </div>
    <div class="ui-panel-controls optimizer-head-actions">
      <button
        v-if="hasResult && !running"
        type="button"
        class="ui-action soft"
        data-accent="hydro"
        data-size="md"
        @click="emit('clear')"
      >清空结果</button>
      <button
        v-if="running"
        type="button"
        class="ui-action"
        data-accent="pyro"
        @click="emit('cancel')"
      >停止计算</button>
      <button
        v-else
        type="button"
        class="ui-action"
        data-accent="anemo"
        :disabled="!canOptimize"
        @click="emit('start')"
      >开始优化</button>
    </div>
  </header>

  <div class="ui-section-stack optimizer-config">
    <slot />

    <section class="ui-panel-section config-block" aria-label="背包范围与搜索算法">
      <div class="ui-panel-head config-block-head">
        <h3>背包范围与搜索算法</h3>
        <span
          class="ui-meta-pill candidate-count-badge"
          :class="{ 'is-low': previewCandidateCount < 5 }"
          data-testid="optimizer-candidate-count"
          :data-tone="previewCandidateCount < 5 ? 'geo' : 'hydro'"
        >候选圣遗物 {{ formatCount(previewCandidateCount) }} 件</span>
      </div>

      <div class="scope-and-mode-grid">
        <div class="ui-control-row scope-toggles" role="group" aria-label="背包过滤开关">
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
          <label class="ui-field-group inline-select-field">
            <span>最低强化等级</span>
            <select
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
          </label>

          <div class="ui-field-group search-mode-field">
            <span class="field-caption">搜索算法模式</span>
            <div class="ui-control-row search-mode-controls">
              <ChoiceGroup
                joined
                small
                tone="hydro"
                label="搜索算法模式"
                :model-value="searchMode"
                :options="searchModeOptions"
                @update:model-value="emit('update:searchMode', $event as OptimizerSearchMode)"
              />
              <label
                v-if="searchMode === 'heuristic-prefilter'"
                class="prefilter-limit-field"
              >
                <span>每桶上限</span>
                <input
                  :value="prefilterLimitPerBucket"
                  type="number"
                  min="2"
                  max="100"
                  step="1"
                  class="ui-control"
                  aria-label="每桶保留上限"
                  @input="emit('update:prefilterLimitPerBucket', readNumericValue($event))"
                >
              </label>
            </div>
          </div>
        </div>
      </div>
    </section>
  </div>

  <section v-if="running" class="ui-status-banner optimizer-progress" data-tone="hydro" aria-label="优化计算进度">
    <div class="ui-panel-head progress-head">
      <span class="progress-phase" role="status">{{ progressPhaseLabel }}</span>
      <strong class="progress-percent">{{ progressPercent }}%</strong>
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
    <dl class="ui-kpi-grid progress-metrics">
      <div class="ui-kpi-card progress-metric">
        <dt class="ui-kpi-label">已求值节点</dt>
        <dd class="ui-kpi-value">{{ formatCount(progress?.evaluated ?? 0) }}</dd>
      </div>
      <div class="ui-kpi-card progress-metric">
        <dt class="ui-kpi-label">剪枝节点</dt>
        <dd class="ui-kpi-value">{{ formatCount(progress?.pruned ?? 0) }}</dd>
      </div>
      <div class="ui-kpi-card progress-metric">
        <dt class="ui-kpi-label">当前最优期望</dt>
        <dd class="ui-kpi-value is-accent">{{ progress?.bestScore ? formatExpected(progress.bestScore) : '—' }}</dd>
      </div>
    </dl>
  </section>
</template>
