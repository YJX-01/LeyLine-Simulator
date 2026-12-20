<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import {
  presetEnhanceStrategy,
  type ArtifactSlot,
  type EnhanceStrategyPreset,
  type FarmingChannelConfig,
  type FarmingRoiCompareEntry,
  type FarmingRoiCompareResult,
  type FarmingSolverMode,
  type FarmingStartMode,
  type OptimizerSetConstraint,
  type TeamFarmingRoiCompareEntry,
  type TeamFarmingRoiCompareResult,
} from '@leyline/engine';
import type {
  ProjectionProgressPayload,
  RoiCompareTaskPayload,
  TeamActorInputOption,
  TeamRoiCompareTaskPayload,
} from '../../domain/projection/types';
import EChartCanvas from '../charts/EChartCanvas.vue';
import { formatCompactDamage, formatExactInteger, formatSharePct } from '../charts/echarts-theme';
import ChoiceGroup from '../ui/ChoiceGroup.vue';
import NumberStepper from '../ui/NumberStepper.vue';
import SingleSelectPicker from '../ui/SingleSelectPicker.vue';
import {
  buildGainHistogramOption,
  buildRoiCompareChartOption,
  buildTeamActorContributionChartOption,
  formatCompactExp,
  formatProjectionSlot,
  formatSignedDamage,
  formatSignedGainPct,
  PROJECTION_SLOT_ORDER,
} from './projection-charts';

type TargetSetMode = 'set4' | 'set22' | 'any';

interface TeamActorOptionInput {
  actorId: string;
  actorName: string;
  defaultSetConstraint: OptimizerSetConstraint;
}

interface TeamActorLocalState {
  included: boolean;
  targetSetId: string;
}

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

const EMPTY_SLOT_RATES: Readonly<Record<ArtifactSlot, number>> = {
  flower: 0,
  plume: 0,
  sands: 0,
  goblet: 0,
  circlet: 0,
};

const props = defineProps<{
  sets: readonly { id: string; name: string; rarities: number[] }[];
  defaultSetId: string;
  baseDamage: number | null;
  running: boolean;
  progress: ProjectionProgressPayload | null;
  canRun: boolean;
  result: FarmingRoiCompareResult | null;
  isTeamMode?: boolean;
  teamActors?: readonly TeamActorOptionInput[];
  teamResult?: TeamFarmingRoiCompareResult | null;
}>();

const emit = defineEmits<{
  run: [options: Omit<RoiCompareTaskPayload, 'subkind' | 'document' | 'target' | 'actorId' | 'candidateSets' | 'inventory'>];
  'run-team': [options: Omit<TeamRoiCompareTaskPayload, 'subkind' | 'document' | 'target' | 'actorId' | 'candidateSets' | 'inventory'>];
  cancel: [];
  clear: [];
}>();

const startModeOptions = [
  { value: 'current-build', label: '当前配装', title: '从角色当前已穿戴的圣遗物出发，新刷出的圣遗物只有超过当前穿戴件才会替换' },
  { value: 'current-inventory', label: '当前库存', title: '先从当前账号圣遗物库里挑出最优组合作为起点，再继续评估各方案收益' },
  { value: 'scratch', label: '零起步', title: '从零件圣遗物开始模拟全新刷本，适合评估新角色或新套装的投入回报' },
];

const setModeOptions = [
  { value: 'set4', label: '4件套', title: '要求最终配装激活所选套装的 4 件套效果，第 5 件可自由搭配散件' },
  { value: 'set22', label: '2+2', title: '要求最终配装激活两套不同的 2 件套效果，适合双 2+2 散搭角色' },
  { value: 'any', label: '不限', title: '不强制套装效果，纯按 5 个部位的词条与主属性伤害收益选优' },
];

const strategyOptions = [
  { value: 'strict', label: '严格', title: '仅强化初始高有效词条胚子并在强化中途严格止损，省狗粮经验但可能放走潜力件' },
  { value: 'standard', label: '标准', title: '平衡狗粮消耗与成品产出，推荐绝大多数刷本场景使用' },
  { value: 'relaxed', label: '宽松', title: '放宽胚子留存与强化门槛，尽量不错过任何潜在提升，狗粮经验消耗较高' },
];

