<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type {
  CritBalanceSummary,
  MarginalStatKey,
  RollTierMode,
  SubstatMarginalEntry,
  SubstatMarginalResult,
} from '@leyline/engine';
import { buildCritBalanceHeatmap, buildTeamStatHeatmap } from '../../domain/analysis/chart-data';
import type { ActorMarginalBreakdown } from '../../domain/analysis/types';
import EChartCanvas from '../charts/EChartCanvas.vue';
import { buildCritHeatmapOption, buildTeamStatHeatmapOption } from '../charts/matrix-options';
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

const TEAM_VIEW_ID = '__team__';
const TEAM_RANK_LIMIT = 12;

function pickDefaultCurveActorId(list: readonly ActorMarginalBreakdown[]): string {
  let bestActorId = '';
  let bestGain = Number.NEGATIVE_INFINITY;
  let bestDelta = Number.NEGATIVE_INFINITY;
  for (const item of list) {
    for (const entry of item.marginal.entries) {
      if (
        entry.singleRollGain > bestGain
        || (entry.singleRollGain === bestGain && entry.singleRollDelta > bestDelta)
      ) {
        bestGain = entry.singleRollGain;
        bestDelta = entry.singleRollDelta;
        bestActorId = item.actorId;
      }
    }
  }
  return bestActorId || list.find(item => item.marginal.entries.length > 0)?.actorId || list[0]?.actorId || '';
}

