<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { FarmingRoiCompareEntry, FarmingRoiCompareResult } from '@leyline/engine';
import EChartCanvas from '../../shared/charts/EChartCanvas.vue';
import { formatExactInteger, formatSharePct } from '../../shared/charts/echarts-theme';
import UiBadge from '../../shared/ui/UiBadge.vue';
import UiButton from '../../shared/ui/UiButton.vue';
import UiCard from '../../shared/ui/UiCard.vue';
import UiTable from '../../shared/ui/UiTable.vue';
import {
  buildGainHistogramOption,
  buildRoiCompareChartOption,
  buildTeamActorContributionChartOption,
  formatCompactExp,
  formatSignedDamage,
  formatSignedGainPct,
} from './projection-charts';
import { PROJECTION_SLOT_ORDER, formatProjectionSlot } from './projection-options';

const props = defineProps<{
  result: FarmingRoiCompareResult;
  baseDamage: number | null;
  isTeamMode: boolean;
}>();

const selectedChannelId = ref('');

const rankedEntries = computed<FarmingRoiCompareEntry[]>(() =>
  [...props.result.entries].sort((a, b) => b.gainRatioPer1000Resin - a.gainRatioPer1000Resin),
);

watch(
  rankedEntries,
  list => {
    if (!list.length) {
      selectedChannelId.value = '';
      return;
    }
    if (!selectedChannelId.value || !list.some(entry => entry.channelId === selectedChannelId.value)) {
      selectedChannelId.value = list[0].channelId;
    }
  },
  { immediate: true },
);

const compareOption = computed(() =>
  rankedEntries.value.length >= 2 ? buildRoiCompareChartOption(rankedEntries.value) : null,
);

const selectedEntry = computed<FarmingRoiCompareEntry | null>(() => {
  const list = rankedEntries.value;
  return list.length ? (list.find(entry => entry.channelId === selectedChannelId.value) ?? list[0]) : null;
});

const selectedHistogramOption = computed(() => {
  const entry = selectedEntry.value;
  const base = props.result.baseDamage ?? props.baseDamage ?? 0;
  return entry ? buildGainHistogramOption(entry.gainHistogram, base, 'anemo') : null;
});

const selectedTeamContributionOption = computed(() =>
  props.isTeamMode && selectedEntry.value
    ? buildTeamActorContributionChartOption(selectedEntry.value.actorContributions)
    : null,
);

const selectedSlotMetrics = computed(() => {
  const entry = !props.isTeamMode ? selectedEntry.value : null;
  return entry
    ? PROJECTION_SLOT_ORDER.map(slot => ({
        slot,
        label: formatProjectionSlot(slot),
        replaceRate: entry.slotReplaceRate[slot] ?? 0,
        offPieceRate: entry.offPieceSlotRate[slot] ?? 0,
      }))
    : [];
});
</script>