const elixirOptions = [
  { value: 'off', label: '不叠加', title: '仅计算常规刷本与还圣奥迹掉落，不使用祝圣之霜定向合成' },
  { value: 'every90', label: '每 90 次定向 1 件', title: '每刷满 90 次副本额外使用祝圣之霜为当前最缺部位定向合成 1 件圣遗物' },
];

const trialsOptions = [
  { value: 300, label: '300', title: '模拟 300 条完整刷本路径，计算速度较快' },
  { value: 600, label: '600', title: '模拟 600 条完整刷本路径，速度与精度均衡' },
  { value: 1200, label: '1200', title: '模拟 1200 条完整刷本路径，结果最稳定但耗时略长' },
];

const solverOptions = [
  { value: 'analytic', label: '快速推算', title: '按游戏掉落与强化概率直接推算，速度快且曲线平滑无波动，适合绝大多数场景' },
  { value: 'monte-carlo', label: '精细模拟', title: '逐次模拟真实刷本与换装过程，可更准确反映暴击率满100%溢出、充能下限与散件自动换位，耗时稍长' },
];

let nextChannelSeq = 3;

const startMode = ref<FarmingStartMode>('current-build');
const solver = ref<FarmingSolverMode>('analytic');
const runs = ref(90);
const setMode = ref<TargetSetMode>('set4');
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

const setPickerOptions = computed(() =>
  props.sets.map(item => ({
    id: item.id,
    name: item.name,
  })),
);

function resolveDefaultTargetSetId(constraint: OptimizerSetConstraint, validIds: Set<string>): string {
  if (constraint.mode === 'set4' || constraint.mode === 'set2') {
    return validIds.has(constraint.setId) ? constraint.setId : '';
  }
  if (constraint.mode === 'set22') {
    const first = constraint.pairs[0]?.[0] ?? '';
    return validIds.has(first) ? first : '';
  }
  return '';
}

