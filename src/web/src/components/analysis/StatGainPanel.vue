<script setup lang="ts">
import { computed } from 'vue';
import type { MarginalStatKey, RollTierMode, SubstatMarginalResult } from '@leyline/engine';
import ChoiceGroup from '../ui/ChoiceGroup.vue';
import StatGainCurveChart from './StatGainCurveChart.vue';
import {
  barWidth,
  buildStatToneMap,
  formatSignedPercent,
  formatWeight,
  preferredTone,
  rankRowTooltip,
  statLabel,
  type ElementTone,
  type StatGainCritMode,
} from './stat-gain-chart';

const props = withDefaults(defineProps<{
  result?: SubstatMarginalResult | null;
  loading?: boolean;
  tier: RollTierMode;
  critMode: StatGainCritMode;
  hideCritMode?: boolean;
}>(), {
  result: null,
  loading: false,
  hideCritMode: false,
});

const emit = defineEmits<{
  'update:tier': [value: RollTierMode];
  'update:critMode': [value: StatGainCritMode];
}>();

const tierOptions = [
  { value: 'average', label: '平均档' },
  { value: 'max', label: '最高档' },
];

const critModeOptions = [
  { value: 'expected', label: '期望' },
  { value: 'critical', label: '暴击' },
];

const sortedEntries = computed(() => {
  const entries = props.result?.entries ?? [];
  return [...entries].sort((a, b) => b.singleRollGain - a.singleRollGain);
});

const topChartEntries = computed(() => sortedEntries.value.slice(0, 6));

const statToneMap = computed(() =>
  buildStatToneMap(sortedEntries.value, topChartEntries.value),
);

function statTone(stat: MarginalStatKey): ElementTone {
  return statToneMap.value.get(stat) ?? preferredTone[stat];
}
</script>

<template>
  <section class="library-section analysis-panel" aria-label="词条边际收益">
    <header class="analysis-panel-head">
      <div class="head-title-group">
        <h2>词条边际收益</h2>
        <span v-if="loading" class="library-page-status" role="status">计算中</span>
      </div>
      <div class="head-controls">
        <ChoiceGroup
          joined
          small
          tone="anemo"
          label="词条档位"
          :model-value="tier"
          :options="tierOptions"
          @update:model-value="emit('update:tier', $event as RollTierMode)"
        />
        <ChoiceGroup
          v-if="!hideCritMode"
          joined
          small
          tone="hydro"
          label="伤害口径"
          :model-value="critMode"
          :options="critModeOptions"
          @update:model-value="emit('update:critMode', $event as StatGainCritMode)"
        />
      </div>
    </header>

    <p v-if="!sortedEntries.length" class="analysis-empty" :role="loading ? 'status' : undefined">
      {{ loading ? '正在计算…' : '暂无有效词条收益' }}
    </p>

    <div v-else class="stat-gain-grid">
      <div class="rank-column">
        <h3 class="subblock-title">+1 词条排行</h3>
        <ul class="rank-list">
          <li
            v-for="entry in sortedEntries"
            :key="entry.stat"
            class="rank-row"
            :class="`tone-${statTone(entry.stat)}`"
            :title="rankRowTooltip(entry)"
          >
            <span class="rank-stat">{{ statLabel(entry.stat) }}</span>
            <span class="rank-track" aria-hidden="true">
              <i :style="{ width: barWidth(entry.equivalentRatio) }" />
            </span>
            <strong
              class="rank-gain"
              :class="{ 'is-negative': entry.singleRollGain < 0 }"
            >{{ formatSignedPercent(entry.singleRollGain) }}</strong>
            <span class="weight-pill">{{ formatWeight(entry.equivalentRatio) }}</span>
          </li>
        </ul>
      </div>

      <StatGainCurveChart
        :entries="topChartEntries"
        :max-steps="result?.maxSteps"
        :tone-map="statToneMap"
      />
    </div>
  </section>
</template>

<style scoped>
.analysis-panel {
  display: grid;
  gap: 14px;
  min-width: 0;
  --tone-primary: var(--element-anemo-primary);
  --tone-light: var(--element-anemo-light);
  --tone-deep: var(--element-anemo-deep);
}

.tone-pyro { --tone-primary: var(--element-pyro-primary); --tone-light: var(--element-pyro-light); --tone-deep: var(--element-pyro-deep); }
.tone-geo { --tone-primary: var(--element-geo-primary); --tone-light: var(--element-geo-light); --tone-deep: var(--element-geo-deep); }
.tone-anemo { --tone-primary: var(--element-anemo-primary); --tone-light: var(--element-anemo-light); --tone-deep: var(--element-anemo-deep); }
.tone-hydro { --tone-primary: var(--element-hydro-primary); --tone-light: var(--element-hydro-light); --tone-deep: var(--element-hydro-deep); }
.tone-electro { --tone-primary: var(--element-electro-primary); --tone-light: var(--element-electro-light); --tone-deep: var(--element-electro-deep); }
.tone-dendro { --tone-primary: var(--element-dendro-primary); --tone-light: var(--element-dendro-light); --tone-deep: var(--element-dendro-deep); }
.tone-cryo { --tone-primary: var(--element-cryo-primary); --tone-light: var(--element-cryo-light); --tone-deep: var(--element-cryo-deep); }

.analysis-panel-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  min-width: 0;
}

.head-title-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.analysis-panel-head h2 {
  margin: 0;
  font-size: var(--font-control);
  font-weight: 700;
}

.head-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-width: 0;
  max-width: 100%;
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

.stat-gain-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.15fr);
  gap: 16px;
  min-width: 0;
  padding-top: 12px;
  border-top: 1px solid var(--line);
}

.rank-column {
  display: grid;
  align-content: start;
  gap: 10px;
  min-width: 0;
}

.subblock-title {
  margin: 0;
  color: var(--ink);
  font-size: var(--font-body);
  font-weight: 700;
}

.rank-list {
  display: grid;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
  min-width: 0;
}

.rank-row {
  display: grid;
  grid-template-columns: 64px minmax(52px, 1fr) 72px 52px;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding: 6px 8px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface);
}

.rank-stat {
  font-size: var(--font-body);
  font-weight: 600;
  color: var(--ink);
  white-space: nowrap;
}

.rank-track {
  height: 10px;
  min-width: 0;
  border-radius: 5px;
  background: var(--tone-light);
  overflow: hidden;
}

.rank-track > i {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--tone-primary);
  transition: width 160ms ease;
}

.rank-gain {
  color: var(--tone-deep);
  font-size: var(--font-body);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  text-align: right;
  white-space: nowrap;
}

.rank-gain.is-negative {
  color: var(--element-pyro-deep);
}

.weight-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 24px;
  padding: 0 6px;
  border-radius: var(--control-radius);
  background: var(--tone-light);
  color: var(--tone-deep);
  font-size: var(--font-body);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

@media (max-width: 820px) {
  .stat-gain-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (max-width: 420px) {
  .rank-row {
    grid-template-columns: 60px minmax(40px, 1fr) 68px 48px;
    gap: 6px;
    padding: 6px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .rank-track > i {
    transition: none;
  }
}
</style>
