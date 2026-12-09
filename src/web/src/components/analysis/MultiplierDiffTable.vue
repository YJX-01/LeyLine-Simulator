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
  <div class="analysis-subblock">
    <div class="subblock-head">
      <h3 class="subblock-title">乘区涨跌对比</h3>
      <span
        class="analysis-badge"
        :class="diff.totalRatioChange >= 0 ? 'is-anemo' : 'is-pyro'"
        :title="diffTotalTooltip(diff)"
      >总提升 {{ formatSignedPercent(diff.totalRatioChange) }}</span>
    </div>

    <ul class="diff-list">
      <li
        v-for="bucket in diff.buckets"
        :key="bucket.id"
        class="diff-row"
        :title="bucketTooltip(bucket)"
      >
        <span class="diff-label" :class="`tone-${bucketToneToElement[bucket.tone] ?? 'anemo'}`">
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

<style scoped>
.tone-anemo { --tone-primary: var(--element-anemo-primary); }
.tone-pyro { --tone-primary: var(--element-pyro-primary); }
.tone-geo { --tone-primary: var(--element-geo-primary); }
.tone-hydro { --tone-primary: var(--element-hydro-primary); }
.tone-cryo { --tone-primary: var(--element-cryo-primary); }
.tone-electro { --tone-primary: var(--element-electro-primary); }
.tone-dendro { --tone-primary: var(--element-dendro-primary); }

.analysis-subblock {
  display: grid;
  gap: 10px;
  min-width: 0;
  padding-top: 12px;
  border-top: 1px solid var(--line);
}

.subblock-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}

.subblock-title {
  margin: 0;
  color: var(--ink);
  font-size: var(--font-body);
  font-weight: 700;
}

.analysis-badge {
  display: inline-flex;
  align-items: center;
  min-height: 24px;
  padding: 0 8px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface);
  color: var(--muted);
  font-size: var(--font-body);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.analysis-badge.is-anemo {
  border-color: var(--element-anemo-primary);
  background: var(--element-anemo-light);
  color: var(--element-anemo-deep);
}

.analysis-badge.is-pyro {
  border-color: var(--element-pyro-primary);
  background: var(--element-pyro-light);
  color: var(--element-pyro-deep);
}

.diff-list {
  display: grid;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
  min-width: 0;
}

.diff-row {
  display: grid;
  grid-template-columns: minmax(88px, 130px) minmax(110px, 1fr) 76px;
  align-items: center;
  gap: 8px 12px;
  min-width: 0;
  padding: 7px 10px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface);
}

.diff-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  font-size: var(--font-body);
  font-weight: 600;
  color: var(--ink);
  overflow-wrap: anywhere;
}

.bucket-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--tone-primary);
  flex: none;
}

.diff-track {
  position: relative;
  height: 12px;
  min-width: 0;
  border-radius: 6px;
  background: var(--neutral-canvas);
  border: 1px solid var(--line);
  overflow: hidden;
}

.diff-zero-line {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 50%;
  width: 1px;
  background: var(--muted);
  z-index: 1;
}

.diff-bar {
  position: absolute;
  top: 1px;
  bottom: 1px;
  border-radius: 4px;
  transition: width 160ms ease, left 160ms ease;
}

.diff-bar.is-positive {
  background: var(--element-anemo-primary);
}

.diff-bar.is-negative {
  background: var(--element-pyro-primary);
}

.diff-value {
  color: var(--muted);
  font-size: var(--font-body);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  text-align: right;
  white-space: nowrap;
}

.diff-value.is-positive {
  color: var(--element-anemo-deep);
}

.diff-value.is-negative {
  color: var(--element-pyro-deep);
}

@media (max-width: 640px) {
  .diff-row {
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 6px 8px;
  }

  .diff-track {
    grid-column: 1 / -1;
    grid-row: 2;
  }
}

@media (prefers-reduced-motion: reduce) {
  .diff-bar {
    transition: none;
  }
}
</style>
