<script setup lang="ts">
import { computed, inject, ref, watch } from 'vue';
import type {
  ArtifactSlot,
  UpgradeDecisionResult,
} from '@leyline/engine';
import type { AccountArtifact } from '../../entities/account/model/account';
import { formatExpected } from '../../entities/combat';
import ArtifactSummary from '../../entities/account/artifacts/ArtifactSummary.vue';
import EChartCanvas from '../../shared/charts/EChartCanvas.vue';
import { formatSharePct } from '../../shared/charts/echarts-theme';
import ChoiceGroup from '../../shared/workbench/ChoiceGroup.vue';
import SingleSelectPicker from '../../shared/workbench/SingleSelectPicker.vue';
import UiBadge from '../../shared/ui/UiBadge.vue';
import UiBanner from '../../shared/ui/UiBanner.vue';
import UiCard from '../../shared/ui/UiCard.vue';
import UiField from '../../shared/ui/UiField.vue';
import UiTable from '../../shared/ui/UiTable.vue';
import type { UiTone } from '../../shared/ui/ui-types';
import {
  buildGainHistogramOption,
  formatCompactExp,
  formatSignedDamage,
  formatSignedGainPct,
} from './projection-charts';
import {
  PROJECTION_REROLL_CONTEXT_KEY,
  PROJECTION_SLOT_ORDER,
  formatArtifactPickerOption,
  formatProjectionSlot,
} from './projection-options';
import ProjectionPanelFrame from './ProjectionPanelFrame.vue';
import type { ProjectionTaskFor } from './types';
import { useProjectionStaleness } from './use-projection-target-form';

const props = defineProps<{
  upgradeResult: UpgradeDecisionResult | null;
}>();

const ctx = inject(PROJECTION_REROLL_CONTEXT_KEY);
if (!ctx) throw new Error('ProjectionUpgradePanel must be rendered inside ProjectionRerollPanel.');
const { sets, running, canRun, inventoryArtifacts } = ctx;
const setNameMap = computed(() => new Map(sets.value.map(item => [item.id, item.name])));

const emit = defineEmits<{
  'run-upgrade': [options: Omit<ProjectionTaskFor<'upgrade'>, 'subkind' | 'document' | 'target' | 'actorId' | 'candidateSets'>];
  cancel: [];
}>();

const upgradeSlotOptions = [
  { value: 'all', label: '全部', title: '显示圣遗物库中全部五个部位的未满级五星胚子' },
  ...PROJECTION_SLOT_ORDER.map(slot => ({
    value: slot,
    label: formatProjectionSlot(slot),
    title: `仅筛选${formatProjectionSlot(slot)}部位的未满级五星胚子`,
  })),
];

const upgradeTargetOptions = [
  { value: 0, label: '超过当前穿戴件', title: '以刚好超越角色当前装备该部位时的伤害作为达标标准' },
  { value: 0.02, label: '+2%', title: '要求强化至满级后相对当前配装总伤害至少提升 2%' },
  { value: 0.05, label: '+5%', title: '要求强化至满级后相对当前配装总伤害至少提升 5%' },
];

const upgradeSlotFilter = ref<ArtifactSlot | 'all'>('all');
const selectedUpgradeArtifactId = ref('');
const upgradeTargetRatio = ref<0 | 0.02 | 0.05>(0);

function isEligibleUpgradeArtifact(item: AccountArtifact): boolean {
  return Boolean(
    item.real
    && !item.mona?.setIdentityPending
    && item.real.rarity === 5
    && item.real.level < 20,
  );
}

const allUpgradeCandidates = computed(() => inventoryArtifacts.value.filter(isEligibleUpgradeArtifact));
const filteredUpgradeCandidates = computed(() =>
  upgradeSlotFilter.value === 'all'
    ? allUpgradeCandidates.value
    : allUpgradeCandidates.value.filter(item => item.slot === upgradeSlotFilter.value),
);

const upgradePickerOptions = computed(() =>
  filteredUpgradeCandidates.value.map(item =>
    formatArtifactPickerOption(item, setNameMap.value, `+${item.real!.level} `),
  ),
);

const selectedUpgradeArtifact = computed<AccountArtifact | undefined>(() =>
  filteredUpgradeCandidates.value.find(item => item.id === selectedUpgradeArtifactId.value),
);

watch(filteredUpgradeCandidates, items => {
  if (!items.length) {
    selectedUpgradeArtifactId.value = '';
    return;
  }
  if (!items.some(item => item.id === selectedUpgradeArtifactId.value)) {
    selectedUpgradeArtifactId.value = items[0].id;
  }
}, { immediate: true });

