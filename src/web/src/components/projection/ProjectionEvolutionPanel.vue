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
} from '@leyline/engine';
import type { EvolutionTaskPayload, ProjectionProgressPayload } from '../../domain/projection/types';
import EChartCanvas from '../charts/EChartCanvas.vue';
import { formatCompactDamage, formatExactInteger, formatSharePct } from '../charts/echarts-theme';
import ChoiceGroup from '../ui/ChoiceGroup.vue';
import DisclosureHeading from '../ui/DisclosureHeading.vue';
import NumberStepper from '../ui/NumberStepper.vue';
import SingleSelectPicker from '../ui/SingleSelectPicker.vue';
import {
  buildEvolutionFanChartOption,
  buildGainHistogramOption,
  buildSlotWeaknessChartOption,
  formatCompactExp,
  formatProjectionSlot,
  formatSignedGainPct,
  PROJECTION_SLOT_ORDER,
  type EvolutionXAxisMode,
} from './projection-charts';

type TargetSetMode = 'set4' | 'set22' | 'any';

const props = defineProps<{
  sets: readonly { id: string; name: string; rarities: number[] }[];
  defaultSetId: string;
  baseDamage: number | null;
  running: boolean;
  progress: ProjectionProgressPayload | null;
  canRun: boolean;
  result: FarmingEvolutionResult | null;
}>();

const emit = defineEmits<{
  run: [options: Omit<EvolutionTaskPayload, 'subkind' | 'document' | 'target' | 'actorId' | 'candidateSets' | 'inventory'>];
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
  { value: 'any', label: '散件不限' },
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

const axisOptions = [
  { value: 'runs', label: '次数' },
  { value: 'days', label: '天数' },
  { value: 'resin', label: '体力' },
];

const startMode = ref<FarmingStartMode>('current-build');
const solver = ref<FarmingSolverMode>('analytic');
const setMode = ref<TargetSetMode>('set4');
const domainSetId = ref('');
const secondSetId = ref('');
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

const setPickerOptions = computed(() =>
  props.sets.map(item => ({
    id: item.id,
    name: item.name,
  })),
);

const setMap = computed(() => new Map(props.sets.map(item => [item.id, item.name])));

watch(
  () => [props.defaultSetId, props.sets] as const,
  ([nextDefault, list]) => {
    const validIds = new Set(list.map(item => item.id));
    const fallbackPrimary = (nextDefault && validIds.has(nextDefault)) ? nextDefault : (list[0]?.id ?? '');
    if (!domainSetId.value || (validIds.size > 0 && !validIds.has(domainSetId.value))) {
      domainSetId.value = fallbackPrimary;
    }
    const fallbackSecond = list.find(item => item.id !== domainSetId.value)?.id ?? fallbackPrimary;
    if (!secondSetId.value || (validIds.size > 0 && !validIds.has(secondSetId.value))) {
      secondSetId.value = fallbackSecond;
    }
    if (strongboxSetId.value && validIds.size > 0 && !validIds.has(strongboxSetId.value)) {
      strongboxSetId.value = '';
    }
  },
  { immediate: true },
);

const effectiveDomainSetId = computed(() => domainSetId.value || props.defaultSetId || props.sets[0]?.id || '');
const effectiveSecondSetId = computed(() => secondSetId.value || effectiveDomainSetId.value);
const canStart = computed(() => props.canRun && !props.running && Boolean(effectiveDomainSetId.value));

const progressPercent = computed(() => {
  const ratio = props.progress?.ratio ?? 0;
  if (!Number.isFinite(ratio)) return 0;
  return Math.max(0, Math.min(100, Math.round(ratio * 100)));
});

const progressPhaseLabel = computed(() => {
  const phase = props.progress?.phase;
  if (phase === 'analytic') return 'FORM 精确解析求解';
  if (phase === 'simulating') return '蒙特卡洛路径推演';
  return '准备中';
});

function parsePercentBound(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num <= 0) return undefined;
  return num * 0.01;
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
  if (setMode.value === 'set4') {
    return { mode: 'set4', setId: effectiveDomainSetId.value };
  }
  if (setMode.value === 'set22') {
    return { mode: 'set22', pairs: [[effectiveDomainSetId.value, effectiveSecondSetId.value]] };
  }
  return { mode: 'any' };
}

