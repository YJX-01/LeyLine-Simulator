<script setup lang="ts">
import { computed } from 'vue';
import type { AnalysisSourceKind } from '../../entities/project/analysis/types';
import type { OptimizationCandidateView } from './types';
import { formatExpected } from '../../entities/combat';
import UiBanner from '../../shared/ui/UiBanner.vue';
import UiButton from '../../shared/ui/UiButton.vue';

const props = withDefaults(defineProps<{
  candidate: OptimizationCandidateView;
  applyLabel?: string;
  source?: AnalysisSourceKind;
  isTeam?: boolean;
}>(), {
  applyLabel: undefined,
  source: 'calculator',
  isTeam: undefined,
});

const emit = defineEmits<{
  apply: [candidate: OptimizationCandidateView];
  exit: [];
}>();

const isTeamCandidate = computed(() =>
  props.isTeam ?? Boolean(props.candidate.actors && props.candidate.actors.length > 1),
);
const titleText = computed(() =>
  isTeamCandidate.value
    ? `正在对比第 ${props.candidate.rank} 名整队方案`
    : `正在对比第 ${props.candidate.rank} 名候选方案`,
);
const damageLabel = computed(() => (props.source === 'timeline' ? '目标期望总伤' : '期望伤害'));

function formatPreviewDelta(candidate: OptimizationCandidateView): string {
  if (candidate.delta == null || candidate.deltaPercent == null) return '';
  const sign = candidate.delta > 0 ? '+' : '';
  const pct = candidate.deltaPercent * 100;
  const normalized = Math.abs(pct) < 0.005 ? 0 : pct;
  return `${sign}${formatExpected(candidate.delta)}（${sign}${normalized.toFixed(2)}%）`;
}
</script>

<template>
  <UiBanner
    as="section"
    variant="preview"
    tone="info"
    class="an-preview-banner"
    aria-label="候选方案对比"
  >
    <strong class="preview-title">{{ titleText }}</strong>
    <span class="ui-tabular preview-stat">
      {{ damageLabel }} {{ formatExpected(candidate.expectedDamage) }}
      <template v-if="formatPreviewDelta(candidate)">
        {{ ' ' }}{{ formatPreviewDelta(candidate) }}
      </template>
    </span>
    <template #actions>
      <UiButton
        variant="soft"
        tone="primary"
        size="md"
        @click="emit('apply', candidate)"
      >{{ applyLabel || '应用到计算器' }}</UiButton>
      <UiButton
        variant="soft"
        tone="info"
        size="md"
        @click="emit('exit')"
      >退出对比</UiButton>
    </template>
  </UiBanner>
</template>