const activeStalenessSlot = computed<'upgrade'>(() => 'upgrade');
const staleness = useProjectionStaleness<'upgrade'>(
  {
    upgrade: {
      result: () => props.upgradeResult,
      signature: () => JSON.stringify({
        selectedUpgradeArtifactId: selectedUpgradeArtifactId.value,
        upgradeTargetRatio: upgradeTargetRatio.value,
      }),
    },
  },
  activeStalenessSlot,
  { running },
);

const upgradeHistogramOption = computed(() =>
  props.upgradeResult
    ? buildGainHistogramOption(props.upgradeResult.gainHistogram, props.upgradeResult.baseDamage, 'geo')
    : null,
);

const upgradeRecommendationMeta = computed<{ label: string; tone: UiTone; title: string }>(() => {
  const rec = props.upgradeResult?.recommendation;
  if (rec === 'continue') {
    return { label: '继续强化', tone: 'primary', title: '继续强化至 +20 的综合期望收益较高且达标概率良好，建议继续投入狗粮' };
  }
  if (rec === 'gamble-next') {
    return { label: '赌下一跳', tone: 'warning', title: '建议先强化到下一个 4 级节点观察命中情况，若未命中关键词条再考虑止损' };
  }
  return { label: '建议止损', tone: 'danger', title: '继续拉满超越目标的概率较低或经验性价比不佳，不建议继续投入狗粮' };
});

function runUpgrade() {
  const candidateArtifact = selectedUpgradeArtifact.value;
  if (!canRun.value || !candidateArtifact) return;
  staleness.capturePending('upgrade');
  emit('run-upgrade', {
    candidateArtifact,
    ...(upgradeTargetRatio.value > 0 ? { targetGainRatio: upgradeTargetRatio.value } : {}),
  });
}

function handleCancel() {
  staleness.clearPending();
  emit('cancel');
}
</script>

