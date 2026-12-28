<script setup lang="ts">
import { computed, ref } from 'vue';
import type { FarmingEvolutionResult } from '@leyline/engine';
import EChartCanvas from '../../shared/charts/EChartCanvas.vue';
import { formatExactInteger, formatSharePct } from '../../shared/charts/echarts-theme';
import ChoiceGroup from '../../shared/workbench/ChoiceGroup.vue';
import UiBadge from '../../shared/ui/UiBadge.vue';
import UiCard from '../../shared/ui/UiCard.vue';
import UiTable from '../../shared/ui/UiTable.vue';
import {
  buildEvolutionFanChartOption,
  buildGainHistogramOption,
  buildSlotWeaknessChartOption,
  buildTeamActorContributionChartOption,
  formatCompactExp,
  formatSignedDamage,
  formatSignedGainPct,
  type EvolutionXAxisMode,
} from './projection-charts';
import { PROJECTION_SLOT_ORDER, formatProjectionSlot } from './projection-options';

const props = defineProps<{
  result: FarmingEvolutionResult;
  isTeamMode: boolean;
}>();

const axisOptions = [
  { value: 'runs', label: '次数', title: '按刷取秘境的次数查看成长曲线（每次 20 体力）' },
  { value: 'days', label: '天数', title: '按设定的日均体力折算为现实自然天数' },
  { value: 'resin', label: '体力', title: '按累计投入的原粹树脂总量查看成长曲线' },
];

const axisMode = ref<EvolutionXAxisMode>('runs');

const lastPoint = computed(() => {
  const pts = props.result.points;
  return pts.length > 0 ? pts[pts.length - 1] : null;
});

const fanOption = computed(() =>
  buildEvolutionFanChartOption(props.result.points, props.result.baseDamage, axisMode.value),
);

const weaknessOption = computed(() =>
  !props.isTeamMode ? buildSlotWeaknessChartOption(props.result.slotDiagnosis) : null,
);

const orderedDiagnosis = computed(() =>
  [...props.result.slotDiagnosis].sort(
    (a, b) => PROJECTION_SLOT_ORDER.indexOf(a.slot) - PROJECTION_SLOT_ORDER.indexOf(b.slot),
  ),
);

const teamContributionOption = computed(() =>
  props.isTeamMode ? buildTeamActorContributionChartOption(props.result.actorBreakdowns) : null,
);

const histogramOption = computed(() =>
  buildGainHistogramOption(props.result.finalGainHistogram, props.result.baseDamage, 'hydro'),
);

const offPieceEntries = computed(() => {
  const rates = props.result.offPieceSlotRate;
  return PROJECTION_SLOT_ORDER.map(slot => ({
    slot,
    label: formatProjectionSlot(slot),
    rate: rates[slot] ?? 0,
  }));
});

function pctWidth(ratio: number): string {
  return !Number.isFinite(ratio) || ratio <= 0 ? '0%' : `${Math.min(100, Math.max(0, ratio * 100)).toFixed(1)}%`;
}
</script>

