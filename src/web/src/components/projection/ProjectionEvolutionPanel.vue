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
  type TeamFarmingEvolutionResult,
} from '@leyline/engine';
import type {
  EvolutionTaskPayload,
  ProjectionProgressPayload,
  TeamActorInputOption,
  TeamEvolutionTaskPayload,
} from '../../domain/projection/types';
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
  buildTeamActorContributionChartOption,
  formatCompactExp,
  formatProjectionSlot,
  formatSignedDamage,
  formatSignedGainPct,
  PROJECTION_SLOT_ORDER,
  type EvolutionXAxisMode,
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

const props = defineProps<{
  sets: readonly { id: string; name: string; rarities: number[] }[];
  defaultSetId: string;
  baseDamage: number | null;
  running: boolean;
  progress: ProjectionProgressPayload | null;
  canRun: boolean;
  result: FarmingEvolutionResult | null;
  isTeamMode?: boolean;
  teamActors?: readonly TeamActorOptionInput[];
  teamResult?: TeamFarmingEvolutionResult | null;
}>();

const emit = defineEmits<{
  run: [options: Omit<EvolutionTaskPayload, 'subkind' | 'document' | 'target' | 'actorId' | 'candidateSets' | 'inventory'>];
  'run-team': [options: Omit<TeamEvolutionTaskPayload, 'subkind' | 'document' | 'target' | 'actorId' | 'candidateSets' | 'inventory'>];
  cancel: [];
  clear: [];
}>();

const startModeOptions = [
  {
    value: 'current-build',
    label: '当前配装',
    title: '从角色当前已穿戴的圣遗物出发，新刷出的圣遗物只有超过当前穿戴件才会替换',
  },
  {
    value: 'current-inventory',
    label: '当前库存',
    title: '先从当前账号圣遗物库里挑出最优组合作为起点，再继续刷本推演',
  },
  {
    value: 'scratch',
    label: '零起步',
    title: '从零件圣遗物开始模拟全新刷本，适合评估新角色或新套装的成型速度',
  },
];

const setModeOptions = [
  {
    value: 'set4',
    label: '4件套',
    title: '要求最终配装激活所选套装的 4 件套效果，第 5 件可自由搭配散件',
  },
  {
    value: 'set22',
    label: '2+2',
    title: '要求最终配装激活两套不同的 2 件套效果，适合双 2+2 散搭角色',
  },
  {
    value: 'any',
    label: '不限',
    title: '不强制套装效果，纯按 5 个部位的词条与主属性伤害收益选优',
  },
];

const strategyOptions = [
  {
    value: 'strict',
    label: '严格',
    title: '仅强化初始高有效词条胚子并在强化中途严格止损，省狗粮经验但可能放走潜力件',
  },
  {
    value: 'standard',
    label: '标准',
    title: '平衡狗粮消耗与成品产出，推荐绝大多数刷本场景使用',
  },
  {
    value: 'relaxed',
    label: '宽松',
    title: '放宽胚子留存与强化门槛，尽量不错过任何潜在提升，狗粮经验消耗较高',
  },
];

const elixirOptions = [
  {
    value: 'off',
    label: '不叠加',
    title: '仅计算常规刷本与还圣奥迹掉落，不使用祝圣之霜定向合成',
  },
  {
    value: 'every90',
    label: '每 90 次定向 1 件',
    title: '每刷满 90 次副本额外使用祝圣之霜为当前最缺部位定向合成 1 件圣遗物',
  },
];

const trialsOptions = [
  { value: 300, label: '300', title: '模拟 300 条完整刷本路径，计算速度较快' },
  { value: 600, label: '600', title: '模拟 600 条完整刷本路径，速度与精度均衡' },
  { value: 1200, label: '1200', title: '模拟 1200 条完整刷本路径，结果最稳定但耗时略长' },
];

const solverOptions = [
  {
    value: 'analytic',
    label: '快速推算',
    title: '按游戏掉落与强化概率直接推算，速度快且曲线平滑无波动，适合绝大多数场景',
  },
  {
    value: 'monte-carlo',
    label: '精细模拟',
    title: '逐次模拟真实刷本与换装过程，可更准确反映暴击率满100%溢出、充能下限与散件自动换位，耗时稍长',
  },
];

