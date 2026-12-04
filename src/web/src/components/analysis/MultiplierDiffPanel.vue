<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { CritBalanceSummary, MultiplierDiffResult } from '@leyline/engine';
import { damageNumber } from '../../domain/calculator/factors';
import type { FormulaNode } from '../../domain/shared/formula-tree';
import { formatCritical, formatExpected } from '../../domain/calculator/presentation';
import DisclosureHeading from '../DisclosureHeading.vue';
import FormulaDrilldown from '../FormulaDrilldown.vue';

const props = withDefaults(defineProps<{
  critBalance?: CritBalanceSummary | null;
  diff?: MultiplierDiffResult | null;
  formulaTree?: FormulaNode | null;
  loading?: boolean;
}>(), {
  critBalance: null,
  diff: null,
  formulaTree: null,
  loading: false,
});

const formulaExpanded = ref(false);
const selectedIds = ref<string[]>([]);
const lastRootId = ref('');

watch(
  () => props.formulaTree?.id,
  nextId => {
    if (!nextId) return;
    if (lastRootId.value && lastRootId.value !== nextId) {
      selectedIds.value = [];
    }
    lastRootId.value = nextId;
  },
);

const bucketToneToElement: Record<MultiplierDiffResult['buckets'][number]['tone'], string> = {
  base: 'anemo',
  bonus: 'pyro',
  crit: 'geo',
  defense: 'hydro',
  resistance: 'cryo',
  reaction: 'electro',
  elevation: 'dendro',
};

const hasContent = computed(() =>
  Boolean(props.critBalance || props.diff?.buckets.length || props.formulaTree),
);

function formatRatioPercent(value: number | null | undefined, decimals = 1): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return `${(value * 100).toFixed(decimals)}%`;
}

function formatSignedPercent(value: number | null | undefined, decimals = 2): string {
  if (value == null || !Number.isFinite(value)) return '—';
  const pct = value * 100;
  const threshold = 0.5 * 10 ** -decimals;
  const normalized = Math.abs(pct) < threshold ? 0 : pct;
  const sign = normalized >= 0 ? '+' : '';
  return `${sign}${normalized.toFixed(decimals)}%`;
}

const critPairText = computed(() => {
  const cb = props.critBalance;
  if (!cb) return '—';
  const rate = cb.effectiveCritRate ?? cb.critRate;
  return `${formatRatioPercent(rate, 1)} / ${formatRatioPercent(cb.critDamage, 1)}`;
});

const critPairTooltip = computed(() => {
  const cb = props.critBalance;
  if (!cb) return undefined;
  const parts: string[] = [];
  if (cb.critRate != null && Number.isFinite(cb.critRate)) {
    parts.push(`面板暴击率 ${formatRatioPercent(cb.critRate, 2)}`);
  }
  if (cb.effectiveCritRate != null && Number.isFinite(cb.effectiveCritRate) && cb.effectiveCritRate !== cb.critRate) {
    parts.push(`有效暴击率 ${formatRatioPercent(cb.effectiveCritRate, 2)}`);
  }
  if (cb.critDamage != null && Number.isFinite(cb.critDamage)) {
    parts.push(`暴击伤害 ${formatRatioPercent(cb.critDamage, 2)}`);
  }
  return parts.length ? parts.join('，') : undefined;
});

const optimalPairText = computed(() => {
  const cb = props.critBalance;
  if (!cb || cb.optimalCritRate == null || cb.optimalCritDamage == null) return '—';
  return `${formatRatioPercent(cb.optimalCritRate, 1)} / ${formatRatioPercent(cb.optimalCritDamage, 1)}`;
});

const optimalPairTooltip = computed(() => {
  const cb = props.critBalance;
  if (!cb || cb.optimalCritRate == null || cb.optimalCritDamage == null) return undefined;
  return `同分参考配比：暴击率 ${formatRatioPercent(cb.optimalCritRate, 2)} / 暴击伤害 ${formatRatioPercent(cb.optimalCritDamage, 2)}`;
});

const efficiencyText = computed(() =>
  formatRatioPercent(props.critBalance?.efficiency, 2),
);

const efficiencyTooltip = computed(() => {
  const eff = props.critBalance?.efficiency;
  if (eff == null || !Number.isFinite(eff)) return undefined;
  return `当前期望与同分参考期望比值：${formatRatioPercent(eff, 4)}`;
});

const critBarGeometry = computed(() => {
  const cb = props.critBalance;
  if (!cb) return null;
  const values = [cb.nonCritDamage, cb.expectedDamage, cb.critDamageValue]
    .filter((value): value is number => value != null && Number.isFinite(value) && value >= 0);
  const maxVal = values.length ? Math.max(...values) : 0;
  const toPos = (value: number | null | undefined): number | null => {
    if (value == null || !Number.isFinite(value) || maxVal <= 0) return null;
    return Math.max(0, Math.min(100, (value / maxVal) * 100));
  };
  const nonCritPos = toPos(cb.nonCritDamage);
  const expectedPos = toPos(cb.expectedDamage);
  const critPos = toPos(cb.critDamageValue);
  const spanPoints = [nonCritPos, expectedPos, critPos].filter((pos): pos is number => pos !== null);
  const spanStart = spanPoints.length ? Math.min(...spanPoints) : 0;
  const spanEnd = spanPoints.length ? Math.max(...spanPoints) : 0;
  return {
    nonCritPos,
    expectedPos,
    critPos,
    spanStart,
    spanWidth: Math.max(0, spanEnd - spanStart),
  };
});

