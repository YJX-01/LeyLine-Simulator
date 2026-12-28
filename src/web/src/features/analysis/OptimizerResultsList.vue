<script setup lang="ts">
import { computed } from 'vue';
import type { Build } from '@leyline/schema';
import type { AnalysisSourceKind } from '../../entities/project/analysis/types';
import type {
  ArtifactOptimizationResult,
  OptimizationCandidateView,
} from './types';
import OptimizerCandidateCard from './OptimizerCandidateCard.vue';
import UiBadge from '../../shared/ui/UiBadge.vue';
import UiBanner from '../../shared/ui/UiBanner.vue';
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
  <UiBanner
    v-if="result && result.status !== 'completed'"
    variant="empty"
    class="an-empty optimizer-empty-state"
    :role="result.status === 'unsupported' ? 'alert' : 'status'"
  >
    <h3>{{ emptyStateTitle }}</h3>
    <p v-if="result.message">{{ result.message }}</p>
  </UiBanner>

  <section
    v-else-if="result && result.status === 'completed' && result.candidates.length"
    class="ui-section-stack ui-stack"
    data-gap="lg"
    aria-label="优化结果列表"
  >
    <div class="ui-split">
      <h3>Top-{{ result.candidates.length }} 候选方案</h3>
      <div class="ui-cluster" data-gap="sm">
        <UiBadge class="stat-pill">耗时 {{ formatCount(result.stats.elapsedMs) }} ms</UiBadge>
        <UiBadge class="stat-pill">求值 {{ formatCount(result.stats.evaluated) }} 次</UiBadge>
        <UiBadge class="stat-pill">剪枝 {{ formatCount(result.stats.pruned) }} 次</UiBadge>
      </div>
    </div>

    <ol class="ui-plain-list ui-stack" data-gap="lg">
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
