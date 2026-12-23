<script setup lang="ts">
import { computed } from 'vue';
import type { MultiplierDiffResult } from '@leyline/engine';
import { damageNumber } from '../../domain/calculator/factors';

const props = defineProps<{
  diff: MultiplierDiffResult;
}>();

const bucketToneToElement: Record<MultiplierDiffResult['buckets'][number]['tone'], string> = {
  base: 'anemo',
  bonus: 'pyro',
  crit: 'geo',
  defense: 'hydro',
  resistance: 'cryo',
  reaction: 'electro',
  elevation: 'dendro',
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
  <div class="ui-section-stack an-subblock an-diff-table">
    <div class="ui-panel-head subblock-head">
      <h3 class="subblock-title">乘区涨跌对比</h3>
      <span
        class="ui-tone-chip analysis-badge"
        :data-tone="diff.totalRatioChange >= 0 ? 'anemo' : 'pyro'"
        :title="diffTotalTooltip(diff)"
      >总提升 {{ formatSignedPercent(diff.totalRatioChange) }}</span>
    </div>

    <ul class="ui-plain-list diff-list">
      <li
        v-for="bucket in diff.buckets"
        :key="bucket.id"
        class="diff-row"
        :title="bucketTooltip(bucket)"
      >
        <span
          class="diff-label"
          :class="`tone-${bucketToneToElement[bucket.tone] ?? 'anemo'}`"
          :data-tone="bucketToneToElement[bucket.tone] ?? 'anemo'"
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
          class="diff-value"
          :class="{
            'is-positive': bucket.ratioChange > 0,
            'is-negative': bucket.ratioChange < 0,
          }"
        >{{ formatSignedPercent(bucket.ratioChange) }}</strong>
      </li>
    </ul>
  </div>
</template>
