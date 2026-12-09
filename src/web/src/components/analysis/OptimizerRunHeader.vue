<script setup lang="ts">
import { computed } from 'vue';
import type { OptimizerProgress, OptimizerSearchMode } from '@leyline/engine';
import { formatExpected } from '../../domain/calculator';
import ChoiceGroup from '../ui/ChoiceGroup.vue';
import {
  exactDamageTooltip,
  formatCount,
  minLevelOptions,
  searchModeOptions,
} from './optimizer-helpers';

const props = defineProps<{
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

const progressPercent = computed(() => {
  const ratio = props.progress?.ratio ?? 0;
  if (!Number.isFinite(ratio)) return 0;
  return Math.max(0, Math.min(100, Math.round(ratio * 100)));
});

const progressPhaseLabel = computed(() => {
  const phase = props.progress?.phase;
  if (phase === 'pre-check') return '预筛校验';
  if (phase === 'searching') return '分支搜索';
  if (phase === 'completed') return '结果重评';
  return '准备中';
});

function readChecked(event: Event): boolean {
  return (event.target as HTMLInputElement).checked;
}

function readNumericValue(event: Event): number {
  return Number((event.target as HTMLInputElement | HTMLSelectElement).value);
}
</script>

<template>
  <header class="optimizer-head">
    <div class="optimizer-title-group">
      <h2>圣遗物优化</h2>
      <span class="objective-badge">优化目标：期望伤害</span>
      <span
        v-if="effectiveBaselineDisplay !== null"
        class="baseline-badge"
        :title="exactDamageTooltip(effectiveBaselineDisplay)"
      >当前基准 {{ formatExpected(effectiveBaselineDisplay) }}</span>
    </div>
    <div class="optimizer-head-actions">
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

  <div class="optimizer-config">
    <slot />

    <section class="config-block" aria-label="背包范围与搜索算法">
      <div class="config-block-head">
        <h3>背包范围与搜索算法</h3>
        <span
          class="candidate-count-badge"
          :class="{ 'is-low': previewCandidateCount < 5 }"
        >候选圣遗物 {{ formatCount(previewCandidateCount) }} 件</span>
      </div>

      <div class="scope-and-mode-grid">
        <div class="scope-toggles" role="group" aria-label="背包过滤开关">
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
          <label class="inline-select-field">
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

          <div class="search-mode-field">
            <span class="field-caption">搜索算法模式</span>
            <div class="search-mode-controls">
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

  <section v-if="running" class="optimizer-progress" aria-label="优化计算进度">
    <div class="progress-head">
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
    <dl class="progress-metrics">
      <div class="progress-metric">
        <dt>已求值节点</dt>
        <dd>{{ formatCount(progress?.evaluated ?? 0) }}</dd>
      </div>
      <div class="progress-metric">
        <dt>剪枝节点</dt>
        <dd>{{ formatCount(progress?.pruned ?? 0) }}</dd>
      </div>
      <div class="progress-metric">
        <dt>当前最优期望</dt>
        <dd class="is-accent">{{ progress?.bestScore ? formatExpected(progress.bestScore) : '—' }}</dd>
      </div>
    </dl>
  </section>

  <p v-if="error" class="optimizer-alert is-error" role="alert">{{ error }}</p>

  <p
    v-if="hasNonMonotonicWarning"
    class="optimizer-alert is-warning"
    role="status"
  >{{ warningMessage || '检测到非单调效果，精确分支定界已关闭上界剪枝，可切换启发式高速预筛加速。' }}</p>
</template>

<style scoped>
.optimizer-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 12px;
  min-width: 0;
}

.optimizer-title-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 10px;
  min-width: 0;
}

.optimizer-title-group h2 {
  margin: 0;
  font-size: var(--font-control);
  font-weight: 700;
}

