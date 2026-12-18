<script setup lang="ts">
import type { OptimizationCandidateView } from '../../domain/analysis/types';
import { formatExpected } from '../../domain/calculator';

defineProps<{
  candidate: OptimizationCandidateView;
  applyLabel?: string;
}>();

const emit = defineEmits<{
  apply: [candidate: OptimizationCandidateView];
  exit: [];
}>();

function formatPreviewDelta(candidate: OptimizationCandidateView): string {
  if (candidate.delta == null || candidate.deltaPercent == null) return '';
  const sign = candidate.delta > 0 ? '+' : '';
  const pct = candidate.deltaPercent * 100;
  const normalized = Math.abs(pct) < 0.005 ? 0 : pct;
  return `${sign}${formatExpected(candidate.delta)}（${sign}${normalized.toFixed(2)}%）`;
}
</script>

<template>
  <section class="library-section preview-banner" aria-label="候选方案对比">
    <div class="preview-meta">
      <strong class="preview-title">正在对比第 {{ candidate.rank }} 名候选方案</strong>
      <span class="preview-stat">
        期望伤害 {{ formatExpected(candidate.expectedDamage) }}
        <template v-if="formatPreviewDelta(candidate)">
          {{ ' ' }}{{ formatPreviewDelta(candidate) }}
        </template>
      </span>
    </div>
    <div class="preview-actions">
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

<style scoped>
.preview-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 16px;
  border-color: color-mix(in srgb, var(--element-hydro-primary) 45%, var(--line));
  background: color-mix(in srgb, var(--element-hydro-light) 55%, var(--surface-raised));
}

.preview-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 14px;
  min-width: 0;
}

.preview-title {
  color: var(--element-hydro-deep);
  font-size: var(--font-control);
}

.preview-stat {
  color: var(--ink);
  font-size: var(--font-body);
  font-variant-numeric: tabular-nums;
}

.preview-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
</style>