watch(
  () => [props.defaultSetId, props.sets] as const,
  ([nextDefault, list]) => {
    const validIds = new Set(list.map(item => item.id));
    const fallbackPrimary = (nextDefault && validIds.has(nextDefault)) ? nextDefault : (list[0]?.id ?? '');
    const fallbackSecond = list.find(item => item.id !== fallbackPrimary)?.id ?? fallbackPrimary;

    if (!targetSet4Id.value || (validIds.size > 0 && !validIds.has(targetSet4Id.value))) {
      targetSet4Id.value = fallbackPrimary;
    }
    if (!set22FirstId.value || (validIds.size > 0 && !validIds.has(set22FirstId.value))) {
      set22FirstId.value = fallbackPrimary;
    }
    if (!set22SecondId.value || (validIds.size > 0 && !validIds.has(set22SecondId.value))) {
      set22SecondId.value = fallbackSecond;
    }

    for (const ch of channels.value) {
      if (!ch.domainSetId || (validIds.size > 0 && !validIds.has(ch.domainSetId))) {
        ch.domainSetId = fallbackPrimary;
      }
      if (ch.companionSetId && validIds.size > 0 && !validIds.has(ch.companionSetId)) {
        ch.companionSetId = '';
      }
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
    if (!actors?.length) return;
    const validIds = new Set(list.map(item => item.id));
    const next: Record<string, TeamActorLocalState> = {};
    for (const actor of actors) {
      const prev = teamActorStates.value[actor.actorId];
      const targetSetId = prev
        ? (prev.targetSetId && (validIds.size === 0 || validIds.has(prev.targetSetId)) ? prev.targetSetId : '')
        : resolveDefaultTargetSetId(actor.defaultSetConstraint, validIds);
      next[actor.actorId] = {
        included: prev ? prev.included : true,
        targetSetId,
      };
    }
    teamActorStates.value = next;
  },
  { immediate: true, deep: true },
);

const teamActorList = computed(() =>
  (props.teamActors ?? []).map(actor => ({
    ...actor,
    state: teamActorStates.value[actor.actorId] ?? {
      included: true,
      targetSetId: '',
    },
  })),
);

const selectedTeamActors = computed<TeamActorInputOption[]>(() =>
  teamActorList.value
    .filter(item => item.state.included)
    .map(item => ({
      actorId: item.actorId,
      actorName: item.actorName,
      setConstraint: item.state.targetSetId
        ? { mode: 'set4', setId: item.state.targetSetId }
        : { mode: 'any' },
    })),
);

const singleRankedEntries = computed<FarmingRoiCompareEntry[]>(() => {
  if (props.isTeamMode) return [];
  const entries = props.result?.entries ?? [];
  return [...entries].sort((a, b) => b.gainRatioPer1000Resin - a.gainRatioPer1000Resin);
});

const teamRankedEntries = computed<TeamFarmingRoiCompareEntry[]>(() => {
  if (!props.isTeamMode) return [];
  const entries = props.teamResult?.entries ?? [];
  return [...entries].sort((a, b) => b.gainRatioPer1000Resin - a.gainRatioPer1000Resin);
});

const activeRankedEntries = computed<(FarmingRoiCompareEntry | TeamFarmingRoiCompareEntry)[]>(() =>
  props.isTeamMode ? teamRankedEntries.value : singleRankedEntries.value,
);

const hasActiveResult = computed(() =>
  Boolean(props.isTeamMode ? props.teamResult : props.result) && activeRankedEntries.value.length > 0,
);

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

const progressPercent = computed(() => {
  const ratio = props.progress?.ratio ?? 0;
  if (!Number.isFinite(ratio)) return 0;
  return Math.max(0, Math.min(100, Math.round(ratio * 100)));
});

const progressPhaseLabel = computed(() => {
  const phase = props.progress?.phase ?? '';
  if (phase.startsWith('comparing:')) {
    const channelId = phase.slice('comparing:'.length);
    const match = channels.value.find(item => item.id === channelId);
    return match ? `正在评估：${match.label || '对比方案'}` : '正在评估对比方案';
  }
  return '准备中';
});

function setActorIncluded(actorId: string, event: Event) {
  const checked = (event.target as HTMLInputElement).checked;
  const current = teamActorStates.value[actorId] ?? { included: true, targetSetId: '' };
  teamActorStates.value[actorId] = { ...current, included: checked };
}

function setActorTargetSet(actorId: string, setId: string) {
  const current = teamActorStates.value[actorId] ?? { included: true, targetSetId: '' };
  teamActorStates.value[actorId] = { ...current, targetSetId: setId };
}

function addChannel() {
  if (channels.value.length >= 3 || props.running) return;
  const fallbackSetId = targetSet4Id.value || props.defaultSetId || props.sets[0]?.id || '';
  const seq = nextChannelSeq++;
  channels.value.push({
    id: `ch-${seq}`,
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
  if (channels.value.length <= 1 || props.running) return;
  channels.value.splice(index, 1);
}

function buildSetConstraint(): OptimizerSetConstraint {
  if (setMode.value === 'set4') {
    return { mode: 'set4', setId: targetSet4Id.value || props.defaultSetId };
  }
  if (setMode.value === 'set22') {
    const first = set22FirstId.value || props.defaultSetId;
    const second = set22SecondId.value || first;
    return { mode: 'set22', pairs: [[first, second]] };
  }
  return { mode: 'any' };
}

function handleRun() {
  if (!canStart.value) return;

  if (props.isTeamMode) {
    const builtTeamChannels: FarmingChannelConfig[] = channels.value.map((ch, idx) => ({
      id: ch.id,
      label: ch.label.trim() || `方案 ${idx + 1}`,
      domainSetId: ch.domainSetId,
      companionSetId: ch.companionSetId && ch.companionSetId !== ch.domainSetId ? ch.companionSetId : undefined,
      strongboxSetId: ch.strongboxSetId || undefined,
      elixirSchedule: ch.elixirEnabled
        ? { everyRuns: 90, slot: 'auto-weakest' }
        : undefined,
      strategy: presetEnhanceStrategy(ch.strategyPreset),
    }));

    emit('run-team', {
      actors: selectedTeamActors.value,
      startMode: startMode.value,
      solver: solver.value,
      runs: runs.value,
      resinPerDay: DEFAULT_RESIN_PER_DAY,
      channels: builtTeamChannels,
      trials: trials.value,
    });
    return;
  }

  const isDistinctSet22 = setMode.value === 'set22'
    && Boolean(set22FirstId.value)
    && Boolean(set22SecondId.value)
    && set22FirstId.value !== set22SecondId.value;

  const builtChannels: FarmingChannelConfig[] = channels.value.map((ch, idx) => {
    const companionSetId = isDistinctSet22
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
      elixirSchedule: ch.elixirEnabled
        ? { everyRuns: 90, slot: 'auto-weakest' }
        : undefined,
      strategy: presetEnhanceStrategy(ch.strategyPreset),
    };
  });

  emit('run', {
    startMode: startMode.value,
    solver: solver.value,
    setConstraint: buildSetConstraint(),
    runs: runs.value,
    resinPerDay: DEFAULT_RESIN_PER_DAY,
    channels: builtChannels,
    trials: trials.value,
  });
}

const compareOption = computed(() => {
  if (activeRankedEntries.value.length < 2) return null;
  const chartEntries: FarmingRoiCompareEntry[] = props.isTeamMode
    ? teamRankedEntries.value.map(entry => ({
        ...entry,
        slotReplaceRate: EMPTY_SLOT_RATES,
        offPieceSlotRate: EMPTY_SLOT_RATES,
      }))
    : singleRankedEntries.value;
  return buildRoiCompareChartOption(chartEntries);
});

const selectedSingleEntry = computed<FarmingRoiCompareEntry | null>(() => {
  const list = singleRankedEntries.value;
  if (!list.length) return null;
  return list.find(entry => entry.channelId === selectedChannelId.value) ?? list[0];
});

const selectedTeamEntry = computed<TeamFarmingRoiCompareEntry | null>(() => {
  const list = teamRankedEntries.value;
  if (!list.length) return null;
  return list.find(entry => entry.channelId === selectedChannelId.value) ?? list[0];
});

const activeSelectedEntry = computed(() =>
  props.isTeamMode ? selectedTeamEntry.value : selectedSingleEntry.value,
);

const selectedHistogramOption = computed(() => {
  const entry = activeSelectedEntry.value;
  if (!entry) return null;
  return buildGainHistogramOption(entry.gainHistogram, entry.baseDamage, 'anemo');
});

const selectedTeamContributionOption = computed(() => {
  const entry = selectedTeamEntry.value;
  if (!props.isTeamMode || !entry) return null;
  return buildTeamActorContributionChartOption(entry.actorContributions);
});

const selectedSlotMetrics = computed(() => {
  const entry = selectedSingleEntry.value;
  if (!entry) return [];
  return PROJECTION_SLOT_ORDER.map(slot => ({
    slot,
    label: formatProjectionSlot(slot),
    replaceRate: entry.slotReplaceRate[slot] ?? 0,
    offPieceRate: entry.offPieceSlotRate[slot] ?? 0,
  }));
});

function readInputValue(event: Event): string {
  return (event.target as HTMLInputElement).value;
}
</script>

<template>
  <section class="library-section projection-panel" aria-label="刷本收益">
    <header class="panel-head">
      <div class="panel-title-group">
        <h2>{{ isTeamMode ? '全队刷本收益' : '刷本收益' }}</h2>
        <span
          v-if="baseDamage !== null"
          class="baseline-badge"
          :title="`当前精确基准值：${formatExactInteger(baseDamage)}`"
        >{{ isTeamMode ? '全队基准' : '当前基准' }} {{ formatCompactDamage(baseDamage) }}</span>
      </div>
      <div class="head-actions">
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

    <div class="config-stack">
      <div class="config-card">
        <div class="control-row">
          <div class="field-group">
            <span class="field-label" title="决定推演开始时已穿戴和备选的圣遗物基础">推演起点</span>
            <ChoiceGroup
              joined
              small
              tone="anemo"
              label="推演起点"
              :model-value="startMode"
              :options="startModeOptions"
              :disabled="running"
              @update:model-value="startMode = $event as FarmingStartMode"
            />
          </div>

          <div class="field-group budget-group">
            <span class="field-label" title="本次对比各方案时统一投入的副本刷取次数，右侧同步换算所需体力与天数">刷本次数</span>
            <div class="budget-inline">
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
              <span class="budget-pill" title="按每次刷本消耗 20 点原粹树脂计算">{{ equivalentResin }} 体力</span>
              <span class="budget-pill" title="按每天自然恢复 180 点体力折算的现实天数">约 {{ equivalentDays }} 天</span>
            </div>
          </div>

          <div class="field-group">
            <span class="field-label" title="选择采用概率快速推算还是逐次模拟真实刷本过程">推算方式</span>
            <ChoiceGroup
              joined
              small
              tone="electro"
              label="推算方式"
              :model-value="solver"
              :options="solverOptions"
              :disabled="running"
              @update:model-value="solver = $event as FarmingSolverMode"
            />
          </div>

          <div v-if="solver === 'monte-carlo'" class="field-group">
            <span class="field-label" title="精细模拟时重复运行的随机刷本轨迹数量，越多曲线越平稳">模拟轮数</span>
            <ChoiceGroup
              joined
              small
              tone="hydro"
              label="模拟轮数"
              :model-value="trials"
              :options="trialsOptions"
              :disabled="running"
              @update:model-value="trials = Number($event)"
            />
          </div>
        </div>

        <div v-if="isTeamMode" class="team-actors-block">
          <span class="field-label" title="勾选参与本次全队评估的队员，并为其指定希望凑齐的目标圣遗物套装">参与全队评估的队员</span>
          <div class="team-actors-grid">
            <div
              v-for="actor in teamActorList"
              :key="actor.actorId"
              class="team-actor-card"
              :class="actor.state.included ? 'is-active' : 'is-inactive'"
            >
              <label
                class="team-actor-check"
                title="勾选后将该队员计入全队伤害统计与圣遗物分配"
              >
                <input
                  type="checkbox"
                  :checked="actor.state.included"
                  :disabled="running"
                  @change="setActorIncluded(actor.actorId, $event)"
                >
                <span class="team-actor-name">{{ actor.actorName }}</span>
              </label>
              <SingleSelectPicker
                :model-value="actor.state.targetSetId"
                :options="setPickerOptions"
                :label="`${actor.actorName} 目标套装`"
                allow-empty
                empty-label="不限套装"
                image-kind="artifacts"
                :disabled="running || !actor.state.included || setPickerOptions.length === 0"
                @update:model-value="setActorTargetSet(actor.actorId, $event)"
                @clear="setActorTargetSet(actor.actorId, '')"
              />
            </div>
          </div>
        </div>

        <div v-else class="control-row">
          <div class="field-group">
            <span class="field-label" title="限制最终毕业配装需要激活的套装件数形式">目标套装</span>
            <ChoiceGroup
              joined
              small
              tone="anemo"
              label="目标套装"
              :model-value="setMode"
              :options="setModeOptions"
              :disabled="running"
              @update:model-value="setMode = $event as TargetSetMode"
            />
          </div>

          <div v-if="setMode === 'set4'" class="field-group picker-field">
            <span class="field-label" title="选择希望凑齐 4 件套效果的目标圣遗物套装">目标 4 件套</span>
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
            <div class="field-group picker-field">
              <span class="field-label" title="2+2 配装所需的第一套圣遗物">套装 A（2 件）</span>
              <SingleSelectPicker
                :model-value="set22FirstId"
                :options="setPickerOptions"
                label="选择 2+2 套装 A"
                image-kind="artifacts"
                :disabled="running || setPickerOptions.length === 0"
                @update:model-value="set22FirstId = $event"
              />
            </div>
            <div class="field-group picker-field">
              <span class="field-label" title="2+2 配装所需的第二套圣遗物">套装 B（2 件）</span>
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
        <div class="channels-head">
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
          <article
            v-for="(ch, index) in channels"
            :key="ch.id"
            class="channel-row"
          >
            <div class="channel-top">
              <span class="channel-index">方案 {{ index + 1 }}</span>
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

            <div class="channel-controls">
              <div class="field-group picker-field">
                <span
                  class="field-label"
                  :title="isTeamMode ? '该方案主要刷取的圣遗物副本套装' : '选择该方案刷取的圣遗物副本套装'"
                >{{ isTeamMode ? '副本主套装' : '目标副本套装' }}</span>
                <SingleSelectPicker
                  :model-value="ch.domainSetId"
                  :options="setPickerOptions"
                  :label="`方案 ${index + 1} 副本套装`"
                  image-kind="artifacts"
                  :disabled="running || setPickerOptions.length === 0"
                  @update:model-value="ch.domainSetId = $event"
                />
              </div>

              <div v-if="isTeamMode" class="field-group picker-field">
                <span
                  class="field-label"
                  title="同一副本会同时掉落两套圣遗物，若队里两人分别需要这两套，将会同时受益！"
                >同副本另一套装</span>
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

              <div class="field-group picker-field">
                <span class="field-label" title="将刷本淘汰的五星圣遗物 3 合 1 转化为指定套装，额外加快成型">还圣奥迹</span>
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

              <div class="field-group">
                <span class="field-label" title="决定什么胚子值得强化以及强化中途的止损标准">强化策略</span>
                <ChoiceGroup
                  joined
                  small
                  tone="hydro"
                  :label="`方案 ${index + 1} 强化策略`"
                  :model-value="ch.strategyPreset"
                  :options="strategyOptions"
                  :disabled="running"
                  @update:model-value="ch.strategyPreset = $event as EnhanceStrategyPreset"
                />
              </div>

              <div class="field-group">
                <span class="field-label" title="是否在刷本过程中定期消耗祝圣之霜定向制造短板部位">叠加祝圣之霜</span>
                <ChoiceGroup
                  joined
                  small
                  tone="electro"
                  :label="`方案 ${index + 1} 叠加祝圣之霜`"
                  :model-value="ch.elixirEnabled ? 'every90' : 'off'"
                  :options="elixirOptions"
                  :disabled="running"
                  @update:model-value="ch.elixirEnabled = $event === 'every90'"
                />
              </div>
            </div>
          </article>
        </div>
      </div>
    </div>

    <section v-if="running" class="progress-card" aria-label="收益评估进度">
      <div class="progress-head">
        <span class="progress-phase" role="status">{{ progressPhaseLabel }}</span>
        <strong class="progress-percent">
          {{ progressPercent }}%
          <span v-if="progress && progress.total > 0" class="progress-count">
            {{ progress.completed }}/{{ progress.total }}
          </span>
        </strong>
      </div>
      <div
        class="progress-track"
        role="progressbar"
        :aria-valuenow="progressPercent"
        aria-valuemin="0"
        aria-valuemax="100"
      >
        <i :style="{ width: `${progressPercent}%` }" />
      </div>
    </section>

    <template v-if="hasActiveResult">
      <div v-if="compareOption" class="result-card">
        <h3 title="对比各方案在每投入 1000 体力下的期望提伤效率与累计总提伤">方案收益对比</h3>
        <EChartCanvas :option="compareOption" :height="280" label="刷本方案每1000体力期望提伤对比图" />
      </div>

      <div class="result-card">
        <h3 title="按每 1000 体力期望提伤从高到低排序，点击任意方案可查看详情">每1000体力收益排行</h3>
        <div class="table-wrap">
          <table class="roi-table">
            <thead>
              <tr>
                <th title="对比方案名称，点击任意一行可查看该方案的详细分布">方案</th>
                <th
                  class="num"
                  :title="isTeamMode ? '刷完设定次数后，全队平均期望增加的伤害量与相对增幅' : '刷完设定次数后，平均期望增加的伤害量与相对增幅'"
                >{{ isTeamMode ? '全队期望提伤' : '期望提伤' }}</th>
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
                    <span v-if="rankIdx === 0" class="top-badge">最优</span>
                    <span class="channel-name">{{ entry.label }}</span>
                  </button>
                </td>
                <td class="num">
                  <span class="val-stack">
                    <strong>{{ formatSignedDamage(entry.expectedGain) }}</strong>
                    <span class="pct-tag">{{ formatSignedGainPct(entry.expectedGainRatio) }}</span>
                  </span>
                </td>
                <td class="num accent-cell">{{ formatSignedGainPct(entry.gainRatioPer1000Resin) }}</td>
                <td class="num">{{ formatExactInteger(entry.damage.p50) }}</td>
                <td class="num">{{ formatExactInteger(entry.damage.p90) }}</td>
                <td class="num">{{ formatSharePct(entry.zeroGainProbability) }}</td>
                <td class="num">{{ formatSharePct(entry.probGainAtLeast2Pct) }}</td>
                <td class="num">{{ formatSharePct(entry.probGainAtLeast5Pct) }}</td>
                <td
                  class="num"
                  :class="{ 'is-positive': entry.netExpBalance >= 0, 'is-negative': entry.netExpBalance < 0 }"
                >
                  {{ entry.netExpBalance >= 0 ? '+' : '' }}{{ formatCompactExp(entry.netExpBalance) }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div v-if="activeSelectedEntry" class="result-card detail-card">
        <div class="detail-head">
          <h3>方案详情：{{ activeSelectedEntry.label }}</h3>
          <div class="detail-pills">
            <span class="detail-pill" title="该方案刷满设定次数后的期望总伤害">
              期望伤害 {{ formatExactInteger(activeSelectedEntry.damage.mean) }}
            </span>
            <span
              class="detail-pill is-anemo"
              title="每投入 1000 点树脂（约 5.5 天自然体力），期望带来的伤害增幅"
            >
              每1000体力 {{ formatSignedGainPct(activeSelectedEntry.gainRatioPer1000Resin) }}
            </span>
          </div>
        </div>

        <div class="detail-grid">
          <div v-if="isTeamMode" class="detail-col">
            <span
              class="field-label"
              title="该方案下每位队员为全队总伤害带来的期望提伤贡献占比"
            >该方案各队员提伤贡献</span>
            <EChartCanvas
              v-if="selectedTeamContributionOption"
              :option="selectedTeamContributionOption"
              :height="240"
              label="该方案各队员提伤贡献占比图"
            />
          </div>

          <div class="detail-col">
            <span
              v-if="isTeamMode"
              class="field-label"
              title="刷满设定次数后，全队总伤害增幅落在各个区间的概率分布"
            >提伤分布直方图</span>
            <EChartCanvas
              v-if="selectedHistogramOption"
              :option="selectedHistogramOption"
              :height="240"
              label="所选方案提伤分布直方图"
            />
          </div>

          <div v-if="!isTeamMode" class="detail-col">
            <span
              class="field-label"
              title="展示各部位在期末成功换新件的概率，以及 4+1 配装中最终用作散件的通常是哪个部位"
            >五部位换新概率与散件位置分布</span>
            <div class="slot-pill-list">
              <div v-for="item in selectedSlotMetrics" :key="item.slot" class="slot-metric-row">
                <span class="slot-name">{{ item.label }}</span>
                <span
                  class="slot-pill is-hydro"
                  title="刷满设定次数后，该部位成功换上更强圣遗物的概率"
                >换新 {{ formatSharePct(item.replaceRate) }}</span>
                <span
                  class="slot-pill is-geo"
                  title="4+1 配装中，最终用作散件的通常是哪个部位"
                >散件 {{ formatSharePct(item.offPieceRate) }}</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </template>
  </section>
</template>

<style scoped src="./projection-roi-panel.css"></style>