const props = withDefaults(defineProps<{
  result?: SubstatMarginalResult | null;
  actorBreakdowns?: readonly ActorMarginalBreakdown[] | null;
  critBalance?: CritBalanceSummary | null;
  loading?: boolean;
  tier: RollTierMode;
  critMode: StatGainCritMode;
  hideCritMode?: boolean;
}>(), {
  result: null,
  actorBreakdowns: null,
  critBalance: null,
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

const hasMultiActor = computed(() => (props.actorBreakdowns?.length ?? 0) > 1);
const selectedView = ref<string>(TEAM_VIEW_ID);
const curveActorId = ref<string>('');
const teamRankExpanded = ref(false);

watch(
  () => props.actorBreakdowns,
  list => {
    if (!list || list.length <= 1) {
      selectedView.value = TEAM_VIEW_ID;
      curveActorId.value = list?.[0]?.actorId ?? '';
      teamRankExpanded.value = false;
      return;
    }
    const ids = new Set(list.map(item => item.actorId));
    if (selectedView.value !== TEAM_VIEW_ID && !ids.has(selectedView.value)) {
      selectedView.value = TEAM_VIEW_ID;
    }
    if (!curveActorId.value || !ids.has(curveActorId.value)) {
      curveActorId.value = pickDefaultCurveActorId(list);
    }
  },
  { immediate: true },
);

function onSelectView(next: string) {
  selectedView.value = next;
  if (next !== TEAM_VIEW_ID) {
    curveActorId.value = next;
  }
}

const actorViewOptions = computed(() => {
  const list = props.actorBreakdowns ?? [];
  return [
    { value: TEAM_VIEW_ID, label: '全队排行' },
    ...list.map(item => ({ value: item.actorId, label: item.actorName })),
  ];
});

const isTeamOverview = computed(() => hasMultiActor.value && selectedView.value === TEAM_VIEW_ID);

const activeActorBreakdown = computed<ActorMarginalBreakdown | undefined>(() => {
  const list = props.actorBreakdowns ?? [];
  if (!list.length) return undefined;
  const targetId = isTeamOverview.value ? curveActorId.value : selectedView.value;
  return list.find(item => item.actorId === targetId) ?? list[0];
});

const activeSingleResult = computed<SubstatMarginalResult | null>(() => {
  if (hasMultiActor.value) return activeActorBreakdown.value?.marginal ?? props.result;
  return props.result;
});

const sortedEntries = computed(() => {
  const entries = activeSingleResult.value?.entries ?? [];
  return [...entries].sort((a, b) => b.singleRollGain - a.singleRollGain);
});

interface TeamRankRow {
  key: string;
  actorId: string;
  actorName: string;
  entry: SubstatMarginalEntry;
  teamRatio: number;
}

const allTeamRankRows = computed<TeamRankRow[]>(() => {
  const list = props.actorBreakdowns ?? [];
  const flat: { actorId: string; actorName: string; entry: SubstatMarginalEntry }[] = [];
  for (const item of list) {
    for (const entry of item.marginal.entries) {
      flat.push({ actorId: item.actorId, actorName: item.actorName, entry });
    }
  }
  flat.sort((a, b) => b.entry.singleRollGain - a.entry.singleRollGain || b.entry.singleRollDelta - a.entry.singleRollDelta);
  const topGain = flat[0]?.entry.singleRollGain ?? 0;
  return flat.map(row => ({
    key: `${row.actorId}:${row.entry.stat}`,
    actorId: row.actorId,
    actorName: row.actorName,
    entry: row.entry,
    teamRatio: topGain > 0 ? row.entry.singleRollGain / topGain : 0,
  }));
});

const teamRankRows = computed(() =>
  teamRankExpanded.value ? allTeamRankRows.value : allTeamRankRows.value.slice(0, TEAM_RANK_LIMIT),
);

const hasHiddenTeamRows = computed(() => allTeamRankRows.value.length > TEAM_RANK_LIMIT);

const hasVisibleRows = computed(() =>
  isTeamOverview.value ? teamRankRows.value.length > 0 : sortedEntries.value.length > 0,
);

const topChartEntries = computed(() => sortedEntries.value.slice(0, 6));

const statToneMap = computed(() =>
  buildStatToneMap(sortedEntries.value, topChartEntries.value),
);

function statTone(stat: MarginalStatKey): ElementTone {
  return statToneMap.value.get(stat) ?? preferredTone[stat];
}

function teamRowTone(row: TeamRankRow): ElementTone {
  if (row.actorId === activeActorBreakdown.value?.actorId) {
    return statTone(row.entry.stat);
  }
  return preferredTone[row.entry.stat];
}

type StatChartMode = 'curve' | 'heatmap';
const chartMode = ref<StatChartMode>('curve');

const teamHeatmap = computed(() =>
  hasMultiActor.value ? buildTeamStatHeatmap(props.actorBreakdowns) : null,
);

const critHeatmap = computed(() =>
  !hasMultiActor.value ? buildCritBalanceHeatmap(props.critBalance) : null,
);

const canShowHeatmap = computed(() =>
  Boolean((teamHeatmap.value && teamHeatmap.value.cells.length > 0) || critHeatmap.value),
);

watch(canShowHeatmap, allowed => {
  if (!allowed && chartMode.value === 'heatmap') {
    chartMode.value = 'curve';
  }
});

const chartModeOptions = computed(() => [
  { value: 'curve', label: '收益曲线' },
  { value: 'heatmap', label: hasMultiActor.value ? '热力方格' : '双暴热力' },
]);

const heatmapOption = computed(() => {
  if (hasMultiActor.value && teamHeatmap.value?.cells.length) {
    return buildTeamStatHeatmapOption(teamHeatmap.value);
  }
  if (critHeatmap.value) {
    return buildCritHeatmapOption(critHeatmap.value);
  }
  return null;
});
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
          v-if="canShowHeatmap"
          joined
          small
          tone="electro"
          label="图表视图"
          :model-value="chartMode"
          :options="chartModeOptions"
          @update:model-value="chartMode = $event as StatChartMode"
        />
        <ChoiceGroup
          v-if="hasMultiActor"
          joined
          small
          tone="hydro"
          label="角色视角"
          :model-value="selectedView"
          :options="actorViewOptions"
          @update:model-value="onSelectView(String($event))"
        />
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

    <p v-if="!hasVisibleRows" class="analysis-empty" :role="loading ? 'status' : undefined">
      {{ loading ? '正在计算…' : (isTeamOverview ? '暂无有效词条收益' : '当前角色暂无有效词条收益') }}
    </p>

    <div v-else class="stat-gain-grid">
      <div class="rank-column">
        <div class="subblock-head">
          <h3 class="subblock-title">
            {{ isTeamOverview ? '全队 +1 词条排行' : '+1 词条排行' }}
          </h3>
          <button
            v-if="isTeamOverview && hasHiddenTeamRows"
            type="button"
            class="rank-expand-btn"
            @click="teamRankExpanded = !teamRankExpanded"
          >
            {{ teamRankExpanded ? `收起至前 ${TEAM_RANK_LIMIT} 项` : `展开全部 ${allTeamRankRows.length} 项` }}
          </button>
        </div>
        <ul v-if="isTeamOverview" class="rank-list">
          <li v-for="row in teamRankRows" :key="row.key" class="rank-item">
            <button
              type="button"
              class="rank-row team-rank-row"
              :class="[`tone-${teamRowTone(row)}`, { 'is-active': row.actorId === activeActorBreakdown?.actorId }]"
              :title="`${row.actorName} ${rankRowTooltip(row.entry)}`"
              :aria-pressed="row.actorId === activeActorBreakdown?.actorId"
              @click="curveActorId = row.actorId"
            >
              <span class="actor-pill">{{ row.actorName }}</span>
              <span class="rank-stat">{{ statLabel(row.entry.stat) }}</span>
              <span class="rank-track" aria-hidden="true">
                <i :style="{ width: barWidth(row.teamRatio) }" />
              </span>
              <strong
                class="rank-gain"
                :class="{ 'is-negative': row.entry.singleRollGain < 0 }"
              >{{ formatSignedPercent(row.entry.singleRollGain) }}</strong>
              <span class="weight-pill">{{ formatWeight(row.teamRatio) }}</span>
            </button>
          </li>
        </ul>
        <ul v-else class="rank-list">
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

      <div v-if="chartMode === 'heatmap' && heatmapOption" class="curve-column">
        <h3 class="subblock-title">
          {{ hasMultiActor ? '全队词条边际热力方格' : '双暴配比期望倍率热力方格' }}
        </h3>
        <EChartCanvas
          :option="heatmapOption"
          :height="310"
          :label="hasMultiActor ? '全队词条边际收益热力方格图' : '双暴配比期望倍率热力方格图'"
        />
      </div>
      <StatGainCurveChart
        v-else
        :entries="topChartEntries"
        :max-steps="activeSingleResult?.maxSteps"
        :tone-map="statToneMap"
        :title="hasMultiActor && activeActorBreakdown ? `${activeActorBreakdown.actorName} 词条收益曲线` : undefined"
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

.rank-column,
.curve-column {
  display: grid;
  align-content: start;
  gap: 10px;
  min-width: 0;
}

.subblock-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.subblock-title {
  margin: 0;
  color: var(--ink);
  font-size: var(--font-body);
  font-weight: 700;
}

.rank-expand-btn {
  display: inline-flex;
  align-items: center;
  min-height: var(--control-height-sm);
  padding: 2px 8px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface);
  color: var(--muted);
  font-family: inherit;
  font-size: var(--font-body);
  cursor: pointer;
}

.rank-expand-btn:hover {
  border-color: var(--element-anemo-primary);
  color: var(--ink);
}

.rank-list {
  display: grid;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
  min-width: 0;
}

.rank-item {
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

.team-rank-row {
  width: 100%;
  grid-template-columns: minmax(56px, auto) 60px minmax(44px, 1fr) 70px 48px;
  color: var(--ink);
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.team-rank-row:hover {
  border-color: var(--element-anemo-primary);
}

.team-rank-row.is-active {
  border-color: var(--element-hydro-primary);
  background: color-mix(in srgb, var(--element-hydro-light) 35%, var(--surface));
}

.actor-pill {
  display: inline-flex;
  align-items: center;
  min-height: 24px;
  max-width: 92px;
  padding: 0 7px;
  border-radius: var(--control-radius);
  background: var(--surface-subtle);
  border: 1px solid var(--line);
  color: var(--ink);
  font-size: var(--font-body);
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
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

@media (max-width: 480px) {
  .rank-row {
    grid-template-columns: 60px minmax(40px, 1fr) 68px 48px;
    gap: 6px;
    padding: 6px;
  }

  .team-rank-row {
    grid-template-columns: minmax(48px, auto) 56px minmax(36px, 1fr) 64px 44px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .rank-track > i {
    transition: none;
  }
}
</style>
