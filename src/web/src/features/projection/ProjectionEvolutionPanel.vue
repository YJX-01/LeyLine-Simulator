<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import {
  presetEnhanceStrategy,
  type EnhanceStrategyPreset,
  type FarmingEvolutionResult,
  type FarmingSolverMode,
  type FarmingStartMode,
  type OptimizerSetConstraint,
  type OptimizerStatConstraints,
  type ProjectionProgress,
} from '@leyline/engine';
import { formatAnalysisProgressPhase } from '../../entities/project/analysis/use-analysis-worker';
import type {
  ProjectionTaskFor,
  TeamActorInputOption,
} from './types';
import EChartCanvas from '../../shared/charts/EChartCanvas.vue';
import { formatCompactDamage, formatExactInteger, formatSharePct } from '../../shared/charts/echarts-theme';
import ChoiceGroup from '../../shared/ui/ChoiceGroup.vue';
import DisclosureHeading from '../../shared/ui/DisclosureHeading.vue';
import NumberStepper from '../../shared/ui/NumberStepper.vue';
import SingleSelectPicker from '../../shared/ui/SingleSelectPicker.vue';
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
import {
  PROJECTION_ELIXIR_OPTIONS,
  PROJECTION_SET_MODE_OPTIONS,
  PROJECTION_SLOT_ORDER,
  PROJECTION_SOLVER_OPTIONS,
  PROJECTION_START_MODE_OPTIONS,
  PROJECTION_STRATEGY_OPTIONS,
  PROJECTION_TRIALS_OPTIONS,
  formatProjectionSlot,
  readInputValue,
  syncTeamActorStates,
  type ProjectionTargetSetMode,
  type SetEntry,
  type TeamActorLocalState,
  type TeamActorOptionInput,
} from './projection-options';
import ProjectionProgressBanner from './ProjectionProgressBanner.vue';
import ProjectionTeamActorsPicker from './ProjectionTeamActorsPicker.vue';

const props = defineProps<{
  sets: readonly SetEntry[];
  defaultSetId: string;
  baseDamage: number | null;
  running: boolean;
  progress: ProjectionProgress | null;
  canRun: boolean;
  result: FarmingEvolutionResult | null;
  isTeamMode?: boolean;
  teamActors?: readonly TeamActorOptionInput[];
  teamResult?: FarmingEvolutionResult | null;
}>();

const emit = defineEmits<{
  run: [options: Omit<ProjectionTaskFor<'evolution'>, 'subkind' | 'document' | 'target' | 'actorId' | 'candidateSets' | 'inventory'>];
  'run-team': [options: Omit<ProjectionTaskFor<'team-evolution'>, 'subkind' | 'document' | 'target' | 'actorId' | 'candidateSets' | 'inventory'>];
  cancel: [];
  clear: [];
}>();

const axisOptions = [
  { value: 'runs', label: '次数', title: '按刷取秘境的次数查看成长曲线（每次 20 体力）' },
  { value: 'days', label: '天数', title: '按设定的日均体力折算为现实自然天数' },
  { value: 'resin', label: '体力', title: '按累计投入的原粹树脂总量查看成长曲线' },
];

const startMode = ref<FarmingStartMode>('current-build');
const solver = ref<FarmingSolverMode>('analytic');
const setMode = ref<ProjectionTargetSetMode>('set4');
const domainSetId = ref('');
const secondSetId = ref('');
const companionSetId = ref('');
const strongboxSetId = ref('');
const strategyPreset = ref<EnhanceStrategyPreset>('standard');
const elixirMode = ref<'off' | 'every90'>('off');
const maxRuns = ref(180);
const resinPerDay = ref(180);
const trials = ref(600);
const constraintsExpanded = ref(false);
const minErInput = ref('');
const minCrInput = ref('');
const axisMode = ref<EvolutionXAxisMode>('runs');
const teamActorStates = ref<Record<string, TeamActorLocalState>>({});

