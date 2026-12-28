<script setup lang="ts">
import { computed, toRef } from 'vue';
import type {
  EnhanceStrategyPreset,
  FarmingEvolutionResult,
  FarmingRoiCompareResult,
  FarmingSolverMode,
  FarmingStartMode,
  ProjectionProgress,
} from '@leyline/engine';
import { formatAnalysisProgressPhase } from '../../entities/project/analysis/use-analysis-worker';
import ChoiceGroup from '../../shared/workbench/ChoiceGroup.vue';
import SingleSelectPicker from '../../shared/workbench/SingleSelectPicker.vue';
import UiBadge from '../../shared/ui/UiBadge.vue';
import UiButton from '../../shared/ui/UiButton.vue';
import UiCard from '../../shared/ui/UiCard.vue';
import UiDisclosureHeading from '../../shared/ui/UiDisclosureHeading.vue';
import UiField from '../../shared/ui/UiField.vue';
import UiNumberStepper from '../../shared/ui/UiNumberStepper.vue';
import {
  PROJECTION_ELIXIR_OPTIONS,
  PROJECTION_SET_MODE_OPTIONS,
  PROJECTION_SOLVER_OPTIONS,
  PROJECTION_START_MODE_OPTIONS,
  PROJECTION_STRATEGY_OPTIONS,
  PROJECTION_TRIALS_OPTIONS,
  readInputValue,
  type ProjectionTargetSetMode,
  type SetEntry,
  type TeamActorOptionInput,
} from './projection-options';
import ProjectionFarmingResults from './ProjectionFarmingResults.vue';
import ProjectionPanelFrame from './ProjectionPanelFrame.vue';
import { useProjectionFarming, type FarmingTaskOptions } from './use-projection-farming';

const props = withDefaults(defineProps<{
  sets: readonly SetEntry[];
  defaultSetId: string;
  baseDamage: number | null;
  running: boolean;
  progress: ProjectionProgress | null;
  error?: string;
  canRun: boolean;
  evolutionResult: FarmingEvolutionResult | null;
  roiResult: FarmingRoiCompareResult | null;
  isTeamMode?: boolean;
  teamActors?: readonly TeamActorOptionInput[];
  teamEvolutionResult?: FarmingEvolutionResult | null;
  teamRoiResult?: FarmingRoiCompareResult | null;
}>(), {
  error: '',
  isTeamMode: false,
  teamActors: () => [],
  teamEvolutionResult: null,
  teamRoiResult: null,
});

const emit = defineEmits<{
  'run-evolution': [options: FarmingTaskOptions<'evolution'>];
  'run-team-evolution': [options: FarmingTaskOptions<'team-evolution'>];
  'run-roi': [options: FarmingTaskOptions<'roi'>];
  'run-team-roi': [options: FarmingTaskOptions<'team-roi'>];
  cancel: [];
  clear: [];
}>();

const farming = useProjectionFarming({
  sets: toRef(props, 'sets'),
  defaultSetId: toRef(props, 'defaultSetId'),
  canRun: toRef(props, 'canRun'),
  running: toRef(props, 'running'),
  isTeamMode: toRef(props, 'isTeamMode'),
  teamActors: toRef(props, 'teamActors'),
  evolutionResult: toRef(props, 'evolutionResult'),
  teamEvolutionResult: toRef(props, 'teamEvolutionResult'),
  roiResult: toRef(props, 'roiResult'),
  teamRoiResult: toRef(props, 'teamRoiResult'),
});

const progressPhaseLabel = computed(() => {
  const phase = props.progress?.phase ?? '';
  const channelLabel = phase.startsWith('comparing:')
    ? (farming.channels.value.find(item => item.id === phase.slice('comparing:'.length))?.label || '对比方案')
    : undefined;
  return formatAnalysisProgressPhase(phase, { channelLabel, fallback: '准备中' });
});

