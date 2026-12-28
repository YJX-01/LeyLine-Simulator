<script setup lang="ts">
import { computed } from 'vue';
import type { CritBalanceSummary } from '@leyline/engine';
import { damageNumber } from '../../shared/lib/formula-tree';
import {
  damageVisualAttrs,
  formatCritical,
  formatExpected,
  type DamageNumberVisual,
} from '../../entities/combat';
import UiCard from '../../shared/ui/UiCard.vue';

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
  <div class="ui-section-stack ui-stack" data-gap="md">
    <h3 class="subblock-title">双暴配比与伤害区间</h3>

    <template v-if="critBalance.crittable">
      <dl class="ui-auto-grid crit-metrics" data-gap="md">
        <UiCard padding="sm" class="crit-metric" :title="critPairTooltip">
          <dt class="ui-kpi-label">当前双暴</dt>
          <dd class="ui-kpi-value ui-tabular">{{ critPairText }}</dd>
        </UiCard>
        <UiCard padding="sm" class="crit-metric" :title="optimalPairTooltip">
          <dt class="ui-kpi-label">同分参考配比</dt>
          <dd class="ui-kpi-value ui-tabular">{{ optimalPairText }}</dd>
        </UiCard>
        <UiCard padding="sm" class="crit-metric" :title="efficiencyTooltip">
          <dt class="ui-kpi-label">配比效率</dt>
          <dd class="ui-kpi-value ui-tabular is-accent">{{ efficiencyText }}</dd>
        </UiCard>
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
            <dd class="ui-tabular">{{ formatCritical(critBalance.nonCritDamage) }}</dd>
          </div>
          <div class="range-item is-expected" :title="exactDamageTooltip(critBalance.expectedDamage)">
            <dt><span class="marker-dot" aria-hidden="true" />期望伤害</dt>
            <dd class="ui-tabular damage-expected-value">{{ formatExpected(critBalance.expectedDamage) }}</dd>
          </div>
          <div class="range-item is-crit" :title="exactDamageTooltip(critBalance.critDamageValue)">
            <dt class="damage-label-styled" :data-damage-element="damageVisual?.element"><span class="marker-dot" :data-element="damageVisual?.element" aria-hidden="true" />暴击伤害</dt>
            <dd
              class="ui-tabular"
              :class="critBalance.critDamageValue != null ? 'damage-number-styled' : undefined"
              v-bind="critBalance.critDamageValue != null ? damageVisualAttrs(damageVisual) : {}"
            >{{ formatCritical(critBalance.critDamageValue) }}</dd>
          </div>
        </dl>
      </div>
    </template>

    <dl v-else class="ui-auto-grid crit-metrics is-noncrit-summary" data-gap="md">
      <UiCard
        padding="sm"
        class="crit-metric"
        :title="exactDamageTooltip(critBalance.expectedDamage ?? critBalance.critDamageValue)"
      >
        <dt class="ui-kpi-label">期望伤害</dt>
        <dd class="ui-kpi-value ui-tabular damage-expected-value">{{ formatExpected(critBalance.expectedDamage ?? critBalance.critDamageValue) }}</dd>
      </UiCard>
      <UiCard
        v-if="nonCritSingleDistinct"
        padding="sm"
        class="crit-metric"
        :title="exactDamageTooltip(critBalance.critDamageValue)"
      >
        <dt class="ui-kpi-label">命中伤害</dt>
        <dd class="ui-kpi-value ui-tabular">{{ formatCritical(critBalance.critDamageValue) }}</dd>
      </UiCard>
    </dl>
  </div>
</template>