const setPickerOptions = computed(() => props.sets.map(item => ({ id: item.id, name: item.name })));
const setMap = computed(() => new Map(props.sets.map(item => [item.id, item.name])));

watch(
  () => [props.defaultSetId, props.sets] as const,
  ([nextDefault, list]) => {
    const validIds = new Set(list.map(item => item.id));
    const fallbackPrimary = (nextDefault && validIds.has(nextDefault)) ? nextDefault : (list[0]?.id ?? '');
    if (!domainSetId.value || (validIds.size > 0 && !validIds.has(domainSetId.value))) domainSetId.value = fallbackPrimary;
    const fallbackSecond = list.find(item => item.id !== domainSetId.value)?.id ?? fallbackPrimary;
    if (!secondSetId.value || (validIds.size > 0 && !validIds.has(secondSetId.value))) secondSetId.value = fallbackSecond;
    if (companionSetId.value && validIds.size > 0 && !validIds.has(companionSetId.value)) companionSetId.value = '';
    if (strongboxSetId.value && validIds.size > 0 && !validIds.has(strongboxSetId.value)) strongboxSetId.value = '';
  },
  { immediate: true },
);

watch(
  () => [props.teamActors, props.sets] as const,
  ([actors, list]) => {
    teamActorStates.value = syncTeamActorStates(actors, list, teamActorStates.value);
  },
  { immediate: true, deep: true },
);

const teamActorList = computed(() =>
  (props.teamActors ?? []).map(actor => ({
    ...actor,
    state: teamActorStates.value[actor.actorId] ?? { included: true, targetSetId: '' },
  })),
);

const selectedTeamActors = computed<TeamActorInputOption[]>(() =>
  teamActorList.value
    .filter(item => item.state.included)
    .map(item => ({
      actorId: item.actorId,
      actorName: item.actorName,
      setConstraint: item.state.targetSetId ? { mode: 'set4', setId: item.state.targetSetId } : { mode: 'any' },
    })),
);

const effectiveDomainSetId = computed(() => domainSetId.value || props.defaultSetId || props.sets[0]?.id || '');
const effectiveSecondSetId = computed(() => secondSetId.value || effectiveDomainSetId.value);
const canStart = computed(() =>
  Boolean(props.canRun && !props.running && effectiveDomainSetId.value && (!props.isTeamMode || selectedTeamActors.value.length > 0)),
);
const progressPhaseLabel = computed(() => formatAnalysisProgressPhase(props.progress?.phase, { fallback: '准备中' }));

function setActorIncluded(actorId: string, included: boolean) {
  const current = teamActorStates.value[actorId] ?? { included: true, targetSetId: '' };
  teamActorStates.value[actorId] = { ...current, included };
}

function setActorTargetSet(actorId: string, targetSetId: string) {
  const current = teamActorStates.value[actorId] ?? { included: true, targetSetId: '' };
  teamActorStates.value[actorId] = { ...current, targetSetId };
}

function parsePercentBound(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const num = Number(trimmed);
  return Number.isFinite(num) && num > 0 ? num * 0.01 : undefined;
}

function buildStatConstraints(): OptimizerStatConstraints | undefined {
  const minEnergyRecharge = parsePercentBound(minErInput.value);
  const minCritRate = parsePercentBound(minCrInput.value);
  if (minEnergyRecharge === undefined && minCritRate === undefined) return undefined;
  return {
    ...(minEnergyRecharge !== undefined ? { minEnergyRecharge } : {}),
    ...(minCritRate !== undefined ? { minCritRate } : {}),
  };
}

function buildSetConstraint(): OptimizerSetConstraint {
  if (setMode.value === 'set4') return { mode: 'set4', setId: effectiveDomainSetId.value };
  if (setMode.value === 'set22') return { mode: 'set22', pairs: [[effectiveDomainSetId.value, effectiveSecondSetId.value]] };
  return { mode: 'any' };
}