<template>
  <template v-if="rankedEntries.length">
    <UiCard v-if="compareOption">
      <h3 title="对比各方案在每投入 1000 体力下的期望提伤效率与累计总提伤">方案收益对比</h3>
      <EChartCanvas :option="compareOption" :height="280" label="刷本方案每1000体力期望提伤对比图" />
    </UiCard>

    <UiCard>
      <h3 title="按每 1000 体力期望提伤从高到低排序，点击任意方案可查看详情">每1000体力收益排行</h3>
      <UiTable>
        <thead>
          <tr>
            <th title="对比方案名称，点击任意一行可查看该方案的详细分布">方案</th>
            <th class="num" :title="isTeamMode ? '刷完设定次数后，全队平均期望增加的伤害量与相对增幅' : '刷完设定次数后，平均期望增加的伤害量与相对增幅'">
              {{ isTeamMode ? '全队期望提伤' : '期望提伤' }}
            </th>
            <th class="num" title="每投入 1000 点树脂（约 5.5 天自然体力），期望带来的伤害增幅">每1000体力提伤</th>
            <th class="num" title="一半情况下最终能达到或超过这个伤害，代表普通运气水平">中等运气</th>
            <th class="num" title="运气较好的前 10% 水平所能达到的伤害">较欧运气</th>
            <th class="num" title="刷完设定次数后，伤害完全没有获得正提升的概率">白刷概率</th>
            <th class="num" title="刷完设定次数后，伤害提升达到或超过 2% 的概率">提伤≥2%</th>
            <th class="num" title="刷完设定次数后，伤害提升达到或超过 5% 的概率">提伤≥5%</th>
            <th class="num" title="推演期间狗粮经验产出减去强化消耗的净余量，正数表示经验有富余">净经验收支</th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="(entry, rankIdx) in rankedEntries"
            :key="entry.channelId"
            class="is-clickable"
            :class="{ 'is-selected': entry.channelId === selectedEntry?.channelId }"
            @click="selectedChannelId = entry.channelId"
          >
            <td>
              <UiButton
                variant="ghost"
                size="sm"
                class="row-select-btn"
                :pressed="entry.channelId === selectedEntry?.channelId"
                @click.stop="selectedChannelId = entry.channelId"
              >
                <UiBadge v-if="rankIdx === 0" variant="outline" tone="primary" size="sm">最优</UiBadge>
                <span>{{ entry.label }}</span>
              </UiButton>
            </td>
            <td class="num">
              <span class="ui-cluster" data-gap="sm" data-justify="end">
                <strong>{{ formatSignedDamage(entry.expectedGain) }}</strong>
                <UiBadge tone="info">{{ formatSignedGainPct(entry.expectedGainRatio) }}</UiBadge>
              </span>
            </td>
            <td class="num is-accent">{{ formatSignedGainPct(entry.gainRatioPer1000Resin) }}</td>
            <td class="num">{{ formatExactInteger(entry.damage.p50) }}</td>
            <td class="num">{{ formatExactInteger(entry.damage.p90) }}</td>
            <td class="num">{{ formatSharePct(entry.zeroGainProbability) }}</td>
            <td class="num">{{ formatSharePct(entry.probGainAtLeast2Pct) }}</td>
            <td class="num">{{ formatSharePct(entry.probGainAtLeast5Pct) }}</td>
            <td class="num" :class="{ 'is-positive': entry.netExpBalance >= 0, 'is-negative': entry.netExpBalance < 0 }">
              {{ entry.netExpBalance >= 0 ? '+' : '' }}{{ formatCompactExp(entry.netExpBalance) }}
            </td>
          </tr>
        </tbody>
      </UiTable>
    </UiCard>

    <UiCard v-if="selectedEntry">
      <div class="ui-split">
        <h3>方案详情：{{ selectedEntry.label }}</h3>
        <div class="ui-cluster" data-gap="md">
          <UiBadge tone="neutral" title="该方案刷满设定次数后的期望总伤害">期望伤害 {{ formatExactInteger(selectedEntry.damage.mean) }}</UiBadge>
          <UiBadge tone="primary" title="每投入 1000 点树脂（约 5.5 天自然体力），期望带来的伤害增幅">
            每1000体力 {{ formatSignedGainPct(selectedEntry.gainRatioPer1000Resin) }}
          </UiBadge>
        </div>
      </div>
      <div class="ui-auto-grid" data-gap="lg" style="--grid-min: 320px">
        <div v-if="isTeamMode" class="ui-stack" data-gap="md">
          <span class="ui-field-label" title="该方案下每位队员为全队总伤害带来的期望提伤贡献占比">该方案各队员提伤贡献</span>
          <EChartCanvas
            v-if="selectedTeamContributionOption"
            :option="selectedTeamContributionOption"
            :height="240"
            label="该方案各队员提伤贡献占比图"
          />
        </div>
        <div class="ui-stack" data-gap="md">
          <span v-if="isTeamMode" class="ui-field-label" title="刷满设定次数后，全队总伤害增幅落在各个区间的概率分布">提伤分布直方图</span>
          <EChartCanvas
            v-if="selectedHistogramOption"
            :option="selectedHistogramOption"
            :height="240"
            label="所选方案提伤分布直方图"
          />
        </div>
        <div v-if="!isTeamMode" class="ui-stack" data-gap="md">
          <span class="ui-field-label" title="展示各部位在期末成功换新件的概率，以及 4+1 配装中最终用作散件的通常是哪个部位">五部位换新概率与散件位置分布</span>
          <div class="ui-stack" data-gap="md">
            <div v-for="item in selectedSlotMetrics" :key="item.slot" class="slot-metric-row">
              <strong>{{ item.label }}</strong>
              <UiBadge tone="info" title="刷满设定次数后，该部位成功换上更强圣遗物的概率">换新 {{ formatSharePct(item.replaceRate) }}</UiBadge>
              <UiBadge tone="warning" title="4+1 配装中，最终用作散件的通常是哪个部位">散件 {{ formatSharePct(item.offPieceRate) }}</UiBadge>
            </div>
          </div>
        </div>
      </div>
    </UiCard>
  </template>
</template>
