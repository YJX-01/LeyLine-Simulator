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
import type { ProjectionProgressPayload, RoiCompareTaskPayload } from '../../domain/projection/types';
import EChartCanvas from '../charts/EChartCanvas.vue';
import { formatCompactDamage, formatExactInteger, formatSharePct } from '../charts/echarts-theme';
import ChoiceGroup from '../ui/ChoiceGroup.vue';
import NumberStepper from '../ui/NumberStepper.vue';
import SingleSelectPicker from '../ui/SingleSelectPicker.vue';
import {
  buildGainHistogramOption,
  buildRoiCompareChartOption,
  formatCompactExp,
  formatProjectionSlot,
  formatSignedDamage,
  formatSignedGainPct,
  PROJECTION_SLOT_ORDER,
} from './projection-charts';

type TargetSetMode = 'set4' | 'set22' | 'any';

interface EditableChannel {
  id: string;
  label: string;
  domainSetId: string;
  strongboxSetId: string;
  strategyPreset: EnhanceStrategyPreset;
  elixirEnabled: boolean;
  strongboxInitialized: boolean;
}

const RESIN_PER_RUN = 20;
const DEFAULT_RESIN_PER_DAY = 180;

const props = defineProps<{
  sets: readonly { id: string; name: string; rarities: number[] }[];
  defaultSetId: string;
  baseDamage: number | null;
  running: boolean;
  progress: ProjectionProgressPayload | null;
  canRun: boolean;
  result: FarmingRoiCompareResult | null;
}>();

const emit = defineEmits<{
  run: [options: Omit<RoiCompareTaskPayload, 'subkind' | 'document' | 'target' | 'actorId' | 'candidateSets' | 'inventory'>];
  cancel: [];
  clear: [];
}>();

const startModeOptions = [
  { value: 'current-build', label: '当前配装' },
  { value: 'current-inventory', label: '当前库存' },
  { value: 'scratch', label: '零起步' },
];

const setModeOptions = [
  { value: 'set4', label: '4件套' },
  { value: 'set22', label: '2+2' },
  { value: 'any', label: '不限' },
];

const strategyOptions = [
  { value: 'strict', label: '严格' },
  { value: 'standard', label: '标准' },
  { value: 'relaxed', label: '宽松' },
];

const elixirOptions = [
  { value: 'off', label: '不叠加' },
  { value: 'every90', label: '每 90 次定向 1 件' },
];

const trialsOptions = [
  { value: 300, label: '300' },
  { value: 600, label: '600' },
  { value: 1200, label: '1200' },
];