function handleRun() {
  if (!canStart.value) return;
  const primaryId = effectiveDomainSetId.value;
  const primaryName = setMap.value.get(primaryId) ?? primaryId;
  const sharedChannel = {
    label: primaryName,
    domainSetId: primaryId,
    strongboxSetId: strongboxSetId.value || undefined,
    elixirSchedule: elixirMode.value === 'every90' ? { everyRuns: 90, slot: 'auto-weakest' as const } : undefined,
    strategy: presetEnhanceStrategy(strategyPreset.value),
  };

  if (props.isTeamMode) {
    emit('run-team', {
      actors: selectedTeamActors.value,
      startMode: startMode.value,
      solver: solver.value,
      channel: {
        id: 'team-evolution-main',
        ...sharedChannel,
        companionSetId: companionSetId.value && companionSetId.value !== primaryId ? companionSetId.value : undefined,
      },
      maxRuns: maxRuns.value,
      resinPerDay: resinPerDay.value,
      trials: trials.value,
    });
    return;
  }

  const secondId = effectiveSecondSetId.value;
  emit('run', {
    startMode: startMode.value,
    solver: solver.value,
    setConstraint: buildSetConstraint(),
    statConstraints: buildStatConstraints(),
    channel: {
      id: 'evolution-main',
      ...sharedChannel,
      companionSetId: setMode.value === 'set22' && secondId && secondId !== primaryId ? secondId : undefined,
    },
    maxRuns: maxRuns.value,
    resinPerDay: resinPerDay.value,
    trials: trials.value,
  });
}

const activeResult = computed(() => (props.isTeamMode ? props.teamResult : props.result) ?? null);
const lastPoint = computed(() => {
  const pts = activeResult.value?.points;
  return pts && pts.length > 0 ? pts[pts.length - 1] : null;
});
const fanOption = computed(() =>
  activeResult.value ? buildEvolutionFanChartOption(activeResult.value.points, activeResult.value.baseDamage, axisMode.value) : null,
);
const weaknessOption = computed(() =>
  !props.isTeamMode && props.result ? buildSlotWeaknessChartOption(props.result.slotDiagnosis) : null,
);
const orderedDiagnosis = computed(() =>
  [...(props.result?.slotDiagnosis ?? [])].sort((a, b) => PROJECTION_SLOT_ORDER.indexOf(a.slot) - PROJECTION_SLOT_ORDER.indexOf(b.slot)),
);
const teamContributionOption = computed(() =>
  props.isTeamMode && props.teamResult ? buildTeamActorContributionChartOption(props.teamResult.actorBreakdowns) : null,
);
const histogramOption = computed(() =>
  activeResult.value ? buildGainHistogramOption(activeResult.value.finalGainHistogram, activeResult.value.baseDamage, 'hydro') : null,
);
const offPieceEntries = computed(() => {
  const rates = props.result?.offPieceSlotRate;
  return rates ? PROJECTION_SLOT_ORDER.map(slot => ({ slot, label: formatProjectionSlot(slot), rate: rates[slot] ?? 0 })) : [];
});

function pctWidth(ratio: number): string {
  return !Number.isFinite(ratio) || ratio <= 0 ? '0%' : `${Math.min(100, Math.max(0, ratio * 100)).toFixed(1)}%`;
}
</script>