function handleRun() {
  if (!canStart.value) return;
  const primaryId = effectiveDomainSetId.value;
  const secondId = effectiveSecondSetId.value;
  const primaryName = setMap.value.get(primaryId) ?? primaryId;

  emit('run', {
    startMode: startMode.value,
    solver: solver.value,
    setConstraint: buildSetConstraint(),
    statConstraints: buildStatConstraints(),
    channel: {
      id: 'evolution-main',
      label: primaryName,
      domainSetId: primaryId,
      companionSetId: setMode.value === 'set22' && secondId && secondId !== primaryId ? secondId : undefined,
      strongboxSetId: strongboxSetId.value || undefined,
      elixirSchedule: elixirMode.value === 'every90'
        ? { everyRuns: 90, slot: 'auto-weakest' }
        : undefined,
      strategy: presetEnhanceStrategy(strategyPreset.value),
    },
    maxRuns: maxRuns.value,
    resinPerDay: resinPerDay.value,
    trials: trials.value,
  });
}

const lastPoint = computed(() => {
  const pts = props.result?.points;
  return pts && pts.length > 0 ? pts[pts.length - 1] : null;
});

const fanOption = computed(() => {
  if (!props.result) return null;
  return buildEvolutionFanChartOption(props.result.points, props.result.baseDamage, axisMode.value);
});

const weaknessOption = computed(() => {
  if (!props.result) return null;
  return buildSlotWeaknessChartOption(props.result.slotDiagnosis);
});

const orderedDiagnosis = computed(() => {
  const list = props.result?.slotDiagnosis ?? [];
  return [...list].sort(
    (a, b) => PROJECTION_SLOT_ORDER.indexOf(a.slot) - PROJECTION_SLOT_ORDER.indexOf(b.slot),
  );
});

const histogramOption = computed(() => {
  if (!props.result) return null;
  return buildGainHistogramOption(props.result.finalGainHistogram, props.result.baseDamage, 'hydro');
});

const offPieceEntries = computed(() => {
  const rates = props.result?.offPieceSlotRate;
  if (!rates) return [];
  return PROJECTION_SLOT_ORDER.map(slot => ({
    slot,
    label: formatProjectionSlot(slot),
    rate: rates[slot] ?? 0,
  }));
});

function pctWidth(ratio: number): string {
  if (!Number.isFinite(ratio) || ratio <= 0) return '0%';
  return `${Math.min(100, Math.max(0, ratio * 100)).toFixed(1)}%`;
}

function readInputValue(event: Event): string {
  return (event.target as HTMLInputElement).value;
}
</script>

