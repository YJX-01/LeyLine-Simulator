<script setup lang="ts">
import { computed } from 'vue';
import type { CritBalanceSummary } from '@leyline/engine';
import { damageNumber } from '../../domain/calculator/factors';
import {
  damageVisualAttrs,
  formatCritical,
  formatExpected,
  type DamageNumberVisual,
} from '../../domain/calculator';

const props = defineProps<{
  critBalance: CritBalanceSummary;
  damageVisual?: DamageNumberVisual;
}>();

function formatRatioPercent(value: number | null | undefined, decimals = 1): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return `${(value * 100).toFixed(decimals)}%`;
}

function exactDamageTooltip(value: number | null | undefined): string | undefined {
  if (value == null || !Number.isFinite(value)) return undefined;
  return `精确值：${damageNumber(value)}`;
}

const critPairText = computed(() => {
  const cb = props.critBalance;
  const rate = cb.effectiveCritRate ?? cb.critRate;
  return `${formatRatioPercent(rate, 1)} / ${formatRatioPercent(cb.critDamage, 1)}`;
});

const critPairTooltip = computed(() => {
  const cb = props.critBalance;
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
  if (cb.optimalCritRate == null || cb.optimalCritDamage == null) return '—';
  return `${formatRatioPercent(cb.optimalCritRate, 1)} / ${formatRatioPercent(cb.optimalCritDamage, 1)}`;
});

const optimalPairTooltip = computed(() => {
  const cb = props.critBalance;
  if (cb.optimalCritRate == null || cb.optimalCritDamage == null) return undefined;
  return `同分参考配比：暴击率 ${formatRatioPercent(cb.optimalCritRate, 2)} / 暴击伤害 ${formatRatioPercent(cb.optimalCritDamage, 2)}`;
});

const efficiencyText = computed(() =>
  formatRatioPercent(props.critBalance.efficiency, 2),
);

const efficiencyTooltip = computed(() => {
  const eff = props.critBalance.efficiency;
  if (eff == null || !Number.isFinite(eff)) return undefined;
  return `当前期望与同分参考期望比值：${formatRatioPercent(eff, 4)}`;
});

const critBarGeometry = computed(() => {
  const cb = props.critBalance;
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
  return cb.expectedDamage != null
    && cb.critDamageValue != null
    && Math.abs(cb.expectedDamage - cb.critDamageValue) > 0.5;
});
</script>

<template>
  <div class="analysis-subblock">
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
            :data-element="damageVisual?.element"
            :style="{ left: `${critBarGeometry.critPos}%` }"
          />
        </div>
        <dl class="crit-range-readout">
          <div class="range-item is-noncrit" :title="exactDamageTooltip(critBalance.nonCritDamage)">
            <dt><span class="marker-dot" aria-hidden="true" />未暴击</dt>
            <dd>{{ formatCritical(critBalance.nonCritDamage) }}</dd>
          </div>
          <div class="range-item is-expected" :title="exactDamageTooltip(critBalance.expectedDamage)">
            <dt><span class="marker-dot" aria-hidden="true" />期望伤害</dt>
            <dd class="damage-expected-value">{{ formatExpected(critBalance.expectedDamage) }}</dd>
          </div>
          <div class="range-item is-crit" :title="exactDamageTooltip(critBalance.critDamageValue)">
            <dt class="damage-label-styled" :data-damage-element="damageVisual?.element"><span class="marker-dot" :data-element="damageVisual?.element" aria-hidden="true" />暴击伤害</dt>
            <dd
              :class="critBalance.critDamageValue != null ? 'damage-number-styled' : undefined"
              v-bind="critBalance.critDamageValue != null ? damageVisualAttrs(damageVisual) : {}"
            >{{ formatCritical(critBalance.critDamageValue) }}</dd>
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
        <dd class="damage-expected-value">{{ formatExpected(critBalance.expectedDamage ?? critBalance.critDamageValue) }}</dd>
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
</template>

<style scoped>
.analysis-subblock {
  display: grid;
  gap: 10px;
  min-width: 0;
  padding-top: 12px;
  border-top: 1px solid var(--line);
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
  background: var(--ink);
}

.crit-marker.is-crit {
  background: var(--el-deep, var(--element-pyro-deep));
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
  font-size: var(--font-body);
}

.range-item:not(.is-crit) dt {
  color: var(--muted);
}

.marker-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex: none;
}

.range-item.is-noncrit .marker-dot { background: var(--element-hydro-primary); }
.range-item.is-expected .marker-dot { background: var(--ink); }
.range-item.is-crit .marker-dot { background: var(--el-deep, var(--element-pyro-deep)); }

.range-item dd {
  margin: 0;
  font-size: var(--font-control);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}

.range-item.is-noncrit dd { color: var(--element-hydro-deep); }
.range-item.is-expected dd { color: var(--ink); }

@media (max-width: 640px) {
  .crit-metrics {
    grid-template-columns: minmax(0, 1fr);
  }

  .crit-range-readout {
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 88px), 1fr));
  }
}
</style>