const solverOptions = [
  { value: 'analytic', label: '精确解析 (FORM)' },
  { value: 'monte-carlo', label: '非线性仿真' },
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

const channels = ref<EditableChannel[]>([
  {
    id: 'ch-1',
    label: '纯刷目标副本',
    domainSetId: '',
    strongboxSetId: '',
    strategyPreset: 'standard',
    elixirEnabled: false,
    strongboxInitialized: true,
  },
  {
    id: 'ch-2',
    label: '目标副本+还圣奥迹',
    domainSetId: '',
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

const rankedEntries = computed<FarmingRoiCompareEntry[]>(() => {
  const entries = props.result?.entries ?? [];
  return [...entries].sort((a, b) => b.gainRatioPer1000Resin - a.gainRatioPer1000Resin);
});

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

const equivalentResin = computed(() => runs.value * RESIN_PER_RUN);
const equivalentDays = computed(() => (equivalentResin.value / DEFAULT_RESIN_PER_DAY).toFixed(1));

const canStart = computed(() => {
  if (!props.canRun || props.running || channels.value.length === 0) return false;
  if (setMode.value === 'set4' && !targetSet4Id.value) return false;
  if (setMode.value === 'set22' && (!set22FirstId.value || !set22SecondId.value)) return false;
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

function addChannel() {
  if (channels.value.length >= 3 || props.running) return;
  const fallbackSetId = targetSet4Id.value || props.defaultSetId || props.sets[0]?.id || '';
  const seq = nextChannelSeq++;
  channels.value.push({
    id: `ch-${seq}`,
    label: '目标副本+祝圣之霜',
    domainSetId: fallbackSetId,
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
  if (rankedEntries.value.length < 2) return null;
  return buildRoiCompareChartOption(rankedEntries.value);
});

const selectedEntry = computed<FarmingRoiCompareEntry | null>(() => {
  const list = rankedEntries.value;
  if (!list.length) return null;
  return list.find(entry => entry.channelId === selectedChannelId.value) ?? list[0];
});

const selectedHistogramOption = computed(() => {
  if (!selectedEntry.value) return null;
  return buildGainHistogramOption(
    selectedEntry.value.gainHistogram,
    selectedEntry.value.baseDamage,
    'anemo',
  );
});

const selectedSlotMetrics = computed(() => {
  const entry = selectedEntry.value;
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
      <div class="head-title-group">
        <h2>刷本收益</h2>
        <span
          v-if="baseDamage !== null"
          class="baseline-badge"
          :title="`精确值：${formatExactInteger(baseDamage)}`"
        >当前基准 {{ formatCompactDamage(baseDamage) }}</span>
      </div>
      <div class="head-actions">
        <button
          v-if="result && !running"
          type="button"
          class="ui-action soft"
          data-accent="hydro"
          data-size="md"
          @click="emit('clear')"
        >清空结果</button>
        <button
          v-if="running"
          type="button"
          class="ui-action"
          data-accent="pyro"
          @click="emit('cancel')"
        >停止计算</button>
        <button
          v-else
          type="button"
          class="ui-action"
          data-accent="anemo"
          :disabled="!canStart"
          @click="handleRun"
        >开始评估</button>
      </div>
    </header>

    <div class="config-stack">
      <div class="config-card">
        <div class="control-row">
          <div class="field-group">
            <span class="field-label">起步状态</span>
            <ChoiceGroup
              joined
              small
              tone="anemo"
              label="起步状态"
              :model-value="startMode"
              :options="startModeOptions"
              :disabled="running"
              @update:model-value="startMode = $event as FarmingStartMode"
            />
          </div>

          <div class="field-group budget-group">
            <span class="field-label">刷本次数 N</span>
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
              <span class="budget-pill">{{ equivalentResin }} 体力</span>
              <span class="budget-pill">约 {{ equivalentDays }} 天</span>
            </div>
          </div>

          <div class="field-group">
            <span class="field-label">求解方式</span>
            <ChoiceGroup
              joined
              small
              tone="electro"
              label="求解方式"
              :model-value="solver"
              :options="solverOptions"
              :disabled="running"
              @update:model-value="solver = $event as FarmingSolverMode"
            />
          </div>

          <div v-if="solver === 'monte-carlo'" class="field-group">
            <span class="field-label">仿真次数</span>
            <ChoiceGroup
              joined
              small
              tone="hydro"
              label="仿真次数"
              :model-value="trials"
              :options="trialsOptions"
              :disabled="running"
              @update:model-value="trials = Number($event)"
            />
          </div>
        </div>

        <div class="control-row">
          <div class="field-group">
            <span class="field-label">套装约束</span>
            <ChoiceGroup
              joined
              small
              tone="anemo"
              label="套装约束"
              :model-value="setMode"
              :options="setModeOptions"
              :disabled="running"
              @update:model-value="setMode = $event as TargetSetMode"
            />
          </div>

          <div v-if="setMode === 'set4'" class="field-group picker-field">
            <span class="field-label">目标 4 件套</span>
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
              <span class="field-label">套装 A（2 件）</span>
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
              <span class="field-label">套装 B（2 件）</span>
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
          <h3>对比方案（{{ channels.length }}/3）</h3>
          <button
            type="button"
            class="ui-action soft"
            data-accent="anemo"
            data-size="md"
            :disabled="running || channels.length >= 3"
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
                @input="ch.label = readInputValue($event)"
              >
              <button
                type="button"
                class="ui-action soft"
                data-accent="pyro"
                data-size="md"
                :disabled="running || channels.length <= 1"
                :aria-label="`移除方案 ${index + 1}`"
                @click="removeChannel(index)"
              >移除</button>
            </div>

            <div class="channel-controls">
              <div class="field-group picker-field">
                <span class="field-label">副本套装</span>
                <SingleSelectPicker
                  :model-value="ch.domainSetId"
                  :options="setPickerOptions"
                  :label="`方案 ${index + 1} 副本套装`"
                  image-kind="artifacts"
                  :disabled="running || setPickerOptions.length === 0"
                  @update:model-value="ch.domainSetId = $event"
                />
              </div>

              <div class="field-group picker-field">
                <span class="field-label">还圣奥迹</span>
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
                <span class="field-label">强化门槛</span>
                <ChoiceGroup
                  joined
                  small
                  tone="hydro"
                  :label="`方案 ${index + 1} 强化门槛`"
                  :model-value="ch.strategyPreset"
                  :options="strategyOptions"
                  :disabled="running"
                  @update:model-value="ch.strategyPreset = $event as EnhanceStrategyPreset"
                />
              </div>

              <div class="field-group">
                <span class="field-label">祝圣之霜</span>
                <ChoiceGroup
                  joined
                  small
                  tone="electro"
                  :label="`方案 ${index + 1} 祝圣之霜`"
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

    <template v-if="result && rankedEntries.length">
      <div v-if="compareOption" class="result-card">
        <h3>方案收益对比</h3>
        <EChartCanvas :option="compareOption" :height="280" label="刷本方案每千体力期望提升对比图" />
      </div>

      <div class="result-card">
        <h3>每千体力收益排行</h3>
        <div class="table-wrap">
          <table class="roi-table">
            <thead>
              <tr>
                <th>方案名</th>
                <th class="num">期望提升</th>
                <th class="num">每千体力提升</th>
                <th class="num">P50</th>
                <th class="num">P90</th>
                <th class="num">零提升概率</th>
                <th class="num">提升≥2%</th>
                <th class="num">提升≥5%</th>
                <th class="num">净经验收支</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="(entry, rankIdx) in rankedEntries"
                :key="entry.channelId"
                :class="{ 'is-selected': entry.channelId === selectedEntry?.channelId }"
                @click="selectedChannelId = entry.channelId"
              >
                <td>
                  <button
                    type="button"
                    class="row-select-btn"
                    :aria-pressed="entry.channelId === selectedEntry?.channelId"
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

      <div v-if="selectedEntry" class="result-card detail-card">
        <div class="detail-head">
          <h3>方案详情：{{ selectedEntry.label }}</h3>
          <div class="detail-pills">
            <span class="detail-pill">期望伤害 {{ formatExactInteger(selectedEntry.damage.mean) }}</span>
            <span class="detail-pill is-anemo">
              每千体力 {{ formatSignedGainPct(selectedEntry.gainRatioPer1000Resin) }}
            </span>
          </div>
        </div>

        <div class="detail-grid">
          <div class="detail-col">
            <EChartCanvas
              v-if="selectedHistogramOption"
              :option="selectedHistogramOption"
              :height="240"
              label="所选方案伤害提升分布直方图"
            />
          </div>

          <div class="detail-col">
            <span class="field-label">五部位替换概率与散件位占比</span>
            <div class="slot-pill-list">
              <div v-for="item in selectedSlotMetrics" :key="item.slot" class="slot-metric-row">
                <span class="slot-name">{{ item.label }}</span>
                <span class="slot-pill is-hydro">替换 {{ formatSharePct(item.replaceRate) }}</span>
                <span class="slot-pill is-geo">散件 {{ formatSharePct(item.offPieceRate) }}</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </template>
  </section>
</template>

<style scoped src="./projection-roi-panel.css"></style>