<template>
  <section class="library-section projection-panel" aria-label="成长推演">
    <header class="panel-head">
      <div class="head-title-group">
        <h2>成长推演</h2>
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
        >开始推演</button>
      </div>
    </header>

    <div class="control-grid">
      <div class="control-card">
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

          <div class="field-group">
            <span class="field-label">强化门槛</span>
            <ChoiceGroup
              joined
              small
              tone="hydro"
              label="强化策略"
              :model-value="strategyPreset"
              :options="strategyOptions"
              :disabled="running"
              @update:model-value="strategyPreset = $event as EnhanceStrategyPreset"
            />
          </div>

          <div class="field-group">
            <span class="field-label">祝圣之霜</span>
            <ChoiceGroup
              joined
              small
              tone="electro"
              label="祝圣之霜定向"
              :model-value="elixirMode"
              :options="elixirOptions"
              :disabled="running"
              @update:model-value="elixirMode = $event as 'off' | 'every90'"
            />
          </div>
        </div>

        <div class="control-row set-row">
          <div class="field-group">
            <span class="field-label">目标套装</span>
            <ChoiceGroup
              joined
              small
              tone="anemo"
              label="套装约束模式"
              :model-value="setMode"
              :options="setModeOptions"
              :disabled="running"
              @update:model-value="setMode = $event as TargetSetMode"
            />
          </div>

          <div class="field-group picker-field">
            <span class="field-label">{{ setMode === 'set22' ? '副本主套装' : '刷取副本套装' }}</span>
            <SingleSelectPicker
              :model-value="domainSetId"
              :options="setPickerOptions"
              label="选择刷取副本套装"
              image-kind="artifacts"
              :disabled="running || setPickerOptions.length === 0"
              @update:model-value="domainSetId = $event"
            />
          </div>

          <div v-if="setMode === 'set22'" class="field-group picker-field">
            <span class="field-label">第二套 2 件</span>
            <SingleSelectPicker
              :model-value="secondSetId"
              :options="setPickerOptions"
              label="选择第二套 2 件"
              image-kind="artifacts"
              :disabled="running || setPickerOptions.length === 0"
              @update:model-value="secondSetId = $event"
            />
          </div>

          <div class="field-group picker-field">
            <span class="field-label">还圣奥迹</span>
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
        </div>

        <div class="control-row numeric-row">
          <div class="field-group stepper-field">
            <span class="field-label">最大刷本次数</span>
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

          <div class="field-group stepper-field">
            <span class="field-label">日均体力</span>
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

        <div class="constraints-collapse">
          <DisclosureHeading
            title="面板下限"
            :expanded="constraintsExpanded"
            controls="evo-panel-constraints"
            @toggle="constraintsExpanded = !constraintsExpanded"
          />
          <div
            v-show="constraintsExpanded"
            id="evo-panel-constraints"
            class="constraints-grid"
          >
            <label class="constraint-field">
              <span class="field-label">最低充能%</span>
              <span class="constraint-input-box ui-control">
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
                <b class="constraint-unit" aria-hidden="true">%</b>
              </span>
            </label>
            <label class="constraint-field">
              <span class="field-label">最低暴击%</span>
              <span class="constraint-input-box ui-control">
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
                <b class="constraint-unit" aria-hidden="true">%</b>
              </span>
            </label>
          </div>
        </div>
      </div>
    </div>

    <section v-if="running" class="progress-card" aria-label="推演进度">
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

    <template v-if="result && lastPoint">
      <dl class="kpi-grid">
        <div class="kpi-card">
          <dt>当前基准伤害</dt>
          <dd>{{ formatExactInteger(result.baseDamage) }}</dd>
        </div>
        <div class="kpi-card is-accent">
          <dt>期末期望伤害</dt>
          <dd>
            <span>{{ formatExactInteger(lastPoint.damage.mean) }}</span>
            <span class="gain-pill" :class="{ 'is-zero': lastPoint.expectedGainRatio <= 0 }">
              {{ formatSignedGainPct(lastPoint.expectedGainRatio) }}
            </span>
          </dd>
        </div>
        <div class="kpi-card">
          <dt>期末 P50 中位</dt>
          <dd>{{ formatExactInteger(lastPoint.damage.p50) }}</dd>
        </div>
        <div class="kpi-card">
          <dt>零提升概率</dt>
          <dd>{{ formatSharePct(lastPoint.zeroGainProbability) }}</dd>
        </div>
        <div
          class="kpi-card"
          :title="`累计产出 ${formatCompactExp(lastPoint.cumulativeFodderExpGained)} 累计消耗 ${formatCompactExp(lastPoint.cumulativeExpSpent)}`"
        >
          <dt>净狗粮经验收支</dt>
          <dd :class="{ 'is-positive': lastPoint.netExpBalance >= 0, 'is-negative': lastPoint.netExpBalance < 0 }">
            {{ lastPoint.netExpBalance >= 0 ? '+' : '' }}{{ formatCompactExp(lastPoint.netExpBalance) }}
          </dd>
        </div>
        <div class="kpi-card">
          <dt>累计摩拉消耗</dt>
          <dd>{{ formatCompactExp(lastPoint.cumulativeMoraSpent) }}</dd>
        </div>
      </dl>

      <div v-if="fanOption" class="chart-card">
        <div class="subblock-head">
          <h3>成长演化曲线</h3>
          <ChoiceGroup
            joined
            small
            tone="hydro"
            label="横轴单位"
            :model-value="axisMode"
            :options="axisOptions"
            @update:model-value="axisMode = $event as EvolutionXAxisMode"
          />
        </div>
        <EChartCanvas :option="fanOption" :height="320" label="圣遗物成长演化曲线" />
      </div>

      <div class="bottom-grid">
        <div class="subpanel">
          <h3>五部位短板诊断</h3>
          <EChartCanvas
            v-if="weaknessOption"
            :option="weaknessOption"
            :height="240"
            label="五部位短板诊断柱状图"
          />
          <div class="table-wrap">
            <table class="data-table">
              <thead>
                <tr>
                  <th>部位</th>
                  <th class="num">短板占比</th>
                  <th class="num">替换概率</th>
                  <th class="num">当前分位</th>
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
          <h3>期末收益分布</h3>
          <EChartCanvas
            v-if="histogramOption"
            :option="histogramOption"
            :height="240"
            label="期末伤害收益分布直方图"
          />
          <div class="offpiece-block">
            <span class="field-label">散件位占比</span>
            <div class="offpiece-bars">
              <div v-for="entry in offPieceEntries" :key="entry.slot" class="offpiece-row">
                <span class="offpiece-slot">{{ entry.label }}</span>
                <span class="offpiece-track" aria-hidden="true">
                  <i :style="{ width: pctWidth(entry.rate) }" />
                </span>
                <strong class="offpiece-val">{{ formatSharePct(entry.rate) }}</strong>
              </div>
            </div>
          </div>
        </div>
      </div>
    </template>
  </section>
