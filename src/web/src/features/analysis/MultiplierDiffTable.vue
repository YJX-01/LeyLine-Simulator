<script setup lang="ts">
import { computed } from 'vue';
import type { MultiplierDiffResult } from '@leyline/engine';
import { damageNumber } from '../../shared/lib/formula-tree';
import type { UiCategory } from '../../shared/ui/ui-types';
import UiBadge from '../../shared/ui/UiBadge.vue';

const props = defineProps<{
  diff: MultiplierDiffResult;
}>();

const bucketToneToCategory: Record<MultiplierDiffResult['buckets'][number]['tone'], UiCategory> = {
  base: 'cat-1',
  defense: 'cat-2',
  bonus: 'cat-3',
  reaction: 'cat-4',
  crit: 'cat-5',
  elevation: 'cat-6',
  resistance: 'cat-7',
};

function formatSignedPercent(value: number | null | undefined, decimals = 2): string {
  if (value == null || !Number.isFinite(value)) return '—';
  const pct = value * 100;
  const threshold = 0.5 * 10 ** -decimals;
  const normalized = Math.abs(pct) < threshold ? 0 : pct;
  const sign = normalized >= 0 ? '+' : '';
  return `${sign}${normalized.toFixed(decimals)}%`;
}

const maxAbsDiffChange = computed(() => {
  let max = 0;
  for (const bucket of props.diff.buckets) {
    if (Number.isFinite(bucket.ratioChange)) {
      max = Math.max(max, Math.abs(bucket.ratioChange));
    }
  }
  return max;
});

function divergingBarStyle(ratioChange: number): Record<string, string> {
  if (!Number.isFinite(ratioChange) || ratioChange === 0 || maxAbsDiffChange.value <= 0) {
    return { left: '50%', width: '0%' };
  }
  const halfPct = Math.min(50, (Math.abs(ratioChange) / maxAbsDiffChange.value) * 50);
  if (ratioChange > 0) {
    return {
      left: '50%',
      width: `${halfPct}%`,
    };
  }
  return {
    left: `${50 - halfPct}%`,
    width: `${halfPct}%`,
  };
}

function diffTotalTooltip(diffResult: MultiplierDiffResult): string {
  return `基准 ${damageNumber(diffResult.baselineDamage)} → 候选 ${damageNumber(diffResult.candidateDamage)}（${formatSignedPercent(diffResult.totalRatioChange, 4)}）`;
}

function bucketTooltip(bucket: MultiplierDiffResult['buckets'][number]): string {
  return `${bucket.label}：${damageNumber(bucket.baselineValue)} → ${damageNumber(bucket.candidateValue)}（${formatSignedPercent(bucket.ratioChange, 4)}）`;
}
</script>

<template>
  <div class="ui-section-stack ui-stack" data-gap="md">
    <div class="ui-split">
      <h3 class="subblock-title">乘区涨跌对比</h3>
      <UiBadge
        variant="outline"
        :tone="diff.totalRatioChange >= 0 ? 'primary' : 'danger'"
        :title="diffTotalTooltip(diff)"
      >总提升 {{ formatSignedPercent(diff.totalRatioChange) }}</UiBadge>
    </div>

    <ul class="ui-plain-list">
      <li
        v-for="bucket in diff.buckets"
        :key="bucket.id"
        class="diff-row"
        :title="bucketTooltip(bucket)"
      >
        <span
          class="diff-label"
          :data-category="bucketToneToCategory[bucket.tone] ?? 'cat-1'"
        >
          <span class="bucket-dot" aria-hidden="true" />
          <span>{{ bucket.label }}</span>
        </span>
        <span class="diff-track" aria-hidden="true">
          <span class="diff-zero-line" />
          <i
            class="diff-bar"
            :class="bucket.ratioChange >= 0 ? 'is-positive' : 'is-negative'"
            :style="divergingBarStyle(bucket.ratioChange)"
          />
        </span>
        <strong
          class="ui-tabular diff-value"
          :class="{
            'is-positive': bucket.ratioChange > 0,
            'is-negative': bucket.ratioChange < 0,
          }"
        >{{ formatSignedPercent(bucket.ratioChange) }}</strong>
      </li>
    </ul>
  </div>
</template>