const nonCritSingleDistinct = computed(() => {
  const cb = props.critBalance;
  if (!cb) return false;
  return cb.expectedDamage != null
    && cb.critDamageValue != null
    && Math.abs(cb.expectedDamage - cb.critDamageValue) > 0.5;
});

const maxAbsDiffChange = computed(() => {
  const buckets = props.diff?.buckets ?? [];
  let max = 0;
  for (const bucket of buckets) {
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

function exactDamageTooltip(value: number | null | undefined): string | undefined {
  if (value == null || !Number.isFinite(value)) return undefined;
  return `精确值：${damageNumber(value)}`;
}

function diffTotalTooltip(diffResult: MultiplierDiffResult): string {
  return `基准 ${damageNumber(diffResult.baselineDamage)} → 候选 ${damageNumber(diffResult.candidateDamage)}（${formatSignedPercent(diffResult.totalRatioChange, 4)}）`;
}

function bucketTooltip(bucket: MultiplierDiffResult['buckets'][number]): string {
  return `${bucket.label}：${damageNumber(bucket.baselineValue)} → ${damageNumber(bucket.candidateValue)}（${formatSignedPercent(bucket.ratioChange, 4)}）`;
}
</script>

<template>
  <section class="library-section analysis-panel" aria-label="乘区归因与双暴">
    <header class="analysis-panel-head">
      <h2>乘区归因与双暴</h2>
      <div class="head-badges">
        <span v-if="loading" class="library-page-status" role="status">计算中</span>
        <span v-if="diff?.buckets.length" class="analysis-badge is-hydro">对比基准已启用</span>
        <template v-if="critBalance">
          <span v-if="!critBalance.crittable" class="analysis-badge">不参与暴击</span>
          <span v-else-if="critBalance.guaranteedCrit" class="analysis-badge is-geo">必定暴击</span>
        </template>
      </div>
    </header>

    <p v-if="!hasContent" class="analysis-empty" :role="loading ? 'status' : undefined">
      {{ loading ? '正在计算…' : '暂无乘区归因数据' }}
    </p>

    <template v-else>
      <div v-if="critBalance" class="analysis-subblock">
        <h3 class="subblock-title">双暴配比与伤害区间</h3>

        <template v-if="critBalance.crittable">
          <dl class="crit-metrics">
            <div class="crit-metric" :title="critPairTooltip">
              <dt>当前双暴</dt>
              <dd>{{ critPairText }}</dd>
            </div>
            <div class="crit-metric" :title="optimalPairTooltip">
              <dt>同分参考配比</dt>
              <dd>{{ optimalPairText }}</dd>
            </div>
            <div class="crit-metric" :title="efficiencyTooltip">
              <dt>配比效率</dt>
              <dd class="is-accent">{{ efficiencyText }}</dd>
            </div>
          </dl>

          <div v-if="critBarGeometry" class="crit-range-block">
            <div class="crit-range-track" aria-hidden="true">
              <span
                class="crit-range-span"
                :style="{
                  left: `${critBarGeometry.spanStart}%`,
                  width: `${critBarGeometry.spanWidth}%`,
                }"
              />
              <span
                v-if="critBarGeometry.nonCritPos !== null"
                class="crit-marker is-noncrit"
                :style="{ left: `${critBarGeometry.nonCritPos}%` }"
              />
              <span
                v-if="critBarGeometry.expectedPos !== null"
                class="crit-marker is-expected"
                :style="{ left: `${critBarGeometry.expectedPos}%` }"
              />
              <span
                v-if="critBarGeometry.critPos !== null"
                class="crit-marker is-crit"
                :style="{ left: `${critBarGeometry.critPos}%` }"
              />
            </div>
            <dl class="crit-range-readout">
              <div class="range-item is-noncrit" :title="exactDamageTooltip(critBalance.nonCritDamage)">
                <dt><span class="marker-dot" aria-hidden="true" />未暴击</dt>
                <dd>{{ formatCritical(critBalance.nonCritDamage) }}</dd>
              </div>
              <div class="range-item is-expected" :title="exactDamageTooltip(critBalance.expectedDamage)">
                <dt><span class="marker-dot" aria-hidden="true" />期望</dt>
                <dd>{{ formatExpected(critBalance.expectedDamage) }}</dd>
              </div>
              <div class="range-item is-crit" :title="exactDamageTooltip(critBalance.critDamageValue)">
                <dt><span class="marker-dot" aria-hidden="true" />暴击</dt>
                <dd>{{ formatCritical(critBalance.critDamageValue) }}</dd>
              </div>
            </dl>
          </div>
        </template>

        <dl v-else class="crit-metrics is-noncrit-summary">
          <div
            class="crit-metric"
            :title="exactDamageTooltip(critBalance.expectedDamage ?? critBalance.critDamageValue)"
          >
            <dt>期望伤害</dt>
            <dd class="is-accent">{{ formatExpected(critBalance.expectedDamage ?? critBalance.critDamageValue) }}</dd>
          </div>
          <div
            v-if="nonCritSingleDistinct"
            class="crit-metric"
            :title="exactDamageTooltip(critBalance.critDamageValue)"
          >
            <dt>命中伤害</dt>
            <dd>{{ formatCritical(critBalance.critDamageValue) }}</dd>
          </div>
        </dl>
      </div>

      <div v-if="diff?.buckets.length" class="analysis-subblock">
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

      <div v-if="formulaTree" class="analysis-subblock">
        <DisclosureHeading
          title="乘区明细"
          controls="analysis-formula-tree"
          :expanded="formulaExpanded"
          @toggle="formulaExpanded = !formulaExpanded"
        />
        <div v-show="formulaExpanded" id="analysis-formula-tree" class="formula-wrap">
          <FormulaDrilldown :node="formulaTree" v-model:selected-ids="selectedIds" />
        </div>
      </div>
    </template>
  </section>
</template>

<style scoped>
.analysis-panel {
  display: grid;
  gap: 14px;
  align-content: start;
  min-width: 0;
}

.tone-anemo { --tone-primary: var(--element-anemo-primary); }
.tone-pyro { --tone-primary: var(--element-pyro-primary); }
.tone-geo { --tone-primary: var(--element-geo-primary); }
.tone-hydro { --tone-primary: var(--element-hydro-primary); }
.tone-cryo { --tone-primary: var(--element-cryo-primary); }
.tone-electro { --tone-primary: var(--element-electro-primary); }
.tone-dendro { --tone-primary: var(--element-dendro-primary); }

.analysis-panel-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  min-width: 0;
}

.analysis-panel-head h2 {
  margin: 0;
  font-size: var(--font-control);
  font-weight: 700;
}

.head-badges {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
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

.analysis-badge.is-hydro {
  border-color: var(--element-hydro-primary);
  background: var(--element-hydro-light);
  color: var(--element-hydro-deep);
}

.analysis-badge.is-geo {
  border-color: var(--element-geo-primary);
  background: var(--element-geo-light);
  color: var(--element-geo-deep);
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

.analysis-empty {
  margin: 0;
  padding: 16px;
  border: 1px dashed var(--line);
  border-radius: var(--control-radius);
  background: var(--surface);
  color: var(--muted);
  font-size: var(--font-body);
  text-align: center;
}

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

.crit-metrics {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
  margin: 0;
  min-width: 0;
}

.crit-metrics.is-noncrit-summary {
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 160px), 1fr));
}

