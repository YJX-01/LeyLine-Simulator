<script setup lang="ts">
import { computed } from 'vue';
import type { AnalysisSourceKind } from '../../entities/project/analysis/types';
import type { OptimizationCandidateView } from './types';
import { formatExpected } from '../../entities/combat';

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
  <section
    class="library-section ui-status-banner an-preview-banner preview-banner"
    data-tone="hydro"
    aria-label="候选方案对比"
  >
    <div class="ui-control-row preview-meta">
      <strong class="preview-title">{{ titleText }}</strong>
      <span class="preview-stat">
        {{ damageLabel }} {{ formatExpected(candidate.expectedDamage) }}
        <template v-if="formatPreviewDelta(candidate)">
          {{ ' ' }}{{ formatPreviewDelta(candidate) }}
        </template>
      </span>
    </div>
    <div class="ui-control-row preview-actions">
      <button
        type="button"
        class="ui-action soft"
        data-accent="anemo"
        data-size="md"
        @click="emit('apply', candidate)"
      >{{ applyLabel || '应用到计算器' }}</button>
      <button
        type="button"
        class="ui-action soft"
        data-accent="hydro"
        data-size="md"
        @click="emit('exit')"
      >退出对比</button>
    </div>
  </section>
</template>