</template>

<style scoped>
.projection-panel {
  display: grid;
  gap: 14px;
  min-width: 0;
}

.panel-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 12px;
  min-width: 0;
}

.head-title-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 10px;
  min-width: 0;
}

.head-title-group h2 {
  margin: 0;
  font-size: var(--font-control);
  font-weight: 700;
  color: var(--ink);
}

.baseline-badge {
  display: inline-flex;
  align-items: center;
  min-height: var(--control-height-sm);
  padding: 0 8px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface);
  color: var(--ink);
  font-size: var(--font-body);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.head-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.control-grid {
  display: grid;
  gap: 12px;
  padding-top: 12px;
  border-top: 1px solid var(--line);
  min-width: 0;
}

.control-card {
  display: grid;
  gap: 12px;
  padding: 12px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface);
  min-width: 0;
}

.control-row {
  display: flex;
  flex-wrap: wrap;
  align-items: end;
  gap: 10px 14px;
  min-width: 0;
}

.field-group {
  display: grid;
  gap: 6px;
  min-width: 0;
}

.field-label {
  color: var(--muted);
  font-size: var(--font-body);
  font-weight: 600;
}

.picker-field {
  flex: 1 1 200px;
  max-width: 280px;
  min-width: 170px;
}

.stepper-field {
  width: 156px;
  flex: 0 0 auto;
}

.constraints-collapse {
  display: grid;
  gap: 8px;
  padding-top: 10px;
  border-top: 1px solid var(--line);
  min-width: 0;
}

.constraints-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 168px), 220px));
  gap: 10px;
  min-width: 0;
}

.constraint-field {
  display: grid;
  gap: 6px;
  min-width: 0;
}

.constraint-input-box {
  display: flex;
  align-items: center;
  gap: 4px;
  height: var(--control-height-lg);
  min-height: var(--control-height-lg);
  padding: 0 10px;
  background: var(--surface-raised);
}

.constraint-input-box:has(input:focus-visible) {
  outline: 2px solid var(--focus);
  outline-offset: -2px;
}

.constraint-input-box input {
  min-width: 0;
  width: 100%;
  height: 36px;
  min-height: 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--ink);
  font-size: var(--font-control);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  appearance: textfield;
}

.constraint-input-box input:focus-visible {
  outline: none;
}

.constraint-input-box input::-webkit-inner-spin-button,
.constraint-input-box input::-webkit-outer-spin-button {
  appearance: none;
}

