<script setup lang="ts">
import { computed } from 'vue';
import type { Build } from '@leyline/schema';
import type {
  AnalysisSourceKind,
  ArtifactOptimizationResult,
  OptimizationCandidateView,
} from '../../domain/analysis/types';
import OptimizerCandidateCard from './OptimizerCandidateCard.vue';
import { formatCount } from './optimizer-view-model';

const props = defineProps<{
  result: ArtifactOptimizationResult | null;
  setNameMap: ReadonlyMap<string, string>;
  artifactMain?: Build['artifactMain'];
  favoriteLevels?: Readonly<Record<string, number>>;
  source?: AnalysisSourceKind;
}>();

const emit = defineEmits<{
  compare: [candidate: OptimizationCandidateView, result: ArtifactOptimizationResult];
  apply: [candidate: OptimizationCandidateView, result: ArtifactOptimizationResult];
  'save-combination': [candidate: OptimizationCandidateView, result: ArtifactOptimizationResult, actorId?: string];
  'save-loadout': [candidate: OptimizationCandidateView, result: ArtifactOptimizationResult, actorId?: string];
}>();

const emptyStateTitle = computed(() => {
  if (!props.result) return '';
  if (props.result.status === 'aborted') return '已停止计算';
  if (props.result.status === 'unsupported') return '暂不支持当前优化目标';
  return '未找到满足条件的圣遗物组合';
});

function onSaveCombination(candidate: OptimizationCandidateView, actorId?: string) {
  if (props.result) emit('save-combination', candidate, props.result, actorId);
}

function onSaveLoadout(candidate: OptimizationCandidateView, actorId?: string) {
  if (props.result) emit('save-loadout', candidate, props.result, actorId);
}
</script>

<template>
  <div
    v-if="result && result.status !== 'completed'"
    class="optimizer-empty-state"
    :role="result.status === 'unsupported' ? 'alert' : 'status'"
  >
    <h3>{{ emptyStateTitle }}</h3>
    <p v-if="result.message">{{ result.message }}</p>
  </div>

  <section
    v-else-if="result && result.status === 'completed' && result.candidates.length"
    class="optimizer-results"
    aria-label="优化结果列表"
  >
    <div class="results-summary-bar">
      <h3>Top-{{ result.candidates.length }} 候选方案</h3>
      <div class="results-stats">
        <span class="stat-pill">耗时 {{ formatCount(result.stats.elapsedMs) }} ms</span>
        <span class="stat-pill">求值 {{ formatCount(result.stats.evaluated) }} 次</span>
        <span class="stat-pill">剪枝 {{ formatCount(result.stats.pruned) }} 次</span>
      </div>
    </div>

    <ol class="candidate-list">
      <OptimizerCandidateCard
        v-for="candidate in result.candidates"
        :key="candidate.key"
        :candidate="candidate"
        :set-name-map="setNameMap"
        :artifact-main="artifactMain"
        :favorite-levels="favoriteLevels"
        :source="source"
        @compare="emit('compare', $event, result)"
        @apply="emit('apply', $event, result)"
        @save-combination="onSaveCombination"
        @save-loadout="onSaveLoadout"
      />
    </ol>
  </section>
</template>

<style scoped>
.optimizer-empty-state {
  display: grid;
  gap: 6px;
  padding: 20px 16px;
  border: 1px dashed var(--line);
  border-radius: var(--control-radius);
  background: var(--surface);
  text-align: center;
}

.optimizer-empty-state h3 {
  margin: 0;
  font-size: var(--font-control);
  font-weight: 700;
  color: var(--ink);
}

.optimizer-empty-state p {
  margin: 0;
  font-size: var(--font-body);
  color: var(--muted);
}

.optimizer-results {
  display: grid;
  gap: 12px;
  padding-top: 12px;
  border-top: 1px solid var(--line);
  min-width: 0;
}

.results-summary-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  min-width: 0;
}

.results-summary-bar h3 {
  margin: 0;
  font-size: var(--font-control);
  font-weight: 700;
}

.results-stats {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.stat-pill {
  display: inline-flex;
  align-items: center;
  min-height: var(--control-height-sm);
  padding: 0 8px;
  border-radius: var(--control-radius);
  background: var(--surface);
  border: 1px solid var(--line);
  color: var(--ink);
  font-size: var(--font-body);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.candidate-list {
  display: grid;
  gap: 12px;
  margin: 0;
  padding: 0;
  list-style: none;
  min-width: 0;
}
</style>