.crit-metric {
  display: grid;
  gap: 4px;
  min-width: 0;
  padding: 8px 10px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface);
}

.crit-metric dt {
  color: var(--muted);
  font-size: var(--font-body);
}

.crit-metric dd {
  margin: 0;
  color: var(--ink);
  font-size: var(--font-control);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}

.crit-metric dd.is-accent {
  color: var(--element-anemo-deep);
}

.crit-range-block {
  display: grid;
  gap: 10px;
  min-width: 0;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface);
}

.crit-range-track {
  position: relative;
  height: 10px;
  margin-inline: 6px;
  border-radius: 5px;
  background: var(--neutral-line);
}

.crit-range-span {
  position: absolute;
  top: 0;
  bottom: 0;
  border-radius: inherit;
  background: linear-gradient(90deg, var(--element-hydro-light), var(--element-anemo-light), var(--element-pyro-light));
  border: 1px solid color-mix(in srgb, var(--element-geo-primary) 50%, var(--line));
}

.crit-marker {
  position: absolute;
  top: 50%;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  border: 2px solid var(--surface-raised);
  transform: translate(-50%, -50%);
}

.crit-marker.is-noncrit {
  background: var(--element-hydro-primary);
}

.crit-marker.is-expected {
  width: 14px;
  height: 14px;
  background: var(--element-anemo-deep);
}

.crit-marker.is-crit {
  background: var(--element-pyro-deep);
}

.crit-range-readout {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
  margin: 0;
  min-width: 0;
}

.range-item {
  display: grid;
  gap: 2px;
  min-width: 0;
}

.range-item dt {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--muted);
  font-size: var(--font-body);
}

.marker-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex: none;
}

.range-item.is-noncrit .marker-dot { background: var(--element-hydro-primary); }
.range-item.is-expected .marker-dot { background: var(--element-anemo-deep); }
.range-item.is-crit .marker-dot { background: var(--element-pyro-deep); }

.range-item dd {
  margin: 0;
  font-size: var(--font-control);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}

.range-item.is-noncrit dd { color: var(--element-hydro-deep); }
.range-item.is-expected dd { color: var(--element-anemo-deep); }
.range-item.is-crit dd { color: var(--element-pyro-deep); }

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

.formula-wrap {
  min-width: 0;
}

@media (max-width: 640px) {
  .crit-metrics {
    grid-template-columns: minmax(0, 1fr);
  }

  .crit-range-readout {
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 88px), 1fr));
  }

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