<template>
  <div class="ui-stack" data-gap="lg">
    <ProjectionPanelFrame
      mode="card"
      title="胚子强化决策配置"
      aria-label="胚子强化决策配置"
      hint="评估仓库中未满级五星胚子继续拉满 +20 的达标概率与止损建议"
      :running="running"
      :can-run="Boolean(canRun && selectedUpgradeArtifact)"
      run-label="评估强化决策"
      run-title="模拟该胚子强化至 +20 的所有可能分布，给出继续强化、赌下一跳或止损建议"
      cancel-title="中止当前胚子强化评估"
      :stale="staleness.isStale.value"
      @run="runUpgrade"
      @cancel="handleCancel"
    >
      <div class="ui-cluster" data-align="end" data-gap="lg">
        <UiField label="部位筛选" label-title="按圣遗物部位筛选仓库中尚未满级的五星胚子">
          <ChoiceGroup
            joined
            small
            tone="info"
            label="胚子部位筛选"
            :model-value="upgradeSlotFilter"
            :options="upgradeSlotOptions"
            @update:model-value="upgradeSlotFilter = $event as ArtifactSlot | 'all'"
          />
        </UiField>
        <UiField label="达标阈值" label-title="设定胚子满级后需要达到的伤害提升标准，用于计算达标概率与止损建议">
          <ChoiceGroup
            joined
            small
            tone="primary"
            label="胚子强化达标阈值"
            :model-value="upgradeTargetRatio"
            :options="upgradeTargetOptions"
            @update:model-value="upgradeTargetRatio = Number($event) as 0 | 0.02 | 0.05"
          />
        </UiField>
      </div>

      <div class="ui-cluster" data-align="end" data-gap="lg">
        <UiField class="grow-field" label="未满级五星胚子（+0 至 +19）" label-title="选择当前角色的圣遗物库中 +0 至 +19 的未满级五星胚子">
          <SingleSelectPicker
            v-if="upgradePickerOptions.length"
            :model-value="selectedUpgradeArtifactId"
            :options="upgradePickerOptions"
            label="选择待评估圣遗物胚子"
            image-kind="artifacts"
            @update:model-value="selectedUpgradeArtifactId = $event"
          />
          <UiBanner v-else variant="empty">
            {{ allUpgradeCandidates.length ? '当前部位暂无未满级五星胚子，可切换上方部位筛选' : '圣遗物库中暂无未满级五星胚子' }}
          </UiBanner>
        </UiField>
      </div>

      <div
        v-if="selectedUpgradeArtifact?.real"
        class="artifact-item-card preview-card-wrap"
        :data-rarity="selectedUpgradeArtifact.real.rarity"
        data-density="compact"
      >
        <ArtifactSummary :item="selectedUpgradeArtifact" variant="compact" hide-wearers />
      </div>
    </ProjectionPanelFrame>

    <div v-if="upgradeResult" class="ui-stack" data-gap="lg">
      <div class="ui-split">
        <h3>强化期望与止损评估</h3>
        <UiBadge variant="outline" :tone="upgradeRecommendationMeta.tone" :title="upgradeRecommendationMeta.title">
          {{ upgradeRecommendationMeta.label }}
        </UiBadge>
      </div>

      <dl class="ui-auto-grid" data-gap="md" style="--grid-min: 160px">
        <UiCard padding="sm" class="kpi-highlight" tone="primary" selected title="强化到 +20 后，替换掉角色当前穿戴同部位能打出更高伤害的概率">
          <dt class="ui-kpi-label">超越当前件概率</dt>
          <dd class="ui-kpi-value ui-tabular">{{ formatSharePct(upgradeResult.beatBaselineProbability) }}</dd>
        </UiCard>
        <UiCard padding="sm" class="kpi-highlight" tone="info" selected title="强化到 +20 后达到上方所选达标阈值的概率">
          <dt class="ui-kpi-label">达标概率</dt>
          <dd class="ui-kpi-value ui-tabular">{{ formatSharePct(upgradeResult.reachTargetProbability) }}</dd>
        </UiCard>
        <UiCard padding="sm" title="该胚子直接拉满至 +20 后的平均最终伤害及相对当前的提升比例">
          <dt class="ui-kpi-label">期望最终伤害</dt>
          <dd class="ui-kpi-value ui-tabular">{{ formatExpected(upgradeResult.expectedFinalDamage) }}</dd>
          <dd class="ui-kpi-meta">{{ formatSignedGainPct(upgradeResult.expectedGainRatio) }}</dd>
        </UiCard>
        <UiCard padding="sm" title="从当前等级继续强满至 +20 所需的全部圣遗物经验与摩拉消耗">
          <dt class="ui-kpi-label">剩余经验与摩拉</dt>
          <dd class="ui-kpi-value ui-tabular">
            {{ formatCompactExp(upgradeResult.remainingExpCost) }} 经验 /
            {{ formatCompactExp(upgradeResult.remainingMoraCost) }} 摩拉
          </dd>
        </UiCard>
        <UiCard padding="sm" title="每继续投入 10000 点圣遗物经验预期换来的伤害提升">
          <dt class="ui-kpi-label">每万经验提伤</dt>
          <dd class="ui-kpi-value ui-tabular">{{ formatSignedDamage(upgradeResult.gainPer10kExp) }}</dd>
          <dd v-if="upgradeResult.baseDamage > 0" class="ui-kpi-meta">
            {{ formatSignedGainPct(upgradeResult.gainPer10kExp / upgradeResult.baseDamage) }}
          </dd>
        </UiCard>
      </dl>

      <UiTable v-if="upgradeResult.checkpoints.length" label="强化节点止损检查点">
        <thead>
          <tr>
            <th title="4 的倍数关键强化等级检查点">节点</th>
            <th class="num" title="从上一阶段强化到该节点额外需要投入的经验">本阶段经验</th>
            <th class="num" title="强化到该等级且仍有机会超越基准时，继续拉满至 +20 后成功超越基准的概率">达标概率</th>
            <th class="num" title="若到达该节点后继续拉满至 +20 预期能带来的伤害提升">继续拉满期望提升</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="cp in upgradeResult.checkpoints" :key="cp.targetLevel">
            <td><strong>+{{ cp.targetLevel }}</strong></td>
            <td class="num">{{ formatCompactExp(cp.additionalExpCost) }}</td>
            <td class="num">{{ formatSharePct(cp.beatBaselineProbability) }}</td>
            <td class="num">
              {{ formatSignedDamage(cp.expectedGainIfContinue) }}
              <template v-if="upgradeResult.baseDamage > 0">
                ({{ formatSignedGainPct(cp.expectedGainIfContinue / upgradeResult.baseDamage) }})
              </template>
            </td>
          </tr>
        </tbody>
      </UiTable>

      <div v-if="upgradeHistogramOption" class="ui-stack" data-gap="md">
        <div class="ui-split">
          <h3 class="ui-field-label" title="展示该胚子强满至 +20 后相对当前基准伤害的收益分布">满级提升分布直方图</h3>
          <UiBadge tone="neutral" title="该胚子升到 +20 还可以获得的副词条出现或强化次数">
            剩余 {{ upgradeResult.remainingRolls }} 次强化
          </UiBadge>
        </div>
        <EChartCanvas :option="upgradeHistogramOption" :height="260" label="胚子强化满级提升分布" />
      </div>
    </div>
  </div>
</template>