const axisOptions = [
  { value: 'runs', label: '次数', title: '按刷取秘境的次数查看成长曲线（每次 20 体力）' },
  { value: 'days', label: '天数', title: '按设定的日均体力折算为现实自然天数' },
  { value: 'resin', label: '体力', title: '按累计投入的原粹树脂总量查看成长曲线' },
];

const startMode = ref<FarmingStartMode>('current-build');
const solver = ref<FarmingSolverMode>('analytic');
const setMode = ref<TargetSetMode>('set4');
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

const setPickerOptions = computed(() =>
  props.sets.map(item => ({
    id: item.id,
    name: item.name,
  })),
);

const setMap = computed(() => new Map(props.sets.map(item => [item.id, item.name])));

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
    if (!domainSetId.value || (validIds.size > 0 && !validIds.has(domainSetId.value))) {
      domainSetId.value = fallbackPrimary;
    }
    const fallbackSecond = list.find(item => item.id !== domainSetId.value)?.id ?? fallbackPrimary;
    if (!secondSetId.value || (validIds.size > 0 && !validIds.has(secondSetId.value))) {
      secondSetId.value = fallbackSecond;
    }
    if (companionSetId.value && validIds.size > 0 && !validIds.has(companionSetId.value)) {
      companionSetId.value = '';
    }
    if (strongboxSetId.value && validIds.size > 0 && !validIds.has(strongboxSetId.value)) {
      strongboxSetId.value = '';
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

const effectiveDomainSetId = computed(() => domainSetId.value || props.defaultSetId || props.sets[0]?.id || '');
const effectiveSecondSetId = computed(() => secondSetId.value || effectiveDomainSetId.value);

const canStart = computed(() => {
  if (!props.canRun || props.running || !effectiveDomainSetId.value) return false;
  if (props.isTeamMode) return selectedTeamActors.value.length > 0;
  return true;
});

const progressPercent = computed(() => {
  const ratio = props.progress?.ratio ?? 0;
  if (!Number.isFinite(ratio)) return 0;
  return Math.max(0, Math.min(100, Math.round(ratio * 100)));
});

const progressPhaseLabel = computed(() => {
  const phase = props.progress?.phase ?? '';
  if (phase === 'analytic') return '正在快速推算';
  if (phase === 'simulating') return '正在精细模拟';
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
  const primaryName = setMap.value.get(primaryId) ?? primaryId;

  if (props.isTeamMode) {
    const companionId = companionSetId.value && companionSetId.value !== primaryId
      ? companionSetId.value
      : undefined;
    emit('run-team', {
      actors: selectedTeamActors.value,
      startMode: startMode.value,
      solver: solver.value,
      channel: {
        id: 'team-evolution-main',
        label: primaryName,
        domainSetId: primaryId,
        companionSetId: companionId,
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

const activeResult = computed(() => (props.isTeamMode ? props.teamResult : props.result) ?? null);

const lastPoint = computed(() => {
  const pts = activeResult.value?.points;
  return pts && pts.length > 0 ? pts[pts.length - 1] : null;
});

const fanOption = computed(() => {
  if (!activeResult.value) return null;
  return buildEvolutionFanChartOption(activeResult.value.points, activeResult.value.baseDamage, axisMode.value);
});

const weaknessOption = computed(() => {
  if (props.isTeamMode || !props.result) return null;
  return buildSlotWeaknessChartOption(props.result.slotDiagnosis);
});

const orderedDiagnosis = computed(() => {
  const list = props.result?.slotDiagnosis ?? [];
  return [...list].sort(
    (a, b) => PROJECTION_SLOT_ORDER.indexOf(a.slot) - PROJECTION_SLOT_ORDER.indexOf(b.slot),
  );
});

const teamContributionOption = computed(() => {
  if (!props.isTeamMode || !props.teamResult) return null;
  return buildTeamActorContributionChartOption(props.teamResult.actorBreakdowns);
});

const histogramOption = computed(() => {
  if (!activeResult.value) return null;
  return buildGainHistogramOption(activeResult.value.finalGainHistogram, activeResult.value.baseDamage, 'hydro');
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
      <div class="panel-title-group">
        <h2>{{ isTeamMode ? '全队成长推演' : '成长推演' }}</h2>
        <span
          v-if="baseDamage !== null"
          class="baseline-badge"
          :title="`当前精确基准值：${formatExactInteger(baseDamage)}`"
        >{{ isTeamMode ? '全队基准' : '当前基准' }} {{ formatCompactDamage(baseDamage) }}</span>
      </div>
      <div class="head-actions">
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

    <div class="control-grid">
      <div class="control-card">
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

          <div class="field-group">
            <span class="field-label" title="决定什么胚子值得强化以及强化中途的止损标准">强化策略</span>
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
            <span class="field-label" title="是否在刷本过程中定期消耗祝圣之霜定向制造短板部位">叠加祝圣之霜</span>
            <ChoiceGroup
              joined
              small
              tone="electro"
              label="叠加祝圣之霜"
              :model-value="elixirMode"
              :options="elixirOptions"
              :disabled="running"
              @update:model-value="elixirMode = $event as 'off' | 'every90'"
            />
          </div>
        </div>

        <div v-if="isTeamMode" class="team-actors-block">
          <span class="field-label" title="勾选参与本次全队推演的队员，并可单独调整每位队员希望凑齐的目标套装">全队参与配置</span>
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

        <div class="control-row set-row">
          <template v-if="isTeamMode">
            <div class="field-group picker-field">
              <span class="field-label" title="选择主要刷取的圣遗物副本，系统按游戏掉率分配该副本两套圣遗物的产出">刷取副本主套装</span>
              <SingleSelectPicker
                :model-value="domainSetId"
                :options="setPickerOptions"
                label="选择刷取副本主套装"
                image-kind="artifacts"
                :disabled="running || setPickerOptions.length === 0"
                @update:model-value="domainSetId = $event"
              />
            </div>

            <div class="field-group picker-field">
              <span class="field-label" title="同一副本会同时掉落两套圣遗物，若队里两人分别需要这两套，将会同时受益！">同副本另一套装</span>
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

            <div class="field-group picker-field">
              <span class="field-label" title="将刷本淘汰的五星圣遗物 3 合 1 转化为指定套装，额外加快成型">还圣奥迹目标套装</span>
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

            <div class="field-group picker-field">
              <span
                class="field-label"
                title="选择刷取哪个圣遗物秘境，每次消耗 20 体力并按游戏概率产出五星圣遗物"
              >{{ setMode === 'set22' ? '副本主套装' : '目标副本套装' }}</span>
              <SingleSelectPicker
                :model-value="domainSetId"
                :options="setPickerOptions"
                label="选择目标副本套装"
                image-kind="artifacts"
                :disabled="running || setPickerOptions.length === 0"
                @update:model-value="domainSetId = $event"
              />
            </div>

            <div v-if="setMode === 'set22'" class="field-group picker-field">
              <span class="field-label" title="2+2 配装所需的第二套圣遗物，若与主套装同副本掉落会自动计入陪跑收益">同副本陪跑套装</span>
              <SingleSelectPicker
                :model-value="secondSetId"
                :options="setPickerOptions"
                label="选择同副本陪跑套装"
                image-kind="artifacts"
                :disabled="running || setPickerOptions.length === 0"
                @update:model-value="secondSetId = $event"
              />
            </div>

            <div class="field-group picker-field">
              <span class="field-label" title="将刷本淘汰的五星圣遗物 3 合 1 转化为指定套装，额外加快成型">还圣奥迹</span>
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

        <div class="control-row numeric-row">
          <div class="field-group stepper-field">
            <span class="field-label" title="推演结束时累计刷取秘境的总次数，每 1 次消耗 20 点体力">最大刷本次数</span>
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
            <span class="field-label" title="每天投入该副本的体力，用于将刷本次数换算为现实自然天数">日均体力</span>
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

        <div v-if="!isTeamMode" class="constraints-collapse">
          <div
            class="constraints-head"
            title="要求换装后的配装必须满足的最低充能或暴击率，未达标的新件不会替换"
          >
            <DisclosureHeading
              title="面板下限"
              :expanded="constraintsExpanded"
              controls="evo-panel-constraints"
              @toggle="constraintsExpanded = !constraintsExpanded"
            />
          </div>
          <div
            v-show="constraintsExpanded"
            id="evo-panel-constraints"
            class="constraints-grid"
          >
            <label class="constraint-field" title="限定换装后角色元素充能效率必须达到的最低百分比">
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
            <label class="constraint-field" title="限定换装后角色暴击率必须达到的最低百分比">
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

    <template v-if="activeResult && lastPoint">
      <dl class="kpi-grid">
        <div
          class="kpi-card"
          :title="isTeamMode ? '当前全队已装备圣遗物下的总期望伤害基准' : '当前已装备圣遗物下的基础期望伤害'"
        >
          <dt>{{ isTeamMode ? '当前全队基准' : '当前基准伤害' }}</dt>
          <dd>{{ formatExactInteger(activeResult.baseDamage) }}</dd>
        </div>
        <div
          class="kpi-card is-accent"
          :title="isTeamMode ? '刷满设定次数后，全队所有队员平均可达到的期望总伤害与相对增幅' : '刷满设定次数后，全概率平均的期望伤害与相对增幅'"
        >
          <dt>{{ isTeamMode ? '期末全队期望' : '期末期望伤害' }}</dt>
          <dd>
            <span>{{ formatExactInteger(lastPoint.damage.mean) }}</span>
            <span class="gain-pill" :class="{ 'is-zero': lastPoint.expectedGainRatio <= 0 }">
              {{ formatSignedGainPct(lastPoint.expectedGainRatio) }}
            </span>
          </dd>
        </div>
        <div class="kpi-card" title="一半情况下最终能达到或超过这个伤害，代表普通运气水平">
          <dt>中等运气</dt>
          <dd>{{ formatExactInteger(lastPoint.damage.p50) }}</dd>
        </div>
        <div class="kpi-card" title="刷完设定次数后，伤害完全没有获得正提升的概率">
          <dt>白刷概率</dt>
          <dd>{{ formatSharePct(lastPoint.zeroGainProbability) }}</dd>
        </div>
        <div
          class="kpi-card"
          :title="`累计产出 ${formatCompactExp(lastPoint.cumulativeFodderExpGained)}，累计消耗 ${formatCompactExp(lastPoint.cumulativeExpSpent)}；正数表示狗粮经验有盈余，负数表示需额外补充`"
        >
          <dt>净狗粮经验收支</dt>
          <dd :class="{ 'is-positive': lastPoint.netExpBalance >= 0, 'is-negative': lastPoint.netExpBalance < 0 }">
            {{ lastPoint.netExpBalance >= 0 ? '+' : '' }}{{ formatCompactExp(lastPoint.netExpBalance) }}
          </dd>
        </div>
        <div class="kpi-card" title="推演期间强化新胚子预计消耗的摩拉总量">
          <dt>累计摩拉消耗</dt>
          <dd>{{ formatCompactExp(lastPoint.cumulativeMoraSpent) }}</dd>
        </div>
      </dl>

      <div v-if="fanOption" class="chart-card">
        <div class="subblock-head">
          <h3 title="展示随着刷本次数增加，伤害期望与常见运气波动区间的变化趋势">成长演化曲线</h3>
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
        <div v-if="isTeamMode && teamResult" class="subpanel">
          <h3 title="对比各队员在共同刷本期间为全队总伤害带来的期望提升与贡献比例">各队员提伤贡献</h3>
          <EChartCanvas
            v-if="teamContributionOption"
            :option="teamContributionOption"
            :height="240"
            label="各队员对全队提伤贡献占比图"
          />
          <div class="table-wrap">
            <table class="data-table">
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
                      <span class="pct-tag">{{ formatSignedGainPct(item.expectedGainRatio) }}</span>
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
          <div class="table-wrap">
            <table class="data-table">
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
            <span class="field-label" title="4+1 配装中，最终用作散件的通常是哪个部位">散件位置分布</span>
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

<style scoped src="./projection-evolution-panel.css"></style>