.constraint-unit {
  flex: none;
  color: var(--muted);
  font-size: var(--font-body);
  font-weight: 700;
}

.progress-card {
  display: grid;
  gap: 8px;
  padding: 12px;
  border: 1px solid var(--element-hydro-primary);
  border-radius: var(--control-radius);
  background: var(--element-hydro-light);
  min-width: 0;
}

.progress-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.progress-phase {
  color: var(--element-hydro-deep);
  font-size: var(--font-body);
  font-weight: 700;
}

.progress-percent {
  display: inline-flex;
  align-items: baseline;
  gap: 8px;
  color: var(--element-hydro-deep);
  font-size: var(--font-control);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.progress-count {
  font-size: var(--font-body);
  font-weight: 600;
}

.progress-track {
  height: 10px;
  border-radius: 5px;
  background: var(--surface-raised);
  overflow: hidden;
}

.progress-track > i {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--element-hydro-primary);
  transition: width 140ms ease;
}

.kpi-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 168px), 1fr));
  gap: 10px;
  margin: 0;
  min-width: 0;
}

.kpi-card {
  display: grid;
  gap: 4px;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface);
  min-width: 0;
}

.kpi-card.is-accent {
  border-color: var(--element-anemo-primary);
  background: color-mix(in srgb, var(--element-anemo-light) 42%, var(--surface));
}

.kpi-card dt {
  color: var(--muted);
  font-size: var(--font-body);
  font-weight: 600;
}

.kpi-card dd {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px;
  margin: 0;
  color: var(--ink);
  font-size: var(--font-control);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.kpi-card dd.is-positive {
  color: var(--element-anemo-deep);
}

.kpi-card dd.is-negative {
  color: var(--element-pyro-deep);
}

.gain-pill {
  display: inline-flex;
  align-items: center;
  min-height: var(--control-height-sm);
  padding: 0 7px;
  border-radius: var(--control-radius);
  background: var(--element-anemo-light);
  color: var(--element-anemo-deep);
  font-size: var(--font-body);
  font-weight: 700;
}

.gain-pill.is-zero {
  background: var(--surface-subtle);
  color: var(--muted);
}

.chart-card,
.subpanel {
  display: grid;
  align-content: start;
  gap: 10px;
  padding: 12px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface);
  min-width: 0;
}

.subblock-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
}

.chart-card h3,
.subpanel h3 {
  margin: 0;
  color: var(--ink);
  font-size: var(--font-control);
  font-weight: 700;
}

.bottom-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
  min-width: 0;
}

.table-wrap {
  overflow-x: auto;
  min-width: 0;
}

.data-table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--font-body);
  font-variant-numeric: tabular-nums;
}

.data-table th,
.data-table td {
  padding: 7px 8px;
  border-bottom: 1px solid var(--line);
  text-align: left;
  white-space: nowrap;
}

.data-table th {
  color: var(--muted);
  font-weight: 600;
}

.data-table td {
  color: var(--ink);
  font-weight: 600;
}

.data-table th.num,
.data-table td.num {
  text-align: right;
}

.data-table tbody tr:last-child td {
  border-bottom: 0;
}

.offpiece-block {
  display: grid;
  gap: 8px;
  padding-top: 6px;
}

.offpiece-bars {
  display: grid;
  gap: 6px;
}

.offpiece-row {
  display: grid;
  grid-template-columns: 56px minmax(0, 1fr) 56px;
  align-items: center;
  gap: 8px;
  font-size: var(--font-body);
}

.offpiece-slot {
  color: var(--ink);
  font-weight: 600;
}

.offpiece-track {
  height: 10px;
  border-radius: 5px;
  background: var(--element-hydro-light);
  overflow: hidden;
}

.offpiece-track > i {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--element-hydro-primary);
}

.offpiece-val {
  color: var(--ink);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  text-align: right;
}

@media (max-width: 900px) {
  .bottom-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (prefers-reduced-motion: reduce) {
  .progress-track > i {
    transition: none;
  }
}
</style>
