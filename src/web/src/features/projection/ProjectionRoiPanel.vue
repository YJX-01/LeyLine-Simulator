<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import {
  presetEnhanceStrategy,
  type EnhanceStrategyPreset,
  type FarmingChannelConfig,
  type FarmingRoiCompareEntry,
  type FarmingRoiCompareResult,
  type FarmingSolverMode,
  type FarmingStartMode,
  type OptimizerSetConstraint,
} from '@leyline/engine';
import { formatAnalysisProgressPhase } from '../../composables/analysis/use-analysis-worker';
import type {
  ProjectionProgressPayload,
  ProjectionTaskFor,
  TeamActorInputOption,
} from './types';
import EChartCanvas from '../../components/charts/EChartCanvas.vue';
import { formatCompactDamage, formatExactInteger, formatSharePct } from '../../components/charts/echarts-theme';
import ChoiceGroup from '../../components/ui/ChoiceGroup.vue';
import NumberStepper from '../../components/ui/NumberStepper.vue';
import SingleSelectPicker from '../../components/ui/SingleSelectPicker.vue';
import {
  buildGainHistogramOption,
  buildRoiCompareChartOption,
  buildTeamActorContributionChartOption,
  formatCompactExp,
  formatSignedDamage,
  formatSignedGainPct,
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

interface EditableChannel {
  id: string;
  label: string;
  domainSetId: string;
  companionSetId: string;
  strongboxSetId: string;
  strategyPreset: EnhanceStrategyPreset;
  elixirEnabled: boolean;
  strongboxInitialized: boolean;
}

const RESIN_PER_RUN = 20;
const DEFAULT_RESIN_PER_DAY = 180;

const props = defineProps<{
  sets: readonly SetEntry[];
  defaultSetId: string;
  baseDamage: number | null;
  running: boolean;
  progress: ProjectionProgressPayload | null;
  canRun: boolean;
  result: FarmingRoiCompareResult | null;
  isTeamMode?: boolean;
  teamActors?: readonly TeamActorOptionInput[];
  teamResult?: FarmingRoiCompareResult | null;
}>();

const emit = defineEmits<{
  run: [options: Omit<ProjectionTaskFor<'roi'>, 'subkind' | 'document' | 'target' | 'actorId' | 'candidateSets' | 'inventory'>];
  'run-team': [options: Omit<ProjectionTaskFor<'team-roi'>, 'subkind' | 'document' | 'target' | 'actorId' | 'candidateSets' | 'inventory'>];
  cancel: [];
  clear: [];
}>();

let nextChannelSeq = 3;

const startMode = ref<FarmingStartMode>('current-build');
const solver = ref<FarmingSolverMode>('analytic');
const runs = ref(90);
const setMode = ref<ProjectionTargetSetMode>('set4');
const targetSet4Id = ref('');
const set22FirstId = ref('');
const set22SecondId = ref('');
const trials = ref(600);
const teamActorStates = ref<Record<string, TeamActorLocalState>>({});
const channels = ref<EditableChannel[]>([
  {
    id: 'ch-1',
    label: '纯刷目标副本',
    domainSetId: '',
    companionSetId: '',
    strongboxSetId: '',
    strategyPreset: 'standard',
    elixirEnabled: false,
    strongboxInitialized: true,
  },
  {
    id: 'ch-2',
    label: '目标副本+还圣奥迹',
    domainSetId: '',
    companionSetId: '',
    strongboxSetId: '',
    strategyPreset: 'standard',
    elixirEnabled: false,
    strongboxInitialized: false,
  },
]);
const selectedChannelId = ref('');

const setPickerOptions = computed(() => props.sets.map(item => ({ id: item.id, name: item.name })));

watch(
  () => [props.defaultSetId, props.sets] as const,
  ([nextDefault, list]) => {
    const validIds = new Set(list.map(item => item.id));
    const fallbackPrimary = (nextDefault && validIds.has(nextDefault)) ? nextDefault : (list[0]?.id ?? '');
    const fallbackSecond = list.find(item => item.id !== fallbackPrimary)?.id ?? fallbackPrimary;
    if (!targetSet4Id.value || (validIds.size > 0 && !validIds.has(targetSet4Id.value))) targetSet4Id.value = fallbackPrimary;
    if (!set22FirstId.value || (validIds.size > 0 && !validIds.has(set22FirstId.value))) set22FirstId.value = fallbackPrimary;
    if (!set22SecondId.value || (validIds.size > 0 && !validIds.has(set22SecondId.value))) set22SecondId.value = fallbackSecond;
    for (const ch of channels.value) {
      if (!ch.domainSetId || (validIds.size > 0 && !validIds.has(ch.domainSetId))) ch.domainSetId = fallbackPrimary;
      if (ch.companionSetId && validIds.size > 0 && !validIds.has(ch.companionSetId)) ch.companionSetId = '';
      if (!ch.strongboxInitialized && fallbackPrimary) {
        ch.strongboxSetId = fallbackPrimary;
        ch.strongboxInitialized = true;
      } else if (ch.strongboxSetId && validIds.size > 0 && !validIds.has(ch.strongboxSetId)) {
        ch.strongboxSetId = '';
      }
    }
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

const activeResult = computed(() => (props.isTeamMode ? props.teamResult : props.result) ?? null);
const activeRankedEntries = computed<FarmingRoiCompareEntry[]>(() =>
  [...(activeResult.value?.entries ?? [])].sort((a, b) => b.gainRatioPer1000Resin - a.gainRatioPer1000Resin),
);
const hasActiveResult = computed(() => Boolean(activeResult.value && activeRankedEntries.value.length > 0));

watch(
  activeRankedEntries,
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

const equivalentResin = computed(() => runs.value * RESIN_PER_RUN);
const equivalentDays = computed(() => (equivalentResin.value / DEFAULT_RESIN_PER_DAY).toFixed(1));

const canStart = computed(() => {
  if (!props.canRun || props.running || channels.value.length === 0) return false;
  if (props.isTeamMode) {
    if (selectedTeamActors.value.length === 0) return false;
  } else {
    if (setMode.value === 'set4' && !targetSet4Id.value) return false;
    if (setMode.value === 'set22' && (!set22FirstId.value || !set22SecondId.value)) return false;
  }
  return channels.value.every(ch => Boolean(ch.domainSetId));
});

const progressPhaseLabel = computed(() => {
  const phase = props.progress?.phase ?? '';
  const channelLabel = phase.startsWith('comparing:')
    ? (channels.value.find(item => item.id === phase.slice('comparing:'.length))?.label || '对比方案')
    : undefined;
  return formatAnalysisProgressPhase(phase, { channelLabel, fallback: '准备中' });
});

function setActorIncluded(actorId: string, included: boolean) {
  const current = teamActorStates.value[actorId] ?? { included: true, targetSetId: '' };
  teamActorStates.value[actorId] = { ...current, included };
}

function setActorTargetSet(actorId: string, targetSetId: string) {
  const current = teamActorStates.value[actorId] ?? { included: true, targetSetId: '' };
  teamActorStates.value[actorId] = { ...current, targetSetId };
}

function addChannel() {
  if (channels.value.length >= 3 || props.running) return;
  const fallbackSetId = targetSet4Id.value || props.defaultSetId || props.sets[0]?.id || '';
  channels.value.push({
    id: `ch-${nextChannelSeq++}`,
    label: '目标副本+祝圣之霜',
    domainSetId: fallbackSetId,
    companionSetId: '',
    strongboxSetId: fallbackSetId,
    strategyPreset: 'standard',
    elixirEnabled: true,
    strongboxInitialized: true,
  });
}

function removeChannel(index: number) {
  if (channels.value.length > 1 && !props.running) channels.value.splice(index, 1);
}

function buildSetConstraint(): OptimizerSetConstraint {
  if (setMode.value === 'set4') return { mode: 'set4', setId: targetSet4Id.value || props.defaultSetId };
  if (setMode.value === 'set22') {
    const first = set22FirstId.value || props.defaultSetId;
    return { mode: 'set22', pairs: [[first, set22SecondId.value || first]] };
  }
  return { mode: 'any' };
}

function handleRun() {
  if (!canStart.value) return;
  const isDistinctSet22 = !props.isTeamMode
    && setMode.value === 'set22'
    && Boolean(set22FirstId.value)
    && Boolean(set22SecondId.value)
    && set22FirstId.value !== set22SecondId.value;
  const builtChannels: FarmingChannelConfig[] = channels.value.map((ch, idx) => {
    const companionSetId = props.isTeamMode
      ? (ch.companionSetId && ch.companionSetId !== ch.domainSetId ? ch.companionSetId : undefined)
      : isDistinctSet22
        ? (ch.domainSetId === set22FirstId.value
          ? set22SecondId.value
          : ch.domainSetId === set22SecondId.value
            ? set22FirstId.value
            : undefined)
        : undefined;
    return {
      id: ch.id,
      label: ch.label.trim() || `方案 ${idx + 1}`,
      domainSetId: ch.domainSetId,
      companionSetId,
      strongboxSetId: ch.strongboxSetId || undefined,
      elixirSchedule: ch.elixirEnabled ? { everyRuns: 90, slot: 'auto-weakest' } : undefined,
      strategy: presetEnhanceStrategy(ch.strategyPreset),
    };
  });
  const shared = {
    startMode: startMode.value,
    solver: solver.value,
    runs: runs.value,
    resinPerDay: DEFAULT_RESIN_PER_DAY,
    channels: builtChannels,
    trials: trials.value,
  };
  if (props.isTeamMode) emit('run-team', { actors: selectedTeamActors.value, ...shared });
  else emit('run', { setConstraint: buildSetConstraint(), ...shared });
}

const compareOption = computed(() =>
  activeRankedEntries.value.length >= 2 ? buildRoiCompareChartOption(activeRankedEntries.value) : null,
);
const activeSelectedEntry = computed<FarmingRoiCompareEntry | null>(() => {
  const list = activeRankedEntries.value;
  return list.length ? (list.find(entry => entry.channelId === selectedChannelId.value) ?? list[0]) : null;
});
const selectedHistogramOption = computed(() => {
  const entry = activeSelectedEntry.value;
  const base = activeResult.value?.baseDamage ?? props.baseDamage ?? 0;
  return entry ? buildGainHistogramOption(entry.gainHistogram, base, 'anemo') : null;
});
const selectedTeamContributionOption = computed(() =>
  props.isTeamMode && activeSelectedEntry.value
    ? buildTeamActorContributionChartOption(activeSelectedEntry.value.actorContributions)
    : null,
);
const selectedSlotMetrics = computed(() => {
  const entry = !props.isTeamMode ? activeSelectedEntry.value : null;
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
  <section class="ui-panel-section projection-panel" aria-label="刷本收益">
    <header class="ui-panel-head">
      <div class="ui-panel-title-group">
        <h2>{{ isTeamMode ? '全队刷本收益' : '刷本收益' }}</h2>
        <span v-if="baseDamage !== null" class="ui-meta-pill" :title="`当前精确基准值：${formatExactInteger(baseDamage)}`">
          {{ isTeamMode ? '全队基准' : '当前基准' }} {{ formatCompactDamage(baseDamage) }}
        </span>
      </div>
      <div class="ui-panel-controls">
        <button
          v-if="hasActiveResult && !running"
          type="button"
          class="ui-action soft"
          data-accent="hydro"
          data-size="md"
          title="清除当前展示的评估结果"
          @click="emit('clear')"
        >清空结果</button>
        <button
          v-if="running"
          type="button"
          class="ui-action"
          data-accent="pyro"
          title="中止正在进行的收益评估"
          @click="emit('cancel')"
        >停止计算</button>
        <button
          v-else
          type="button"
          class="ui-action"
          data-accent="anemo"
          :disabled="!canStart"
          :title="isTeamMode ? '横向对比各方案对全队总伤害的刷本回报率' : '横向对比各刷本方案的体力回报率'"
          @click="handleRun"
        >开始评估</button>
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
              tone="anemo"
              label="推演起点"
              :model-value="startMode"
              :options="PROJECTION_START_MODE_OPTIONS"
              :disabled="running"
              @update:model-value="startMode = $event as FarmingStartMode"
            />
          </div>
          <div class="ui-field-group">
            <span class="ui-field-label" title="本次对比各方案时统一投入的副本刷取次数，右侧同步换算所需体力与天数">刷本次数</span>
            <div class="ui-control-row">
              <div class="stepper-box">
                <NumberStepper
                  :model-value="runs"
                  :minimum="10"
                  :maximum="2000"
                  :step="30"
                  :disabled="running"
                  label="刷本次数"
                  @update:model-value="runs = $event"
                />
              </div>
              <span class="ui-meta-pill" title="按每次刷本消耗 20 点原粹树脂计算">{{ equivalentResin }} 体力</span>
              <span class="ui-meta-pill" title="按每天自然恢复 180 点体力折算的现实天数">约 {{ equivalentDays }} 天</span>
            </div>
          </div>
          <div class="ui-field-group">
            <span class="ui-field-label" title="选择采用概率快速推算还是逐次模拟真实刷本过程">推算方式</span>
            <ChoiceGroup
              joined
              small
              tone="electro"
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
              tone="hydro"
              label="模拟轮数"
              :model-value="trials"
              :options="PROJECTION_TRIALS_OPTIONS"
              :disabled="running"
              @update:model-value="trials = Number($event)"
            />
          </div>
        </div>

        <ProjectionTeamActorsPicker
          v-if="isTeamMode"
          :actors="teamActorList"
          :set-options="setPickerOptions"
          :disabled="running"
          label="参与全队评估的队员"
          label-title="勾选参与本次全队评估的队员，并为其指定希望凑齐的目标圣遗物套装"
          @toggle-included="setActorIncluded"
          @update-set="setActorTargetSet"
        />

        <div v-else class="control-row">
          <div class="ui-field-group">
            <span class="ui-field-label" title="限制最终毕业配装需要激活的套装件数形式">目标套装</span>
            <ChoiceGroup
              joined
              small
              tone="anemo"
              label="目标套装"
              :model-value="setMode"
              :options="PROJECTION_SET_MODE_OPTIONS"
              :disabled="running"
              @update:model-value="setMode = $event as ProjectionTargetSetMode"
            />
          </div>
          <div v-if="setMode === 'set4'" class="ui-field-group picker-field">
            <span class="ui-field-label" title="选择希望凑齐 4 件套效果的目标圣遗物套装">目标 4 件套</span>
            <SingleSelectPicker
              :model-value="targetSet4Id"
              :options="setPickerOptions"
              label="选择目标 4 件套"
              image-kind="artifacts"
              :disabled="running || setPickerOptions.length === 0"
              @update:model-value="targetSet4Id = $event"
            />
          </div>
          <template v-else-if="setMode === 'set22'">
            <div class="ui-field-group picker-field">
              <span class="ui-field-label" title="2+2 配装所需的第一套圣遗物">套装 A（2 件）</span>
              <SingleSelectPicker
                :model-value="set22FirstId"
                :options="setPickerOptions"
                label="选择 2+2 套装 A"
                image-kind="artifacts"
                :disabled="running || setPickerOptions.length === 0"
                @update:model-value="set22FirstId = $event"
              />
            </div>
            <div class="ui-field-group picker-field">
              <span class="ui-field-label" title="2+2 配装所需的第二套圣遗物">套装 B（2 件）</span>
              <SingleSelectPicker
                :model-value="set22SecondId"
                :options="setPickerOptions"
                label="选择 2+2 套装 B"
                image-kind="artifacts"
                :disabled="running || setPickerOptions.length === 0"
                @update:model-value="set22SecondId = $event"
              />
            </div>
          </template>
        </div>
      </div>

      <div class="config-card">
        <div class="ui-panel-head">
          <h3 title="最多同时配置 3 套刷本与合成策略进行横向回报率对比">对比方案（{{ channels.length }}/3）</h3>
          <button
            type="button"
            class="ui-action soft"
            data-accent="anemo"
            data-size="md"
            :disabled="running || channels.length >= 3"
            title="新增一套对比方案（最多支持 3 套）"
            @click="addChannel"
          >添加对比方案</button>
        </div>

        <div class="channels-list">
          <article v-for="(ch, index) in channels" :key="ch.id" class="channel-row">
            <div class="channel-top">
              <span class="ui-meta-pill channel-index" data-tone="hydro">方案 {{ index + 1 }}</span>
              <input
                :value="ch.label"
                type="text"
                maxlength="24"
                placeholder="输入方案名称"
                :disabled="running"
                :aria-label="`方案 ${index + 1} 名称`"
                title="自定义该方案在排行榜和图表中的显示名称"
                @input="ch.label = readInputValue($event)"
              >
              <button
                type="button"
                class="ui-action soft"
                data-accent="pyro"
                data-size="md"
                :disabled="running || channels.length <= 1"
                :aria-label="`移除方案 ${index + 1}`"
                title="删除该对比方案"
                @click="removeChannel(index)"
              >移除</button>
            </div>
            <div class="control-row">
              <div class="ui-field-group picker-field">
                <span class="ui-field-label" :title="isTeamMode ? '该方案主要刷取的圣遗物副本套装' : '选择该方案刷取的圣遗物副本套装'">
                  {{ isTeamMode ? '副本主套装' : '目标副本套装' }}
                </span>
                <SingleSelectPicker
                  :model-value="ch.domainSetId"
                  :options="setPickerOptions"
                  :label="`方案 ${index + 1} 副本套装`"
                  image-kind="artifacts"
                  :disabled="running || setPickerOptions.length === 0"
                  @update:model-value="ch.domainSetId = $event"
                />
              </div>
              <div v-if="isTeamMode" class="ui-field-group picker-field">
                <span class="ui-field-label" title="同一副本会同时掉落两套圣遗物，若队里两人分别需要这两套，将会同时受益！">同副本另一套装</span>
                <SingleSelectPicker
                  :model-value="ch.companionSetId"
                  :options="setPickerOptions"
                  :label="`方案 ${index + 1} 同副本另一套装`"
                  allow-empty
                  empty-label="不指定"
                  image-kind="artifacts"
                  :disabled="running || setPickerOptions.length === 0"
                  @update:model-value="ch.companionSetId = $event"
                  @clear="ch.companionSetId = ''"
                />
              </div>
              <div class="ui-field-group picker-field">
                <span class="ui-field-label" title="将刷本淘汰的五星圣遗物 3 合 1 转化为指定套装，额外加快成型">还圣奥迹</span>
                <SingleSelectPicker
                  :model-value="ch.strongboxSetId"
                  :options="setPickerOptions"
                  :label="`方案 ${index + 1} 还圣奥迹`"
                  allow-empty
                  empty-label="不开启"
                  image-kind="artifacts"
                  :disabled="running || setPickerOptions.length === 0"
                  @update:model-value="ch.strongboxSetId = $event; ch.strongboxInitialized = true"
                  @clear="ch.strongboxSetId = ''; ch.strongboxInitialized = true"
                />
              </div>
              <div class="ui-field-group">
                <span class="ui-field-label" title="决定什么胚子值得强化以及强化中途的止损标准">强化策略</span>
                <ChoiceGroup
                  joined
                  small
                  tone="hydro"
                  :label="`方案 ${index + 1} 强化策略`"
                  :model-value="ch.strategyPreset"
                  :options="PROJECTION_STRATEGY_OPTIONS"
                  :disabled="running"
                  @update:model-value="ch.strategyPreset = $event as EnhanceStrategyPreset"
                />
              </div>
              <div class="ui-field-group">
                <span class="ui-field-label" title="是否在刷本过程中定期消耗祝圣之霜定向制造短板部位">叠加祝圣之霜</span>
                <ChoiceGroup
                  joined
                  small
                  tone="electro"
                  :label="`方案 ${index + 1} 叠加祝圣之霜`"
                  :model-value="ch.elixirEnabled ? 'every90' : 'off'"
                  :options="PROJECTION_ELIXIR_OPTIONS"
                  :disabled="running"
                  @update:model-value="ch.elixirEnabled = $event === 'every90'"
                />
              </div>
            </div>
          </article>
        </div>
      </div>
    </div>

    <ProjectionProgressBanner v-if="running" :progress="progress" :phase-label="progressPhaseLabel" label="收益评估进度" />

    <template v-if="hasActiveResult">
      <div v-if="compareOption" class="result-card">
        <h3 title="对比各方案在每投入 1000 体力下的期望提伤效率与累计总提伤">方案收益对比</h3>
        <EChartCanvas :option="compareOption" :height="280" label="刷本方案每1000体力期望提伤对比图" />
      </div>

      <div class="result-card">
        <h3 title="按每 1000 体力期望提伤从高到低排序，点击任意方案可查看详情">每1000体力收益排行</h3>
        <div class="ui-data-table-wrap">
          <table class="ui-data-table">
            <thead>
              <tr>
                <th title="对比方案名称，点击任意一行可查看该方案的详细分布">方案</th>
                <th class="num" :title="isTeamMode ? '刷完设定次数后，全队平均期望增加的伤害量与相对增幅' : '刷完设定次数后，平均期望增加的伤害量与相对增幅'">{{ isTeamMode ? '全队期望提伤' : '期望提伤' }}</th>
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
                v-for="(entry, rankIdx) in activeRankedEntries"
                :key="entry.channelId"
                class="is-clickable"
                :class="{ 'is-selected': entry.channelId === activeSelectedEntry?.channelId }"
                @click="selectedChannelId = entry.channelId"
              >
                <td>
                  <button
                    type="button"
                    class="row-select-btn"
                    :aria-pressed="entry.channelId === activeSelectedEntry?.channelId"
                    @click.stop="selectedChannelId = entry.channelId"
                  >
                    <span v-if="rankIdx === 0" class="ui-tone-chip" data-tone="anemo">最优</span>
                    <span>{{ entry.label }}</span>
                  </button>
                </td>
                <td class="num">
                  <span class="val-stack">
                    <strong>{{ formatSignedDamage(entry.expectedGain) }}</strong>
                    <span class="ui-meta-pill" data-tone="hydro">{{ formatSignedGainPct(entry.expectedGainRatio) }}</span>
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
          </table>
        </div>
      </div>

      <div v-if="activeSelectedEntry" class="result-card">
        <div class="ui-panel-head">
          <h3>方案详情：{{ activeSelectedEntry.label }}</h3>
          <div class="ui-control-row">
            <span class="ui-meta-pill" title="该方案刷满设定次数后的期望总伤害">期望伤害 {{ formatExactInteger(activeSelectedEntry.damage.mean) }}</span>
            <span class="ui-meta-pill" data-tone="anemo" title="每投入 1000 点树脂（约 5.5 天自然体力），期望带来的伤害增幅">每1000体力 {{ formatSignedGainPct(activeSelectedEntry.gainRatioPer1000Resin) }}</span>
          </div>
        </div>
        <div class="detail-grid">
          <div v-if="isTeamMode" class="detail-col">
            <span class="ui-field-label" title="该方案下每位队员为全队总伤害带来的期望提伤贡献占比">该方案各队员提伤贡献</span>
            <EChartCanvas
              v-if="selectedTeamContributionOption"
              :option="selectedTeamContributionOption"
              :height="240"
              label="该方案各队员提伤贡献占比图"
            />
          </div>
          <div class="detail-col">
            <span v-if="isTeamMode" class="ui-field-label" title="刷满设定次数后，全队总伤害增幅落在各个区间的概率分布">提伤分布直方图</span>
            <EChartCanvas
              v-if="selectedHistogramOption"
              :option="selectedHistogramOption"
              :height="240"
              label="所选方案提伤分布直方图"
            />
          </div>
          <div v-if="!isTeamMode" class="detail-col">
            <span class="ui-field-label" title="展示各部位在期末成功换新件的概率，以及 4+1 配装中最终用作散件的通常是哪个部位">五部位换新概率与散件位置分布</span>
            <div class="slot-pill-list">
              <div v-for="item in selectedSlotMetrics" :key="item.slot" class="slot-metric-row">
                <span class="slot-name">{{ item.label }}</span>
                <span class="ui-meta-pill slot-pill" data-tone="hydro" title="刷满设定次数后，该部位成功换上更强圣遗物的概率">换新 {{ formatSharePct(item.replaceRate) }}</span>
                <span class="ui-meta-pill slot-pill" data-tone="geo" title="4+1 配装中，最终用作散件的通常是哪个部位">散件 {{ formatSharePct(item.offPieceRate) }}</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </template>
  </section>
</template>