<template>
  <section class="ui-panel-section projection-panel" aria-label="成长推演">
    <header class="ui-panel-head">
      <div class="ui-panel-title-group">
        <h2>{{ isTeamMode ? '全队成长推演' : '成长推演' }}</h2>
        <span v-if="baseDamage !== null" class="ui-meta-pill" :title="`当前精确基准值：${formatExactInteger(baseDamage)}`">
          {{ isTeamMode ? '全队基准' : '当前基准' }} {{ formatCompactDamage(baseDamage) }}
        </span>
      </div>
      <div class="ui-panel-controls">
        <button
          v-if="activeResult && !running"
          type="button"
          class="ui-action soft"
          data-accent="hydro"
          data-size="md"
          title="清除当前展示的推演结果"
          @click="emit('clear')"
        >清空结果</button>
        <button
          v-if="running"
          type="button"
          class="ui-action"
          data-accent="pyro"
          title="中止正在进行的推演计算"
          @click="emit('cancel')"
        >停止计算</button>
        <button
          v-else
          type="button"
          class="ui-action"
          data-accent="anemo"
          :disabled="!canStart"
          :title="isTeamMode ? '按全队配置与共同刷本策略开始成长推演' : '按当前参数开始圣遗物成长推演'"
          @click="handleRun"
        >开始推演</button>
      </div>
    </header>

    <div class="ui-section-stack">
      <div class="config-card">
        <div class="control-row">
          <div class="ui-field-group">
            <span class="ui-field-label" title="决定推演开始时已穿戴和备选的圣遗物基础">推演起点</span>
            <ChoiceGroup
              joined
              small
              tone="primary"
              label="推演起点"
              :model-value="startMode"
              :options="PROJECTION_START_MODE_OPTIONS"
              :disabled="running"
              @update:model-value="startMode = $event as FarmingStartMode"
            />
          </div>
          <div class="ui-field-group">
            <span class="ui-field-label" title="决定什么胚子值得强化以及强化中途的止损标准">强化策略</span>
            <ChoiceGroup
              joined
              small
              tone="info"
              label="强化策略"
              :model-value="strategyPreset"
              :options="PROJECTION_STRATEGY_OPTIONS"
              :disabled="running"
              @update:model-value="strategyPreset = $event as EnhanceStrategyPreset"
            />
          </div>
          <div class="ui-field-group">
            <span class="ui-field-label" title="是否在刷本过程中定期消耗祝圣之霜定向制造短板部位">叠加祝圣之霜</span>
            <ChoiceGroup
              joined
              small
              tone="special"
              label="叠加祝圣之霜"
              :model-value="elixirMode"
              :options="PROJECTION_ELIXIR_OPTIONS"
              :disabled="running"
              @update:model-value="elixirMode = $event as 'off' | 'every90'"
            />
          </div>
        </div>

        <ProjectionTeamActorsPicker
          v-if="isTeamMode"
          :actors="teamActorList"
          :set-options="setPickerOptions"
          :disabled="running"
          label="全队参与配置"
          label-title="勾选参与本次全队推演的队员，并可单独调整每位队员希望凑齐的目标套装"
          @toggle-included="setActorIncluded"
          @update-set="setActorTargetSet"
        />

        <div class="control-row">
          <template v-if="isTeamMode">
            <div class="ui-field-group picker-field">
              <span class="ui-field-label" title="选择主要刷取的圣遗物副本，系统按游戏掉率分配该副本两套圣遗物的产出">刷取副本主套装</span>
              <SingleSelectPicker
                :model-value="domainSetId"
                :options="setPickerOptions"
                label="选择刷取副本主套装"
                image-kind="artifacts"
                :disabled="running || setPickerOptions.length === 0"
                @update:model-value="domainSetId = $event"
              />
            </div>
            <div class="ui-field-group picker-field">
              <span class="ui-field-label" title="同一副本会同时掉落两套圣遗物，若队里两人分别需要这两套，将会同时受益！">同副本另一套装</span>
              <SingleSelectPicker
                :model-value="companionSetId"
                :options="setPickerOptions"
                label="选择同副本另一套装"
                allow-empty
                empty-label="不指定"
                image-kind="artifacts"
                :disabled="running || setPickerOptions.length === 0"
                @update:model-value="companionSetId = $event"
                @clear="companionSetId = ''"
              />
            </div>
            <div class="ui-field-group picker-field">
              <span class="ui-field-label" title="将刷本淘汰的五星圣遗物 3 合 1 转化为指定套装，额外加快成型">还圣奥迹目标套装</span>
              <SingleSelectPicker
                :model-value="strongboxSetId"
                :options="setPickerOptions"
                label="选择还圣奥迹目标套装"
                allow-empty
                empty-label="不开启"
                image-kind="artifacts"
                :disabled="running || setPickerOptions.length === 0"
                @update:model-value="strongboxSetId = $event"
                @clear="strongboxSetId = ''"
              />
            </div>
          </template>
          <template v-else>
            <div class="ui-field-group">
              <span class="ui-field-label" title="限制最终毕业配装需要激活的套装件数形式">目标套装</span>
              <ChoiceGroup
                joined
                small
                tone="primary"
                label="目标套装"
                :model-value="setMode"
                :options="PROJECTION_SET_MODE_OPTIONS"
                :disabled="running"
                @update:model-value="setMode = $event as ProjectionTargetSetMode"
              />
            </div>
            <div class="ui-field-group picker-field">
              <span class="ui-field-label" title="选择刷取哪个圣遗物秘境，每次消耗 20 体力并按游戏概率产出五星圣遗物">
                {{ setMode === 'set22' ? '副本主套装' : '目标副本套装' }}
              </span>
              <SingleSelectPicker
                :model-value="domainSetId"
                :options="setPickerOptions"
                label="选择目标副本套装"
                image-kind="artifacts"
                :disabled="running || setPickerOptions.length === 0"
                @update:model-value="domainSetId = $event"
              />
            </div>
            <div v-if="setMode === 'set22'" class="ui-field-group picker-field">
              <span class="ui-field-label" title="2+2 配装所需的第二套圣遗物，若与主套装同副本掉落会自动计入陪跑收益">同副本陪跑套装</span>
              <SingleSelectPicker
                :model-value="secondSetId"
                :options="setPickerOptions"
                label="选择同副本陪跑套装"
                image-kind="artifacts"
                :disabled="running || setPickerOptions.length === 0"
                @update:model-value="secondSetId = $event"
              />
            </div>
            <div class="ui-field-group picker-field">
              <span class="ui-field-label" title="将刷本淘汰的五星圣遗物 3 合 1 转化为指定套装，额外加快成型">还圣奥迹</span>
              <SingleSelectPicker
                :model-value="strongboxSetId"
                :options="setPickerOptions"
                label="选择还圣奥迹套装"
                allow-empty
                empty-label="不开启"
                image-kind="artifacts"
                :disabled="running || setPickerOptions.length === 0"
                @update:model-value="strongboxSetId = $event"
                @clear="strongboxSetId = ''"
              />
            </div>
          </template>
        </div>

        <div class="control-row">
          <div class="ui-field-group stepper-field">
            <span class="ui-field-label" title="推演结束时累计刷取秘境的总次数，每 1 次消耗 20 点体力">最大刷本次数</span>
            <NumberStepper
              :model-value="maxRuns"
              :minimum="10"
              :maximum="2000"
              :step="30"
              :disabled="running"
              label="最大刷本次数"
              @update:model-value="maxRuns = $event"
            />
          </div>
          <div class="ui-field-group stepper-field">
            <span class="ui-field-label" title="每天投入该副本的体力，用于将刷本次数换算为现实自然天数">日均体力</span>
            <NumberStepper
              :model-value="resinPerDay"
              :minimum="20"
              :maximum="720"
              :step="20"
              :disabled="running"
              label="日均体力"
              @update:model-value="resinPerDay = $event"
            />
          </div>
          <div class="ui-field-group">
            <span class="ui-field-label" title="选择采用概率快速推算还是逐次模拟真实刷本过程">推算方式</span>
            <ChoiceGroup
              joined
              small
              tone="special"
              label="推算方式"
              :model-value="solver"
              :options="PROJECTION_SOLVER_OPTIONS"
              :disabled="running"
              @update:model-value="solver = $event as FarmingSolverMode"
            />
          </div>
          <div v-if="solver === 'monte-carlo'" class="ui-field-group">
            <span class="ui-field-label" title="精细模拟时重复运行的随机刷本轨迹数量，越多曲线越平稳">模拟轮数</span>
            <ChoiceGroup
              joined
              small
              tone="info"
              label="模拟轮数"
              :model-value="trials"
              :options="PROJECTION_TRIALS_OPTIONS"
              :disabled="running"
              @update:model-value="trials = Number($event)"
            />
          </div>
        </div>

        <div v-if="!isTeamMode" class="ui-section-stack constraints-collapse">
          <div class="constraints-head" title="要求换装后的配装必须满足的最低充能或暴击率，未达标的新件不会替换">
            <DisclosureHeading
              title="面板下限"
              :expanded="constraintsExpanded"
              controls="evo-panel-constraints"
              @toggle="constraintsExpanded = !constraintsExpanded"
            />
          </div>
          <div v-show="constraintsExpanded" id="evo-panel-constraints" class="constraints-grid">
            <label class="ui-field-group" title="限定换装后角色元素充能效率必须达到的最低百分比">
              <span class="ui-field-label">最低充能%</span>
              <span class="percent-input ui-control">
                <input
                  :value="minErInput"
                  type="number"
                  min="0"
                  step="any"
                  placeholder="不限"
                  autocomplete="off"
                  :disabled="running"
                  aria-label="最低充能百分比"
                  @input="minErInput = readInputValue($event)"
                >
                <b aria-hidden="true">%</b>
              </span>
            </label>
            <label class="ui-field-group" title="限定换装后角色暴击率必须达到的最低百分比">
              <span class="ui-field-label">最低暴击%</span>
              <span class="percent-input ui-control">
                <input
                  :value="minCrInput"
                  type="number"
                  min="0"
                  step="any"
                  placeholder="不限"
                  autocomplete="off"
                  :disabled="running"
                  aria-label="最低暴击百分比"
                  @input="minCrInput = readInputValue($event)"
                >
                <b aria-hidden="true">%</b>
              </span>
            </label>
          </div>
        </div>
      </div>
    </div>

    <ProjectionProgressBanner v-if="running" :progress="progress" :phase-label="progressPhaseLabel" label="推演进度" />

    <template v-if="activeResult && lastPoint">
      <dl class="ui-kpi-grid kpi-grid">
        <div class="ui-kpi-card kpi-card" data-testid="projection-kpi-card" :title="isTeamMode ? '当前全队已装备圣遗物下的总期望伤害基准' : '当前已装备圣遗物下的基础期望伤害'">
          <dt class="ui-kpi-label">{{ isTeamMode ? '当前全队基准' : '当前基准伤害' }}</dt>
          <dd class="ui-kpi-value">{{ formatExactInteger(activeResult.baseDamage) }}</dd>
        </div>
        <div class="ui-kpi-card kpi-card is-accent" data-testid="projection-kpi-card" data-tone="anemo" :title="isTeamMode ? '刷满设定次数后，全队所有队员平均可达到的期望总伤害与相对增幅' : '刷满设定次数后，全概率平均的期望伤害与相对增幅'">
          <dt class="ui-kpi-label">{{ isTeamMode ? '期末全队期望' : '期末期望伤害' }}</dt>
          <dd class="ui-kpi-value">
            <span>{{ formatExactInteger(lastPoint.damage.mean) }}</span>
            <span class="ui-meta-pill" :data-tone="lastPoint.expectedGainRatio <= 0 ? 'neutral' : 'anemo'">{{ formatSignedGainPct(lastPoint.expectedGainRatio) }}</span>
          </dd>
        </div>
        <div class="ui-kpi-card kpi-card" data-testid="projection-kpi-card" title="一半情况下最终能达到或超过这个伤害，代表普通运气水平">
          <dt class="ui-kpi-label">中等运气</dt>
          <dd class="ui-kpi-value">{{ formatExactInteger(lastPoint.damage.p50) }}</dd>
        </div>
        <div class="ui-kpi-card kpi-card" data-testid="projection-kpi-card" title="刷完设定次数后，伤害完全没有获得正提升的概率">
          <dt class="ui-kpi-label">白刷概率</dt>
          <dd class="ui-kpi-value">{{ formatSharePct(lastPoint.zeroGainProbability) }}</dd>
        </div>
        <div class="ui-kpi-card kpi-card" data-testid="projection-kpi-card" :title="`累计产出 ${formatCompactExp(lastPoint.cumulativeFodderExpGained)}，累计消耗 ${formatCompactExp(lastPoint.cumulativeExpSpent)}；正数表示狗粮经验有盈余，负数表示需额外补充`">
          <dt class="ui-kpi-label">净狗粮经验收支</dt>
          <dd class="ui-kpi-value" :class="{ 'is-positive': lastPoint.netExpBalance >= 0, 'is-negative': lastPoint.netExpBalance < 0 }">
            {{ lastPoint.netExpBalance >= 0 ? '+' : '' }}{{ formatCompactExp(lastPoint.netExpBalance) }}
          </dd>
        </div>
        <div class="ui-kpi-card kpi-card" data-testid="projection-kpi-card" title="推演期间强化新胚子预计消耗的摩拉总量">
          <dt class="ui-kpi-label">累计摩拉消耗</dt>
          <dd class="ui-kpi-value">{{ formatCompactExp(lastPoint.cumulativeMoraSpent) }}</dd>
        </div>
      </dl>

      <div v-if="fanOption" class="result-card">
        <div class="ui-panel-head">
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
      </div>

      <div class="bottom-grid">
        <div v-if="isTeamMode && teamResult" class="subpanel">
          <h3 title="对比各队员在共同刷本期间为全队总伤害带来的期望提升与贡献比例">各队员提伤贡献</h3>
          <EChartCanvas
            v-if="teamContributionOption"
            :option="teamContributionOption"
            :height="240"
            label="各队员对全队提伤贡献占比图"
          />
          <div class="ui-data-table-wrap">
            <table class="ui-data-table">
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
                <tr v-for="item in teamResult.actorBreakdowns" :key="item.actorId">
                  <td>{{ item.actorName }}</td>
                  <td class="num">
                    <span class="val-stack">
                      <strong>{{ formatSignedDamage(item.expectedGain) }}</strong>
                      <span class="ui-meta-pill" data-tone="hydro">{{ formatSignedGainPct(item.expectedGainRatio) }}</span>
                    </span>
                  </td>
                  <td class="num">{{ formatSharePct(item.contributionShare) }}</td>
                  <td class="num">{{ formatSharePct(item.replaceProbabilityAtEnd) }}</td>
                  <td>{{ item.weakestSlot ? formatProjectionSlot(item.weakestSlot) : '—' }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        <div v-else-if="result" class="subpanel">
          <h3 title="诊断五件圣遗物分别还有多少提伤空间与被替换概率">五部位提伤诊断</h3>
          <EChartCanvas
            v-if="weaknessOption"
            :option="weaknessOption"
            :height="240"
            label="五部位提伤潜力柱状图"
          />
          <div class="ui-data-table-wrap">
            <table class="ui-data-table">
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
            </table>
          </div>
        </div>

        <div class="subpanel">
          <h3 :title="isTeamMode ? '刷满设定次数后，全队总伤害增幅落在各个区间的概率分布' : '刷满设定次数后，伤害增幅落在各个区间的概率分布'">
            {{ isTeamMode ? '期末全队提伤分布' : '期末收益分布' }}
          </h3>
          <EChartCanvas
            v-if="histogramOption"
            :option="histogramOption"
            :height="240"
            :label="isTeamMode ? '期末全队提伤分布直方图' : '期末伤害收益分布直方图'"
          />
          <div v-if="!isTeamMode" class="offpiece-block">
            <span class="ui-field-label" title="4+1 配装中，最终用作散件的通常是哪个部位">散件位置分布</span>
            <div class="offpiece-bars">
              <div v-for="entry in offPieceEntries" :key="entry.slot" class="offpiece-row">
                <span class="offpiece-slot">{{ entry.label }}</span>
                <span class="offpiece-track" aria-hidden="true"><i :style="{ width: pctWidth(entry.rate) }" /></span>
                <strong class="offpiece-val">{{ formatSharePct(entry.rate) }}</strong>
              </div>
            </div>
          </div>
        </div>
      </div>
    </template>
  </section>
</template>