const staleMessage = computed(() => {
  if (farming.isCompareMode.value && farming.displayMode.value === 'evolution') {
    return '已添加对比方案，当前仍展示上次成长曲线，点击「开始对比」以切换为多方案收益对比。';
  }
  if (!farming.isCompareMode.value && farming.displayMode.value === 'roi') {
    return '当前仅保留 1 套方案，点击「开始推演」以更新成长曲线与部位诊断。';
  }
  return '参数已修改，当前展示为上次推演结果，重新计算即可更新。';
});

function handleRun() {
  const emission = farming.buildRunEmission();
  if (!emission) return;
  if (emission.kind === 'evolution') emit('run-evolution', emission.options);
  else if (emission.kind === 'team-evolution') emit('run-team-evolution', emission.options);
  else if (emission.kind === 'roi') emit('run-roi', emission.options);
  else emit('run-team-roi', emission.options);
}

function handleCancel() {
  farming.clearPending();
  emit('cancel');
}

function handleClear() {
  farming.resetScopeSnapshots();
  emit('clear');
}

function handleActorCheck(actorId: string, event: Event) {
  farming.setActorIncluded(actorId, (event.target as HTMLInputElement).checked);
}
</script>

<template>
  <ProjectionPanelFrame
    :title="isTeamMode ? '全队刷本推演' : '刷本推演'"
    aria-label="刷本推演"
    :base-damage="baseDamage"
    :base-damage-label="isTeamMode ? '全队基准' : '当前基准'"
    :running="running"
    :progress="progress"
    :progress-phase-label="progressPhaseLabel"
    :progress-label="farming.isCompareMode.value ? '收益对比进度' : '推演进度'"
    :error="error"
    :stale="farming.isStale.value"
    :stale-message="staleMessage"
    :show-clear="farming.hasActiveResult.value"
    :can-run="farming.canStart.value"
    :run-label="farming.isCompareMode.value ? '开始对比' : '开始推演'"
    :run-title="farming.isCompareMode.value
      ? (isTeamMode ? '横向对比各方案对全队总伤害的刷本回报率' : '横向对比各刷本方案的体力回报率')
      : (isTeamMode ? '按全队配置与刷本方案开始成长推演' : '按当前参数开始圣遗物成长推演')"
    :cancel-title="farming.isCompareMode.value ? '中止正在进行的收益对比' : '中止正在进行的推演计算'"
    @run="handleRun"
    @cancel="handleCancel"
    @clear="handleClear"
  >
    <template #title-extra>
      <UiBadge :tone="farming.isCompareMode.value ? 'info' : 'primary'" size="sm">
        {{ farming.isCompareMode.value ? `${farming.channels.value.length} 方案收益对比` : '单方案成长推演' }}
      </UiBadge>
    </template>

    <UiCard>
      <div class="ui-cluster" data-align="end" data-gap="lg">
        <UiField label="推演起点" label-title="决定推演开始时已穿戴和备选的圣遗物基础">
          <ChoiceGroup
            joined
            small
            tone="primary"
            label="推演起点"
            :model-value="farming.startMode.value"
            :options="PROJECTION_START_MODE_OPTIONS"
            :disabled="running"
            @update:model-value="farming.startMode.value = $event as FarmingStartMode"
          />
        </UiField>
        <UiField label="最大刷本次数" label-title="推演累计刷取秘境的总次数，每 1 次消耗 20 点体力，右侧同步换算体力与天数">
          <div class="ui-cluster" data-gap="md">
            <div class="stepper-box">
              <UiNumberStepper
                :model-value="farming.maxRuns.value"
                :minimum="10"
                :maximum="2000"
                :step="30"
                :disabled="running"
                label="最大刷本次数"
                @update:model-value="farming.maxRuns.value = $event"
              />
            </div>
            <UiBadge tone="neutral" title="按每次刷本消耗 20 点原粹树脂计算">{{ farming.equivalentResin.value }} 体力</UiBadge>
            <UiBadge tone="neutral" title="按上方日均体力折算的自然天数">约 {{ farming.equivalentDays.value }} 天</UiBadge>
          </div>
        </UiField>
        <UiField class="stepper-box" label="日均体力" label-title="每天投入该副本的体力，用于将刷本次数换算为现实自然天数">
          <UiNumberStepper
            :model-value="farming.resinPerDay.value"
            :minimum="20"
            :maximum="720"
            :step="20"
            :disabled="running"
            label="日均体力"
            @update:model-value="farming.resinPerDay.value = $event"
          />
        </UiField>
        <UiField label="推算方式" label-title="选择采用概率快速推算还是逐次模拟真实刷本过程">
          <ChoiceGroup
            joined
            small
            tone="special"
            label="推算方式"
            :model-value="farming.solver.value"
            :options="PROJECTION_SOLVER_OPTIONS"
            :disabled="running"
            @update:model-value="farming.solver.value = $event as FarmingSolverMode"
          />
        </UiField>
        <UiField v-if="farming.solver.value === 'monte-carlo'" label="模拟轮数" label-title="精细模拟时重复运行的随机刷本轨迹数量，越多曲线越平稳">
          <ChoiceGroup
            joined
            small
            tone="info"
            label="模拟轮数"
            :model-value="farming.trials.value"
            :options="PROJECTION_TRIALS_OPTIONS"
            :disabled="running"
            @update:model-value="farming.trials.value = Number($event)"
          />
        </UiField>
      </div>

      <UiField
        v-if="isTeamMode"
        label="全队参与配置"
        label-title="勾选参与本次全队推演的队员，并可单独调整每位队员希望凑齐的目标套装"
      >
        <div class="ui-auto-grid" data-gap="md" style="--grid-min: 240px">
          <UiCard
            v-for="actor in farming.teamActorList.value"
            :key="actor.actorId"
            surface="raised"
            padding="sm"
            class="team-actor-card"
            :class="{ 'is-inactive': !actor.state.included }"
            :tone="actor.state.included ? 'primary' : undefined"
            :selected="actor.state.included"
          >
            <label class="team-actor-check" title="勾选后将该队员计入全队伤害统计与圣遗物分配">
              <input
                type="checkbox"
                :checked="actor.state.included"
                :disabled="running"
                @change="handleActorCheck(actor.actorId, $event)"
              >
              <span class="ui-truncate">{{ actor.actorName }}</span>
            </label>
            <SingleSelectPicker
              :model-value="actor.state.targetSetId"
              :options="farming.setPickerOptions.value"
              :label="`${actor.actorName} 目标套装`"
              allow-empty
              empty-label="不限套装"
              image-kind="artifacts"
              :disabled="running || !actor.state.included || farming.setPickerOptions.value.length === 0"
              @update:model-value="farming.setActorTargetSet(actor.actorId, $event)"
              @clear="farming.setActorTargetSet(actor.actorId, '')"
            />
          </UiCard>
        </div>
      </UiField>

      <div v-else class="ui-cluster" data-align="end" data-gap="lg">
        <UiField label="目标套装" label-title="限制最终毕业配装需要激活的套装件数形式">
          <ChoiceGroup
            joined
            small
            tone="primary"
            label="目标套装"
            :model-value="farming.setMode.value"
            :options="PROJECTION_SET_MODE_OPTIONS"
            :disabled="running"
            @update:model-value="farming.setMode.value = $event as ProjectionTargetSetMode"
          />
        </UiField>
        <UiField v-if="farming.setMode.value === 'set4'" class="picker-field" label="目标 4 件套" label-title="选择希望凑齐 4 件套效果的目标圣遗物套装">
          <SingleSelectPicker
            :model-value="farming.primarySetId.value"
            :options="farming.setPickerOptions.value"
            label="选择目标 4 件套"
            image-kind="artifacts"
            :disabled="running || farming.setPickerOptions.value.length === 0"
            @update:model-value="farming.primarySetId.value = $event"
          />
        </UiField>
        <template v-else-if="farming.setMode.value === 'set22'">
          <UiField class="picker-field" label="套装 A（2 件）" label-title="2+2 配装所需的第一套圣遗物">
            <SingleSelectPicker
              :model-value="farming.primarySetId.value"
              :options="farming.setPickerOptions.value"
              label="选择 2+2 套装 A"
              image-kind="artifacts"
              :disabled="running || farming.setPickerOptions.value.length === 0"
              @update:model-value="farming.primarySetId.value = $event"
            />
          </UiField>
          <UiField class="picker-field" label="套装 B（2 件）" label-title="2+2 配装所需的第二套圣遗物">
            <SingleSelectPicker
              :model-value="farming.secondSetId.value"
              :options="farming.setPickerOptions.value"
              label="选择 2+2 套装 B"
              image-kind="artifacts"
              :disabled="running || farming.setPickerOptions.value.length === 0"
              @update:model-value="farming.secondSetId.value = $event"
            />
          </UiField>
        </template>
      </div>

      <div v-if="!isTeamMode" class="ui-stack" data-gap="md">
        <div title="要求换装后的配装必须满足的最低充能或暴击率，未达标的新件不会替换">
          <UiDisclosureHeading
            title="面板下限"
            :expanded="farming.constraintsExpanded.value"
            controls="farming-panel-constraints"
            @toggle="farming.constraintsExpanded.value = !farming.constraintsExpanded.value"
          />
        </div>
        <div v-show="farming.constraintsExpanded.value" id="farming-panel-constraints" class="ui-auto-grid" data-gap="md" style="--grid-min: 168px">
          <UiField label="最低充能%" label-title="限定换装后角色元素充能效率必须达到的最低百分比" for-id="farming-min-er" unit="%">
            <input
              id="farming-min-er"
              class="ui-tabular"
              :value="farming.minErInput.value"
              type="number"
              min="0"
              step="any"
              placeholder="不限"
              autocomplete="off"
              :disabled="running"
              aria-label="最低充能百分比"
              @input="farming.minErInput.value = readInputValue($event)"
            >
          </UiField>
          <UiField label="最低暴击%" label-title="限定换装后角色暴击率必须达到的最低百分比" for-id="farming-min-cr" unit="%">
            <input
              id="farming-min-cr"
              class="ui-tabular"
              :value="farming.minCrInput.value"
              type="number"
              min="0"
              step="any"
              placeholder="不限"
              autocomplete="off"
              :disabled="running"
              aria-label="最低暴击百分比"
              @input="farming.minCrInput.value = readInputValue($event)"
            >
          </UiField>
        </div>
      </div>
    </UiCard>

    <UiCard>
      <div class="ui-split" data-gap="md">
        <div class="ui-cluster" data-gap="md">
          <h3 title="1 套方案推演成长曲线与短板诊断；2 至 3 套方案自动横向对比每 1000 体力收益">
            刷本方案（{{ farming.channels.value.length }}/3）
          </h3>
          <span class="panel-hint">
            {{ farming.isCompareMode.value ? '已切换为多方案每 1000 体力收益对比' : '单方案查看成长曲线，添加对比方案后自动切换收益对比' }}
          </span>
        </div>
        <UiButton
          tone="primary"
          variant="soft"
          size="md"
          :disabled="running || farming.channels.value.length >= 3"
          title="新增一套对比方案（最多支持 3 套）"
          @click="farming.addChannel"
        >+ 添加对比方案</UiButton>
      </div>

      <div class="ui-stack" data-gap="md">
        <UiCard v-for="(ch, index) in farming.channels.value" :key="ch.id" as="article" surface="raised" padding="sm">
          <div v-if="farming.channels.value.length > 1" class="channel-top">
            <UiBadge class="channel-index" tone="info">方案 {{ index + 1 }}</UiBadge>
            <input
              :value="ch.label"
              type="text"
              maxlength="24"
              placeholder="输入方案名称"
              :disabled="running"
              :aria-label="`方案 ${index + 1} 名称`"
              title="自定义该方案在排行榜和图表中的显示名称"
              @input="farming.updateChannel(index, { label: readInputValue($event) })"
            >
            <UiButton
              tone="danger"
              variant="soft"
              size="md"
              :disabled="running || farming.channels.value.length <= 1"
              :aria-label="`移除方案 ${index + 1}`"
              title="删除该对比方案"
              @click="farming.removeChannel(index)"
            >移除</UiButton>
          </div>
          <div class="ui-cluster" data-align="end" data-gap="lg">
            <UiField
              class="picker-field"
              :label="isTeamMode ? '副本主套装' : '刷取副本套装'"
              :label-title="isTeamMode ? '该方案主要刷取的圣遗物副本套装，系统按掉率分配两套产出' : '选择该方案刷取的圣遗物秘境套装，每次消耗 20 体力'"
            >
              <SingleSelectPicker
                :model-value="ch.domainSetId"
                :options="farming.setPickerOptions.value"
                :label="`方案 ${index + 1} 副本套装`"
                image-kind="artifacts"
                :disabled="running || farming.setPickerOptions.value.length === 0"
                @update:model-value="farming.updateChannel(index, { domainSetId: $event })"
              />
            </UiField>
            <UiField
              v-if="isTeamMode"
              class="picker-field"
              label="同副本另一套装"
              label-title="同一副本会同时掉落两套圣遗物，若队里两人分别需要这两套，将会同时受益"
            >
              <SingleSelectPicker
                :model-value="ch.companionSetId"
                :options="farming.setPickerOptions.value"
                :label="`方案 ${index + 1} 同副本另一套装`"
                allow-empty
                empty-label="不指定"
                image-kind="artifacts"
                :disabled="running || farming.setPickerOptions.value.length === 0"
                @update:model-value="farming.updateChannel(index, { companionSetId: $event })"
                @clear="farming.updateChannel(index, { companionSetId: '' })"
              />
            </UiField>
            <UiField class="picker-field" label="还圣奥迹" label-title="将刷本淘汰的五星圣遗物 3 合 1 转化为指定套装，额外加快成型">
              <SingleSelectPicker
                :model-value="ch.strongboxSetId"
                :options="farming.setPickerOptions.value"
                :label="`方案 ${index + 1} 还圣奥迹`"
                allow-empty
                empty-label="不开启"
                image-kind="artifacts"
                :disabled="running || farming.setPickerOptions.value.length === 0"
                @update:model-value="farming.updateChannel(index, { strongboxSetId: $event })"
                @clear="farming.updateChannel(index, { strongboxSetId: '' })"
              />
            </UiField>
            <UiField label="强化策略" label-title="决定什么胚子值得强化以及强化中途的止损标准">
              <ChoiceGroup
                joined
                small
                tone="info"
                :label="`方案 ${index + 1} 强化策略`"
                :model-value="ch.strategyPreset"
                :options="PROJECTION_STRATEGY_OPTIONS"
                :disabled="running"
                @update:model-value="farming.updateChannel(index, { strategyPreset: $event as EnhanceStrategyPreset })"
              />
            </UiField>
            <UiField label="叠加祝圣之霜" label-title="是否在刷本过程中定期消耗祝圣之霜定向制造短板部位">
              <ChoiceGroup
                joined
                small
                tone="special"
                :label="`方案 ${index + 1} 叠加祝圣之霜`"
                :model-value="ch.elixirEnabled ? 'every90' : 'off'"
                :options="PROJECTION_ELIXIR_OPTIONS"
                :disabled="running"
                @update:model-value="farming.updateChannel(index, { elixirEnabled: $event === 'every90' })"
              />
            </UiField>
          </div>
        </UiCard>
      </div>
    </UiCard>

    <ProjectionFarmingResults
      v-if="farming.displayMode.value"
      :mode="farming.displayMode.value"
      :evolution-result="farming.activeEvolutionResult.value"
      :roi-result="farming.activeRoiResult.value"
      :base-damage="baseDamage"
      :is-team-mode="isTeamMode"
    />
  </ProjectionPanelFrame>
</template>
