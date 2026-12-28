<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type {
  CritBalanceSummary,
  DamageAnalysisActorMarginal,
  MarginalStatKey,
  RollTierMode,
  SubstatMarginalEntry,
  SubstatMarginalResult,
} from '@leyline/engine';
import { buildCritBalanceHeatmap, buildTeamStatHeatmap } from './charts/chart-series';
import EChartCanvas from '../../shared/charts/EChartCanvas.vue';
import { buildCritHeatmapOption, buildTeamStatHeatmapOption } from './charts/matrix-options';
import ChoiceGroup from '../../shared/workbench/ChoiceGroup.vue';
import type { ChartTone } from '../../shared/lib/workbench-labels';
import type { UiCategory } from '../../shared/ui/ui-types';
import UiBadge from '../../shared/ui/UiBadge.vue';
import UiBanner from '../../shared/ui/UiBanner.vue';
import UiButton from '../../shared/ui/UiButton.vue';
import UiPanel from '../../shared/ui/UiPanel.vue';
import StatGainCurveChart from './StatGainCurveChart.vue';
import {
  barWidth,
  buildStatToneMap,
  formatSignedPercent,
  formatWeight,
  preferredTone,
  rankRowTooltip,
  statLabel,
  type StatGainCritMode,
} from './charts/stat-gain-chart';

const TEAM_VIEW_ID = '__team__';
const TEAM_RANK_LIMIT = 12;

function pickDefaultCurveActorId(list: readonly DamageAnalysisActorMarginal[]): string {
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
  actorBreakdowns?: readonly DamageAnalysisActorMarginal[] | null;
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

const activeActorBreakdown = computed<DamageAnalysisActorMarginal | undefined>(() => {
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

const chartToneToCategory: Partial<Record<ChartTone, UiCategory>> = {
  anemo: 'cat-1',
  hydro: 'cat-2',
  pyro: 'cat-3',
  electro: 'cat-4',
  geo: 'cat-5',
  dendro: 'cat-6',
  cryo: 'cat-7',
};

function statTone(stat: MarginalStatKey): ChartTone {
  return statToneMap.value.get(stat) ?? preferredTone[stat];
}

function statCategory(tone: ChartTone): UiCategory | undefined {
  return chartToneToCategory[tone];
}

function teamRowTone(row: TeamRankRow): ChartTone {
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
  <UiPanel title="词条边际收益" class="an-panel an-panel--spacious" aria-label="词条边际收益">
    <template #title-extra>
      <span v-if="loading" class="library-page-status" role="status">计算中</span>
    </template>
    <template #actions>
      <ChoiceGroup
        v-if="canShowHeatmap"
        joined
        small
        tone="special"
        label="图表视图"
        :model-value="chartMode"
        :options="chartModeOptions"
        @update:model-value="chartMode = $event as StatChartMode"
      />
      <ChoiceGroup
        v-if="hasMultiActor"
        joined
        small
        tone="info"
        label="角色视角"
        :model-value="selectedView"
        :options="actorViewOptions"
        @update:model-value="onSelectView(String($event))"
      />
      <ChoiceGroup
        joined
        small
        tone="primary"
        label="词条档位"
        :model-value="tier"
        :options="tierOptions"
        @update:model-value="emit('update:tier', $event as RollTierMode)"
      />
      <ChoiceGroup
        v-if="!hideCritMode"
        joined
        small
        tone="info"
        label="伤害口径"
        :model-value="critMode"
        :options="critModeOptions"
        @update:model-value="emit('update:critMode', $event as StatGainCritMode)"
      />
    </template>

    <UiBanner v-if="!hasVisibleRows" variant="empty" as="p" class="an-empty" :role="loading ? 'status' : undefined">
      {{ loading ? '正在计算…' : (isTeamOverview ? '暂无有效词条收益' : '当前角色暂无有效词条收益') }}
    </UiBanner>

    <div v-else class="stat-gain-grid">
      <div class="ui-stack" data-gap="md">
        <div class="ui-split">
          <h3 class="subblock-title">
            {{ isTeamOverview ? '全队 +1 词条排行' : '+1 词条排行' }}
          </h3>
          <UiButton
            v-if="isTeamOverview && hasHiddenTeamRows"
            variant="outline"
            tone="primary"
            size="sm"
            @click="teamRankExpanded = !teamRankExpanded"
          >
            {{ teamRankExpanded ? `收起至前 ${TEAM_RANK_LIMIT} 项` : `展开全部 ${allTeamRankRows.length} 项` }}
          </UiButton>
        </div>
        <ul v-if="isTeamOverview" class="ui-plain-list">
          <li v-for="row in teamRankRows" :key="row.key" class="rank-item">
            <button
              type="button"
              class="rank-row team-rank-row"
              :class="{ 'is-active': row.actorId === activeActorBreakdown?.actorId }"
              :data-category="statCategory(teamRowTone(row))"
              :data-tone="statCategory(teamRowTone(row)) ? undefined : 'neutral'"
              data-testid="stat-gain-rank-row"
              :title="`${row.actorName} ${rankRowTooltip(row.entry)}`"
              :aria-pressed="row.actorId === activeActorBreakdown?.actorId"
              @click="curveActorId = row.actorId"
            >
              <UiBadge class="ui-truncate actor-pill">{{ row.actorName }}</UiBadge>
              <span class="rank-stat">{{ statLabel(row.entry.stat) }}</span>
              <span class="rank-track" aria-hidden="true">
                <i :style="{ width: barWidth(row.teamRatio) }" />
              </span>
              <strong
                class="ui-tabular rank-gain"
                :class="{ 'is-negative': row.entry.singleRollGain < 0 }"
              >{{ formatSignedPercent(row.entry.singleRollGain) }}</strong>
              <UiBadge
                :category="statCategory(teamRowTone(row))"
                :tone="statCategory(teamRowTone(row)) ? undefined : 'neutral'"
              >{{ formatWeight(row.teamRatio) }}</UiBadge>
            </button>
          </li>
        </ul>
        <ul v-else class="ui-plain-list">
          <li
            v-for="entry in sortedEntries"
            :key="entry.stat"
            class="rank-row"
            :data-category="statCategory(statTone(entry.stat))"
            :data-tone="statCategory(statTone(entry.stat)) ? undefined : 'neutral'"
            data-testid="stat-gain-rank-row"
            :title="rankRowTooltip(entry)"
          >
            <span class="rank-stat">{{ statLabel(entry.stat) }}</span>
            <span class="rank-track" aria-hidden="true">
              <i :style="{ width: barWidth(entry.equivalentRatio) }" />
            </span>
            <strong
              class="ui-tabular rank-gain"
              :class="{ 'is-negative': entry.singleRollGain < 0 }"
            >{{ formatSignedPercent(entry.singleRollGain) }}</strong>
            <UiBadge
              :category="statCategory(statTone(entry.stat))"
              :tone="statCategory(statTone(entry.stat)) ? undefined : 'neutral'"
            >{{ formatWeight(entry.equivalentRatio) }}</UiBadge>
          </li>
        </ul>
      </div>

      <div v-if="chartMode === 'heatmap' && heatmapOption" class="ui-stack" data-gap="md">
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
  </UiPanel>
</template>