<template>
  <template v-if="lastPoint">
    <dl class="ui-auto-grid" data-gap="md" style="--grid-min: 160px">
      <UiCard
        padding="sm"
        data-testid="projection-kpi-card"
        :title="isTeamMode ? '当前全队已装备圣遗物下的总期望伤害基准' : '当前已装备圣遗物下的基础期望伤害'"
      >
        <dt class="ui-kpi-label">{{ isTeamMode ? '当前全队基准' : '当前基准伤害' }}</dt>
        <dd class="ui-kpi-value ui-tabular">{{ formatExactInteger(result.baseDamage) }}</dd>
      </UiCard>
      <UiCard
        padding="sm"
        class="kpi-highlight"
        tone="primary"
        selected
        data-testid="projection-kpi-card"
        :title="isTeamMode ? '刷满设定次数后，全队所有队员平均可达到的期望总伤害与相对增幅' : '刷满设定次数后，全概率平均的期望伤害与相对增幅'"
      >
        <dt class="ui-kpi-label">{{ isTeamMode ? '期末全队期望' : '期末期望伤害' }}</dt>
        <dd class="ui-kpi-value ui-cluster ui-tabular" data-gap="sm">
          <span>{{ formatExactInteger(lastPoint.damage.mean) }}</span>
          <UiBadge :tone="lastPoint.expectedGainRatio <= 0 ? 'neutral' : 'primary'">
            {{ formatSignedGainPct(lastPoint.expectedGainRatio) }}
          </UiBadge>
        </dd>
      </UiCard>
      <UiCard padding="sm" data-testid="projection-kpi-card" title="一半情况下最终能达到或超过这个伤害，代表普通运气水平">
        <dt class="ui-kpi-label">中等运气</dt>
        <dd class="ui-kpi-value ui-tabular">{{ formatExactInteger(lastPoint.damage.p50) }}</dd>
      </UiCard>
      <UiCard padding="sm" data-testid="projection-kpi-card" title="刷完设定次数后，伤害完全没有获得正提升的概率">
        <dt class="ui-kpi-label">白刷概率</dt>
        <dd class="ui-kpi-value ui-tabular">{{ formatSharePct(lastPoint.zeroGainProbability) }}</dd>
      </UiCard>
      <UiCard
        padding="sm"
        data-testid="projection-kpi-card"
        :title="`累计产出 ${formatCompactExp(lastPoint.cumulativeFodderExpGained)}，累计消耗 ${formatCompactExp(lastPoint.cumulativeExpSpent)}；正数表示狗粮经验有盈余，负数表示需额外补充`"
      >
        <dt class="ui-kpi-label">净狗粮经验收支</dt>
        <dd class="ui-kpi-value ui-tabular" :class="{ 'is-positive': lastPoint.netExpBalance >= 0, 'is-negative': lastPoint.netExpBalance < 0 }">
          {{ lastPoint.netExpBalance >= 0 ? '+' : '' }}{{ formatCompactExp(lastPoint.netExpBalance) }}
        </dd>
      </UiCard>
      <UiCard padding="sm" data-testid="projection-kpi-card" title="推演期间强化新胚子预计消耗的摩拉总量">
        <dt class="ui-kpi-label">累计摩拉消耗</dt>
        <dd class="ui-kpi-value ui-tabular">{{ formatCompactExp(lastPoint.cumulativeMoraSpent) }}</dd>
      </UiCard>
    </dl>

    <UiCard v-if="fanOption">
      <div class="ui-split">
        <h3 title="展示随着刷本次数增加，伤害期望与常见运气波动区间的变化趋势">成长演化曲线</h3>
        <ChoiceGroup
          joined
          small
          tone="info"
          label="横轴单位"
          :model-value="axisMode"
          :options="axisOptions"
          @update:model-value="axisMode = $event as EvolutionXAxisMode"
        />
      </div>
      <EChartCanvas :option="fanOption" :height="320" label="圣遗物成长演化曲线" />
    </UiCard>

    <div class="ui-auto-grid" data-gap="lg" style="--grid-min: 380px">
      <UiCard v-if="isTeamMode">
        <h3 title="对比各队员在共同刷本期间为全队总伤害带来的期望提升与贡献比例">各队员提伤贡献</h3>
        <EChartCanvas
          v-if="teamContributionOption"
          :option="teamContributionOption"
          :height="240"
          label="各队员对全队提伤贡献占比图"
        />
        <UiTable>
          <thead>
            <tr>
              <th title="参与本次全队推演的队员">队员</th>
              <th class="num" title="该队员更换新圣遗物后，为全队总伤害带来的期望提升量与相对比例">期望为全队提伤</th>
              <th class="num" title="该队员带来的提伤占全队总提伤潜力的百分比">贡献占比</th>
              <th class="num" title="刷满设定次数后，该队员至少换上一件更优圣遗物的概率">换新概率</th>
              <th title="该队员当前提伤潜力最大、最值得优先替换的部位">最缺部位</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="item in result.actorBreakdowns" :key="item.actorId">
              <td>{{ item.actorName }}</td>
              <td class="num">
                <span class="ui-cluster" data-gap="sm" data-justify="end">
                  <strong>{{ formatSignedDamage(item.expectedGain) }}</strong>
                  <UiBadge tone="info">{{ formatSignedGainPct(item.expectedGainRatio) }}</UiBadge>
                </span>
              </td>
              <td class="num">{{ formatSharePct(item.contributionShare) }}</td>
              <td class="num">{{ formatSharePct(item.replaceProbabilityAtEnd) }}</td>
              <td>{{ item.weakestSlot ? formatProjectionSlot(item.weakestSlot) : '—' }}</td>
            </tr>
          </tbody>
        </UiTable>
      </UiCard>

      <UiCard v-else>
        <h3 title="诊断五件圣遗物分别还有多少提伤空间与被替换概率">五部位提伤诊断</h3>
        <EChartCanvas
          v-if="weaknessOption"
          :option="weaknessOption"
          :height="240"
          label="五部位提伤潜力柱状图"
        />
        <UiTable>
          <thead>
            <tr>
              <th title="圣遗物穿戴部位">部位</th>
              <th class="num" title="继续刷本时，该部位带来的期望提伤占五部位总潜力的比例，越高越说明是当前短板">提伤潜力占比</th>
              <th class="num" title="刷满设定次数后，该部位成功换上更强圣遗物的概率">换新概率</th>
              <th class="num" title="当前这件圣遗物在刷满该次数后所能达到水平中的位置，越高说明越极品、越难再被替换">当前水平排名</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="item in orderedDiagnosis" :key="item.slot">
              <td>{{ formatProjectionSlot(item.slot) }}</td>
              <td class="num">{{ formatSharePct(item.weaknessShare) }}</td>
              <td class="num">{{ formatSharePct(item.replaceProbabilityAtEnd) }}</td>
              <td class="num">{{ formatSharePct(item.currentPercentile) }}</td>
            </tr>
          </tbody>
        </UiTable>
      </UiCard>

      <UiCard>
        <h3 :title="isTeamMode ? '刷满设定次数后，全队总伤害增幅落在各个区间的概率分布' : '刷满设定次数后，伤害增幅落在各个区间的概率分布'">
          {{ isTeamMode ? '期末全队提伤分布' : '期末收益分布' }}
        </h3>
        <EChartCanvas
          v-if="histogramOption"
          :option="histogramOption"
          :height="240"
          :label="isTeamMode ? '期末全队提伤分布直方图' : '期末伤害收益分布直方图'"
        />
        <div v-if="!isTeamMode" class="ui-stack" data-gap="md">
          <span class="ui-field-label" title="4+1 配装中，最终用作散件的通常是哪个部位">散件位置分布</span>
          <div class="ui-stack" data-gap="md">
            <div v-for="entry in offPieceEntries" :key="entry.slot" class="offpiece-row">
              <strong>{{ entry.label }}</strong>
              <span class="offpiece-track" aria-hidden="true"><i :style="{ width: pctWidth(entry.rate) }" /></span>
              <strong class="ui-tabular" style="text-align: right">{{ formatSharePct(entry.rate) }}</strong>
            </div>
          </div>
        </div>
      </UiCard>
    </div>
  </template>
</template>
