<script setup lang="ts">
import { computed, inject, ref, watch } from 'vue';
import type {
  DustGuaranteeTier,
  DustInventoryRankResult,
  DustPairOptionResult,
  DustRerollResult,
  OptimizerSetConstraint,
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
import {
  buildGainHistogramOption,
  formatSignedDamage,
  formatSignedGainPct,
} from './projection-charts';
import {
  PROJECTION_REROLL_CONTEXT_KEY,
  PROJECTION_SLOT_ORDER,
  buildTeamActorsPayload,
  formatArtifactPickerOption,
  formatProjectionSlot,
  formatSubstatPair,
  handleInteractiveRowKeydown,
  shortProjectionStat,
  substatPairKey,
} from './projection-options';
import ProjectionPanelFrame from './ProjectionPanelFrame.vue';
import type { ProjectionTaskFor } from './types';
import { useProjectionStaleness } from './use-projection-target-form';

const props = defineProps<{
  dustSingleResult: DustRerollResult | null;
  dustRankResult: DustInventoryRankResult | null;
  teamDustRankResult?: DustInventoryRankResult | null;
}>();

const ctx = inject(PROJECTION_REROLL_CONTEXT_KEY);
if (!ctx) throw new Error('ProjectionDustPanel must be rendered inside ProjectionRerollPanel.');
const { sets, running, canRun, equippedArtifacts, inventoryArtifacts, isTeamMode, teamActors } = ctx;
const setNameMap = computed(() => new Map(sets.value.map(item => [item.id, item.name])));

const emit = defineEmits<{
  'run-dust-single': [options: Omit<ProjectionTaskFor<'dust-single'>, 'subkind' | 'document' | 'target' | 'actorId' | 'candidateSets'>];
  'run-dust-rank': [options: Omit<ProjectionTaskFor<'dust-rank'>, 'subkind' | 'document' | 'target' | 'actorId' | 'candidateSets' | 'inventory'>];
  'run-team-dust-rank': [options: Omit<ProjectionTaskFor<'team-dust-rank'>, 'subkind' | 'document' | 'target' | 'actorId' | 'candidateSets' | 'inventory'>];
  cancel: [];
}>();

const dustModeOptions = [
  { value: 'single', label: '单件精算', title: '针对指定的单件 +20 五星圣遗物，对比全部 6 组自选双副词条组合的重塑收益' },
  { value: 'rank', label: '全库洗练排行', title: '扫描角色当前穿戴与仓库中所有 +20 五星圣遗物，按每颗尘提伤排序找出最值得重塑的圣遗物' },
];

const guaranteeOptions = [
  { value: 2, label: '普通保底 2次', title: '常规重塑：所选 2 条副词条合计至少获得 2 次强化命中' },
  { value: 3, label: '高阶保底 3次', title: '高阶重塑：所选 2 条副词条合计至少获得 3 次强化命中' },
  { value: 4, label: '终阶保底 4次', title: '终阶重塑：所选 2 条副词条合计至少获得 4 次强化命中' },
];

const initialLinesOptions = [
  { value: 'auto', label: '自动推算', title: '根据 4 条副词条的现有数值自动反推初始 3 词条与 4 词条的可能概率' },
  { value: 3, label: '初始 3 词条', title: '强制按初始 3 词条计算（满级共 4 次有效强化分配）' },
  { value: 4, label: '初始 4 词条', title: '强制按初始 4 词条计算（满级共 5 次有效强化分配）' },
];

const rankSetConstraintOptions = [
  { value: 'keep', label: '保持当前套装', title: '仅评估不会破坏角色当前套装效果的圣遗物候选' },
  { value: 'any', label: '不限套装', title: '扫描全部 +20 五星圣遗物，不限制最终配装的套装约束' },
];

const rankTopNOptions = [
  { value: 10, label: 'Top 10', title: '排行榜仅展示收益最高的 10 条方案' },
  { value: 20, label: 'Top 20', title: '排行榜展示收益最高的 20 条方案' },
];

const dustMode = ref<'single' | 'rank'>('single');
const guaranteeTier = ref<DustGuaranteeTier>(2);
const initialLinesChoice = ref<'auto' | 3 | 4>('auto');
const selectedDustArtifactId = ref('');
const selectedDustPairKey = ref('');
const rankSetMode = ref<'keep' | 'any'>('keep');
const rankTopN = ref<10 | 20>(10);

function isEligibleDustArtifact(item: AccountArtifact): boolean {
  return Boolean(
    item.real
    && !item.mona?.setIdentityPending
    && item.real.rarity === 5
    && item.real.level >= 20
    && item.real.substats.length === 4,
  );
}

const equippedIdSet = computed(() => new Set(equippedArtifacts.value.map(item => item.id)));

const dustCandidateItems = computed<AccountArtifact[]>(() => {
  const seen = new Set<string>();
  const list: AccountArtifact[] = [];
  const equippedSorted = [...equippedArtifacts.value].sort(
    (a, b) => PROJECTION_SLOT_ORDER.indexOf(a.slot) - PROJECTION_SLOT_ORDER.indexOf(b.slot),
  );
  for (const item of [...equippedSorted, ...inventoryArtifacts.value]) {
    if (!isEligibleDustArtifact(item) || seen.has(item.id)) continue;
    seen.add(item.id);
    list.push(item);
  }
  return list;
});

const dustPickerOptions = computed(() =>
  dustCandidateItems.value.map(item =>
    formatArtifactPickerOption(item, setNameMap.value, equippedIdSet.value.has(item.id) ? '[已穿戴] ' : ''),
  ),
);

const selectedDustArtifact = computed<AccountArtifact | undefined>(() =>
  dustCandidateItems.value.find(item => item.id === selectedDustArtifactId.value),
);

watch(dustCandidateItems, items => {
  if (!items.length) {
    selectedDustArtifactId.value = '';
    return;
  }
  if (!items.some(item => item.id === selectedDustArtifactId.value)) {
    selectedDustArtifactId.value = items[0].id;
  }
}, { immediate: true });

watch(() => props.dustSingleResult, res => {
  selectedDustPairKey.value = res ? substatPairKey(res.bestOption.selectedStats) : '';
}, { immediate: true });

const selectedDustOption = computed<DustPairOptionResult | null>(() => {
  const res = props.dustSingleResult;
  return res
    ? (res.allOptions.find(opt => substatPairKey(opt.selectedStats) === selectedDustPairKey.value) ?? res.bestOption)
    : null;
});

const dustHistogramOption = computed(() =>
  (props.dustSingleResult && selectedDustOption.value)
    ? buildGainHistogramOption(selectedDustOption.value.gainHistogram, props.dustSingleResult.baseDamage, 'hydro')
    : null,
);

const activeDustRankResult = computed(() => (isTeamMode.value ? (props.teamDustRankResult ?? null) : props.dustRankResult));
const teamActorsSignature = computed(() => buildTeamActorsPayload(teamActors.value));
const activeStalenessSlot = computed<'single' | 'rank' | 'team-rank'>(() =>
  isTeamMode.value ? 'team-rank' : dustMode.value,
);

const staleness = useProjectionStaleness<'single' | 'rank' | 'team-rank'>(
  {
    single: {
      result: () => props.dustSingleResult,
      signature: () => JSON.stringify({
        guaranteeTier: guaranteeTier.value,
        initialLinesChoice: initialLinesChoice.value,
        selectedDustArtifactId: selectedDustArtifactId.value,
      }),
    },
    rank: {
      result: () => props.dustRankResult,
      signature: () => JSON.stringify({
        guaranteeTier: guaranteeTier.value,
        rankSetMode: rankSetMode.value,
        rankTopN: rankTopN.value,
      }),
    },
    'team-rank': {
      result: () => props.teamDustRankResult ?? null,
      signature: () => JSON.stringify({
        guaranteeTier: guaranteeTier.value,
        rankTopN: rankTopN.value,
        actors: teamActorsSignature.value,
      }),
    },
  },
  activeStalenessSlot,
  { running },
);

const canTriggerRun = computed(() => {
  if (!canRun.value) return false;
  if (isTeamMode.value) return Boolean(teamActors.value?.length);
  return dustMode.value === 'single' ? Boolean(selectedDustArtifact.value) : true;
});

const runButtonLabel = computed(() => {
  if (isTeamMode.value) return '扫描全队洗练总榜';
  return dustMode.value === 'single' ? '计算重塑收益' : '扫描全库候选';
});

const runButtonTitle = computed(() => {
  if (isTeamMode.value) return '扫描全队各角色穿戴与圣遗物库中所有 +20 五星圣遗物，按每颗尘带来的全队提伤排序';
  return dustMode.value === 'single'
    ? '精确枚举所选圣遗物全部 6 组双副词条自选方案的期望提升与分布'
    : '扫描当前角色已装备与圣遗物库中的所有 +20 五星圣遗物';
});

function inferEquippedSetConstraint(): OptimizerSetConstraint {
  if (rankSetMode.value === 'any') return { mode: 'any' };
  const counts = new Map<string, number>();
  for (const item of equippedArtifacts.value) {
    const setId = item.real?.setId;
    if (!setId || setId === 'none') continue;
    counts.set(setId, (counts.get(setId) ?? 0) + 1);
  }
  const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  const four = sorted.find(([, count]) => count >= 4)?.[0];
  if (four) return { mode: 'set4', setId: four };
  const twos = sorted.filter(([, count]) => count >= 2).map(([id]) => id);
  if (twos.length >= 2) return { mode: 'set22', pairs: [[twos[0], twos[1]]] };
  if (twos.length === 1) return { mode: 'set2', setId: twos[0] };
  return { mode: 'any' };
}

function emitSingleRun(targetArtifact: AccountArtifact) {
  staleness.capturePending('single');
  emit('run-dust-single', {
    targetArtifact,
    guaranteeTier: guaranteeTier.value,
    ...(initialLinesChoice.value === 'auto' ? {} : { initialLinesOverride: initialLinesChoice.value }),
    tierPrecision: 'exact',
  });
}

function handleRun() {
  if (!canTriggerRun.value) return;
  if (!isTeamMode.value && dustMode.value === 'single' && selectedDustArtifact.value) {
    emitSingleRun(selectedDustArtifact.value);
    return;
  }
  if (isTeamMode.value) {
    const actors = buildTeamActorsPayload(teamActors.value);
    if (!actors.length) return;
    staleness.capturePending('team-rank');
    emit('run-team-dust-rank', {
      actors,
      guaranteeTier: guaranteeTier.value,
      topN: rankTopN.value,
    });
    return;
  }
  staleness.capturePending('rank');
  emit('run-dust-rank', {
    guaranteeTier: guaranteeTier.value,
    setConstraint: inferEquippedSetConstraint(),
    topN: rankTopN.value,
  });
}

function handleCancel() {
  staleness.clearPending();
  emit('cancel');
}

function jumpToDustSingle(pieceId: string) {
  if (isTeamMode.value) return;
  const target = dustCandidateItems.value.find(item => item.id === pieceId);
  if (!target) return;
  selectedDustArtifactId.value = target.id;
  dustMode.value = 'single';
  if (canRun.value && !running.value) {
    emitSingleRun(target);
  }
}
</script>

<template>
  <div class="ui-stack" data-gap="lg">
    <ProjectionPanelFrame
      mode="card"
      :title="isTeamMode ? '全队启圣之尘洗练配置' : '启圣之尘配置'"
      :aria-label="isTeamMode ? '全队启圣之尘洗练配置' : '启圣之尘配置'"
      hint="保留原 4 条副词条种类，重塑后二选一保留更优结果"
      :running="running"
      :can-run="canTriggerRun"
      :run-label="runButtonLabel"
      :run-title="runButtonTitle"
      :cancel-title="isTeamMode ? '中止当前全队洗练总榜扫描' : (dustMode === 'single' ? '中止当前重塑收益计算' : '中止当前全库扫描')"
      :stale="staleness.isStale.value"
      @run="handleRun"
      @cancel="handleCancel"
    >
      <template v-if="isTeamMode">
        <div class="ui-cluster" data-align="end" data-gap="lg">
          <UiField label="保底档位" label-title="选择重塑时保底命中自选 2 条副词条的最低强化次数">
            <ChoiceGroup
              joined
              small
              tone="primary"
              label="启圣之尘保底档位"
              :model-value="guaranteeTier"
              :options="guaranteeOptions"
              @update:model-value="guaranteeTier = Number($event) as DustGuaranteeTier"
            />
          </UiField>
          <UiField label="展示数量" label-title="控制全队洗练总榜最多展示的方案条数">
            <ChoiceGroup
              joined
              small
              tone="info"
              label="排行数量上限"
              :model-value="rankTopN"
              :options="rankTopNOptions"
              @update:model-value="rankTopN = Number($event) as 10 | 20"
            />
          </UiField>
        </div>
      </template>

      <template v-else>
        <div class="ui-cluster" data-align="end" data-gap="lg">
          <UiField label="分析模式" label-title="切换单件六方案精算或全库横向洗练排行">
            <ChoiceGroup
              joined
              small
              tone="info"
              label="启圣之尘分析模式"
              :model-value="dustMode"
              :options="dustModeOptions"
              @update:model-value="dustMode = $event as 'single' | 'rank'"
            />
          </UiField>
          <UiField label="保底档位" label-title="选择重塑时保底命中自选 2 条副词条的最低强化次数">
            <ChoiceGroup
              joined
              small
              tone="primary"
              label="启圣之尘保底档位"
              :model-value="guaranteeTier"
              :options="guaranteeOptions"
              @update:model-value="guaranteeTier = Number($event) as DustGuaranteeTier"
            />
          </UiField>
        </div>

        <template v-if="dustMode === 'single'">
          <div class="ui-cluster" data-align="end" data-gap="lg">
            <UiField class="grow-field" label="目标圣遗物（+20 五星）" label-title="选择需要评估启圣之尘重塑的 +20 满级五星圣遗物">
              <SingleSelectPicker
                v-if="dustPickerOptions.length"
                :model-value="selectedDustArtifactId"
                :options="dustPickerOptions"
                label="选择重塑目标圣遗物"
                image-kind="artifacts"
                @update:model-value="selectedDustArtifactId = $event"
              />
              <UiBanner v-else variant="empty">暂无可用的满级五星圣遗物</UiBanner>
            </UiField>

            <UiField label="初始词条数" label-title="决定重塑时可用的总强化次数（初始 4 词条共 5 次强化，初始 3 词条共 4 次强化）">
              <ChoiceGroup
                joined
                small
                tone="special"
                label="初始词条数判定"
                :model-value="initialLinesChoice"
                :options="initialLinesOptions"
                @update:model-value="initialLinesChoice = ($event === 'auto' ? 'auto' : Number($event) as 3 | 4)"
              />
            </UiField>
          </div>

          <div
            v-if="selectedDustArtifact?.real"
            class="artifact-item-card preview-card-wrap"
            :data-rarity="selectedDustArtifact.real.rarity"
            data-density="compact"
          >
            <ArtifactSummary :item="selectedDustArtifact" variant="compact" hide-wearers />
          </div>
        </template>

        <template v-else>
          <div class="ui-cluster" data-align="end" data-gap="lg">
            <UiField label="套装约束" label-title="限定是否必须维持角色当前穿戴的套装效果">
              <ChoiceGroup
                joined
                small
                tone="primary"
                label="全库扫描套装约束"
                :model-value="rankSetMode"
                :options="rankSetConstraintOptions"
                @update:model-value="rankSetMode = $event as 'keep' | 'any'"
              />
            </UiField>
            <UiField label="展示数量" label-title="控制洗练排行最多展示的方案条数">
              <ChoiceGroup
                joined
                small
                tone="info"
                label="排行数量上限"
                :model-value="rankTopN"
                :options="rankTopNOptions"
                @update:model-value="rankTopN = Number($event) as 10 | 20"
              />
            </UiField>
          </div>
        </template>
      </template>
    </ProjectionPanelFrame>

    <template v-if="!isTeamMode && dustMode === 'single' && dustSingleResult">
      <div class="ui-stack" data-gap="lg">
        <div class="ui-split">
          <h3>重塑收益精算结果</h3>
          <UiBadge tone="neutral" title="根据当前数值推算这件圣遗物原本就是初始 4 词条（重塑时有 5 次强化）的概率">
            初始四词条概率 {{ formatSharePct(dustSingleResult.initialFourLineProbability, 0) }}
          </UiBadge>
        </div>

        <dl class="ui-auto-grid" data-gap="md" style="--grid-min: 160px">
          <UiCard padding="sm" class="kpi-highlight" tone="primary" selected title="所有自选组合中每颗启圣之尘期望提伤最高的两条副词条">
            <dt class="ui-kpi-label">最优自选 2 词条</dt>
            <dd class="ui-kpi-value ui-tabular">{{ formatSubstatPair(dustSingleResult.bestOption.selectedStats) }}</dd>
          </UiCard>
          <UiCard padding="sm" title="生之花与死之羽重塑固定消耗 1 颗尘，沙杯冠重塑消耗 2 颗尘">
            <dt class="ui-kpi-label">消耗尘数</dt>
            <dd class="ui-kpi-value ui-tabular">{{ dustSingleResult.dustCost }} 尘</dd>
          </UiCard>
          <UiCard padding="sm" class="kpi-highlight" tone="info" selected title="使用最优自选组合重塑并择优保留后，预期平均带来的伤害提升">
            <dt class="ui-kpi-label">期望提升</dt>
            <dd class="ui-kpi-value ui-tabular">{{ formatSignedDamage(dustSingleResult.bestOption.expectedGain) }}</dd>
            <dd class="ui-kpi-meta">{{ formatSignedGainPct(dustSingleResult.bestOption.expectedGainRatio) }}</dd>
          </UiCard>
          <UiCard padding="sm" title="按花羽耗 1 颗、沙杯冠耗 2 颗折算，平均每用 1 颗启圣之尘换来的期望提伤">
            <dt class="ui-kpi-label">每颗尘提伤</dt>
            <dd class="ui-kpi-value ui-tabular">{{ formatSignedGainPct(dustSingleResult.bestOption.gainRatioPerDust) }} / 尘</dd>
          </UiCard>
          <UiCard padding="sm" title="重塑后的最终伤害严格高于重塑前当前伤害的概率">
            <dt class="ui-kpi-label">变强概率</dt>
            <dd class="ui-kpi-value ui-tabular">{{ formatSharePct(dustSingleResult.bestOption.improveProbability) }}</dd>
          </UiCard>
          <UiCard padding="sm" title="重塑后最终伤害相比当前至少提升 2% 的概率">
            <dt class="ui-kpi-label">提伤≥2%概率</dt>
            <dd class="ui-kpi-value ui-tabular">{{ formatSharePct(dustSingleResult.bestOption.probGainAtLeast2Pct) }}</dd>
          </UiCard>
        </dl>

        <UiTable label="六组自选词条方案对比">
          <thead>
            <tr>
              <th title="重塑前从 4 条副词条中锁定保底命中的 2 条副词条组合">自选 2 词条</th>
              <th class="num" title="重塑并择优保留后带来的平均伤害增量">期望提升</th>
              <th class="num" title="期望提升占当前基准伤害的百分比">提升比例</th>
              <th class="num" title="按花羽耗 1 颗、沙杯冠耗 2 颗折算，平均每用 1 颗启圣之尘换来的期望提伤">每颗尘提伤</th>
              <th class="num" title="重塑结果严格强于当前数值的概率">变强概率</th>
              <th class="num" title="重塑后伤害相比当前提升至少 2% 的概率">≥2%概率</th>
              <th class="num" title="重塑后伤害相比当前提升至少 5% 的概率">≥5%概率</th>
              <th class="num" title="重塑后约一半情况能够达到的中位伤害水平">中等运气</th>
              <th class="num" title="重塑后运气较好的前 10% 情况能够达到的伤害水平">偏欧上限</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="opt in dustSingleResult.allOptions"
              :key="substatPairKey(opt.selectedStats)"
              tabindex="0"
              class="is-clickable"
              :class="{
                'is-selected': selectedDustOption && substatPairKey(opt.selectedStats) === substatPairKey(selectedDustOption.selectedStats),
                'is-best': substatPairKey(opt.selectedStats) === substatPairKey(dustSingleResult.bestOption.selectedStats),
              }"
              :aria-selected="selectedDustOption ? substatPairKey(opt.selectedStats) === substatPairKey(selectedDustOption.selectedStats) : false"
              @click="selectedDustPairKey = substatPairKey(opt.selectedStats)"
              @keydown="handleInteractiveRowKeydown($event, () => { selectedDustPairKey = substatPairKey(opt.selectedStats); })"
            >
              <td>
                <span class="ui-cluster" data-gap="sm">
                  <strong>{{ formatSubstatPair(opt.selectedStats) }}</strong>
                  <UiBadge
                    v-if="substatPairKey(opt.selectedStats) === substatPairKey(dustSingleResult.bestOption.selectedStats)"
                    variant="outline"
                    tone="primary"
                    size="sm"
                  >最优</UiBadge>
                </span>
              </td>
              <td class="num">{{ formatSignedDamage(opt.expectedGain) }}</td>
              <td class="num">{{ formatSignedGainPct(opt.expectedGainRatio) }}</td>
              <td class="num">{{ formatSignedGainPct(opt.gainRatioPerDust) }}</td>
              <td class="num">{{ formatSharePct(opt.improveProbability) }}</td>
              <td class="num">{{ formatSharePct(opt.probGainAtLeast2Pct) }}</td>
              <td class="num">{{ formatSharePct(opt.probGainAtLeast5Pct) }}</td>
              <td class="num">{{ formatExpected(opt.quantiles.p50) }}</td>
              <td class="num">{{ formatExpected(opt.quantiles.p90) }}</td>
            </tr>
          </tbody>
        </UiTable>

        <div v-if="dustHistogramOption" class="ui-stack" data-gap="md">
          <div class="ui-split">
            <h3 class="ui-field-label" title="展示所选双词条重塑方案在不同提伤幅度区间内的概率分布">收益分布直方图</h3>
            <UiBadge v-if="selectedDustOption" tone="neutral">{{ formatSubstatPair(selectedDustOption.selectedStats) }}</UiBadge>
          </div>
          <EChartCanvas :option="dustHistogramOption" :height="260" label="启圣之尘重塑收益分布" />
        </div>
      </div>
    </template>

    <template v-if="(isTeamMode || dustMode === 'rank') && activeDustRankResult">
      <div class="ui-stack" data-gap="lg">
        <div class="ui-split">
          <h3 :title="isTeamMode ? '跨全队所有角色对比洗练性价比，按全队每颗尘提伤从高到低排列' : '扫描角色装备与库存候选，按每颗尘提伤从高到低排列'">
            {{ isTeamMode ? '全队洗练总榜（按每颗尘提伤排序）' : '全库洗练排行（按每颗尘提伤排序）' }}
          </h3>
          <UiBadge tone="neutral" title="本次扫描参与对比的满级五星圣遗物数量">已扫描 {{ activeDustRankResult.scannedCount }} 件</UiBadge>
        </div>

        <UiBanner v-if="!activeDustRankResult.entries.length" variant="empty">
          {{ isTeamMode ? '当前队伍条件下无符合要求的满级五星圣遗物' : '当前条件下无符合要求的满级五星圣遗物' }}
        </UiBanner>

        <UiTable v-else :label="isTeamMode ? '全队启圣之尘洗练总榜' : '全库启圣之尘洗练排行'">
          <thead>
            <tr>
              <th v-if="isTeamMode" title="洗练后由该角色穿戴以换取全队总伤提升">角色</th>
              <th title="圣遗物部位">部位</th>
              <th title="圣遗物所属套装">套装</th>
              <th title="圣遗物主词条">主词条</th>
              <th title="当前该圣遗物是已穿戴在角色身上还是位于圣遗物库中">状态</th>
              <th class="num" title="生之花与死之羽重塑耗 1 颗尘，沙杯冠耗 2 颗尘">消耗尘数</th>
              <th class="num" title="根据当前数值推算这件圣遗物原本就是初始 4 词条（重塑时有 5 次强化）的概率">初始四词条概率</th>
              <th title="该件圣遗物性价比最高的自选 2 条副词条组合">推荐自选词条</th>
              <th class="num" :title="isTeamMode ? '按推荐方案重塑并择优保留后，预期给全队带来的总伤提升比例' : '按推荐方案重塑并择优保留后，预期带来的伤害提升比例'">期望提升</th>
              <th class="num" title="按花羽耗 1 颗、沙杯冠耗 2 颗折算，平均每用 1 颗启圣之尘换来的期望提伤">每颗尘提伤</th>
              <th class="num" title="重塑结果严格强于当前基准的概率">变强概率</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="(entry, idx) in activeDustRankResult.entries"
              :key="isTeamMode ? `${entry.actorName}-${entry.pieceId}-${idx}` : entry.pieceId"
              :tabindex="isTeamMode ? undefined : 0"
              :class="{ 'is-clickable': !isTeamMode }"
              @click="!isTeamMode && jumpToDustSingle(entry.pieceId)"
              @keydown="!isTeamMode && handleInteractiveRowKeydown($event, () => jumpToDustSingle(entry.pieceId))"
            >
              <td v-if="isTeamMode"><strong>{{ entry.actorName }}</strong></td>
              <td>{{ formatProjectionSlot(entry.slot) }}</td>
              <td>{{ setNameMap.get(entry.setId) ?? entry.setId }}</td>
              <td>{{ shortProjectionStat(entry.mainStat) }}</td>
              <td>
                <UiBadge variant="outline" :tone="entry.isEquipped ? 'primary' : 'neutral'" size="sm">
                  {{ entry.isEquipped ? '已穿戴' : '库存' }}
                </UiBadge>
              </td>
              <td class="num">{{ entry.dustCost }}</td>
              <td class="num">{{ formatSharePct(entry.initialFourLineProbability, 0) }}</td>
              <td><strong>{{ formatSubstatPair(entry.bestSelectedStats) }}</strong></td>
              <td class="num">{{ formatSignedGainPct(entry.expectedGainRatio) }}</td>
              <td class="num is-accent">{{ formatSignedGainPct(entry.gainRatioPerDust) }}</td>
              <td class="num">{{ formatSharePct(entry.improveProbability) }}</td>
            </tr>
          </tbody>
        </UiTable>
      </div>
    </template>
  </div>
</template>