.objective-badge,
.baseline-badge,
.candidate-count-badge {
  display: inline-flex;
  align-items: center;
  min-height: var(--control-height-sm);
  padding: 0 8px;
  border-radius: var(--control-radius);
  font-size: var(--font-body);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.objective-badge {
  background: var(--element-anemo-light);
  color: var(--element-anemo-deep);
}

.baseline-badge {
  background: var(--surface);
  border: 1px solid var(--line);
  color: var(--ink);
}

.candidate-count-badge {
  background: var(--element-hydro-light);
  color: var(--element-hydro-deep);
}

.candidate-count-badge.is-low {
  background: var(--element-geo-light);
  color: var(--element-geo-deep);
}

.optimizer-head-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.optimizer-config {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
  padding-top: 12px;
  border-top: 1px solid var(--line);
  min-width: 0;
}

.config-block {
  display: grid;
  gap: 10px;
  padding: 12px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface);
  min-width: 0;
}

.config-block-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  min-width: 0;
}

.config-block-head h3 {
  margin: 0;
  color: var(--ink);
  font-size: var(--font-body);
  font-weight: 700;
}

.scope-and-mode-grid {
  display: grid;
  gap: 10px;
  min-width: 0;
}

.scope-toggles {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 16px;
  min-width: 0;
}

.toggle-item {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: var(--control-height-md);
  color: var(--ink);
  font-size: var(--font-body);
  font-weight: 600;
  cursor: pointer;
}

.scope-selects {
  display: grid;
  grid-template-columns: minmax(170px, 220px) minmax(0, 1fr);
  align-items: end;
  gap: 10px 14px;
  min-width: 0;
}

.inline-select-field,
.search-mode-field {
  display: grid;
  gap: 6px;
  min-width: 0;
}

.inline-select-field span,
.field-caption {
  color: var(--muted);
  font-size: var(--font-body);
  font-weight: 600;
}

.search-mode-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
  min-width: 0;
}

.search-mode-controls :deep(.choice-group) {
  flex: 1 1 240px;
  max-width: 340px;
  min-width: 0;
}

.prefilter-limit-field {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.prefilter-limit-field span {
  color: var(--muted);
  font-size: var(--font-body);
  font-weight: 600;
  white-space: nowrap;
}

.prefilter-limit-field input {
  width: 76px;
  text-align: center;
  font-variant-numeric: tabular-nums;
}

.optimizer-progress {
  display: grid;
  gap: 10px;
  padding: 12px;
  border: 1px solid var(--element-hydro-primary);
  border-radius: var(--control-radius);
  background: var(--element-hydro-light);
  min-width: 0;
}

.progress-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.progress-phase {
  color: var(--element-hydro-deep);
  font-size: var(--font-body);
  font-weight: 700;
}

.progress-percent {
  color: var(--element-hydro-deep);
  font-size: var(--font-control);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.progress-track {
  height: 10px;
  border-radius: 5px;
  background: var(--surface-raised);
  overflow: hidden;
}

.progress-track > i {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--element-hydro-primary);
  transition: width 140ms ease;
}

.progress-metrics {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
  margin: 0;
  min-width: 0;
}

.progress-metric {
  display: grid;
  gap: 2px;
  padding: 6px 8px;
  border-radius: var(--control-radius);
  background: var(--surface-raised);
  min-width: 0;
}

.progress-metric dt {
  color: var(--muted);
  font-size: var(--font-body);
}

.progress-metric dd {
  margin: 0;
  color: var(--ink);
  font-size: var(--font-control);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}

.progress-metric dd.is-accent {
  color: var(--element-anemo-deep);
}

.optimizer-alert {
  margin: 0;
  padding: 10px 12px;
  border-radius: var(--control-radius);
  font-size: var(--font-body);
  font-weight: 600;
  overflow-wrap: anywhere;
}

.optimizer-alert.is-error {
  border: 1px solid color-mix(in srgb, var(--element-pyro-primary) 45%, var(--line));
  background: var(--element-pyro-light);
  color: var(--element-pyro-deep);
}

.optimizer-alert.is-warning {
  border: 1px solid color-mix(in srgb, var(--element-geo-primary) 50%, var(--line));
  background: var(--element-geo-light);
  color: var(--element-geo-deep);
}

@media (max-width: 720px) {
  .scope-selects {
    grid-template-columns: minmax(0, 1fr);
  }

  .progress-metrics {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (prefers-reduced-motion: reduce) {
  .progress-track > i {
    transition: none;
  }
}
</style>
