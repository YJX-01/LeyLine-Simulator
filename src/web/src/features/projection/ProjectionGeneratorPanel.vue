<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import type {
  ArtifactGenerateResult,
  ArtifactSlot,
  GeneratorMode,
  GeneratorRollTierPolicy,
  OptimizerSetConstraint,
  OptimizerStatConstraints,
  ProjectionProgress,
} from '@leyline/engine';
import { substatStatKeys, type StatKey, type SubstatStatKey } from '@leyline/schema';
import { formatAnalysisProgressPhase } from '../../entities/project/analysis/use-analysis-worker';
import { accountMainStats, artifactItemToDisplayArtifact } from '../../entities/account/model/account';
import { formatExpected } from '../../entities/combat';
import type { ProjectionTaskFor } from './types';
import ArtifactSummary from '../../entities/account/artifacts/ArtifactSummary.vue';
import { formatExactInteger } from '../../shared/charts/echarts-theme';
import ChoiceGroup from '../../shared/ui/ChoiceGroup.vue';
import GameIcon from '../../shared/ui/GameIcon.vue';
import NumberStepper from '../../shared/ui/NumberStepper.vue';
import SingleSelectPicker from '../../shared/ui/SingleSelectPicker.vue';
import StatLabel from '../../shared/ui/StatLabel.vue';
import { formatSignedGainPct } from './projection-charts';
import {
  GENERATOR_BUDGET_PRESETS as budgetPresets,
  GENERATOR_INITIAL_LINES_OPTIONS as initialLinesOptions,
  GENERATOR_MAIN_STAT_CHOICES_BY_SLOT as mainStatChoicesBySlot,
  GENERATOR_MODE_OPTIONS as modeOptions,
  GENERATOR_QUANTILE_OPTIONS as quantileOptions,
  GENERATOR_ROLL_TIER_OPTIONS as rollTierOptions,
  GENERATOR_RUNS_PRESETS as runsPresets,
  GENERATOR_SAMPLE_SLOT_OPTIONS as sampleSlotOptions,
  GENERATOR_SAMPLE_SOURCE_OPTIONS as sampleSourceOptions,
  GENERATOR_SET_MODE_OPTIONS as setModeOptions,
  GENERATOR_VARIABLE_SLOT_LABELS as variableSlotLabels,
  readInputValue,
  statPickerOptions,
  type SetEntry,
  type VariableMainSlot,
} from './projection-options';
import ProjectionProgressBanner from './ProjectionProgressBanner.vue';

type SetConstraintMode = 'set4' | 'set22' | 'any';

const props = defineProps<{
  sets: readonly SetEntry[];
  defaultSetId: string;
  baseDamage: number | null;
  running: boolean;
  progress: ProjectionProgress | null;
  canRun: boolean;
  canApplyToCalculator: boolean;
  result: ArtifactGenerateResult | null;
}>();

const emit = defineEmits<{
  run: [options: Omit<ProjectionTaskFor<'generate'>, 'subkind' | 'document' | 'target' | 'actorId' | 'candidateSets'>];
  cancel: [];
  clear: [];
  'apply-to-calculator': [result: ArtifactGenerateResult];
  'save-combination': [result: ArtifactGenerateResult];
  'import-to-inventory': [result: ArtifactGenerateResult];
}>();

const mode = ref<GeneratorMode>('budget-optimal');
const setMode = ref<SetConstraintMode>('set4');
const set4Id = ref('');
const set2a = ref('');
const set2b = ref('');

const totalEffectiveRolls = ref(24);
const rollTierPolicy = ref<GeneratorRollTierPolicy>('average');
const initialLines = ref<3 | 4>(4);
const maxBudgetRolls = computed(() => (initialLines.value === 3 ? 40 : 45));

watch(initialLines, () => {
  totalEffectiveRolls.value = Math.min(totalEffectiveRolls.value, maxBudgetRolls.value);
});

const mainStats = reactive<Record<VariableMainSlot, StatKey | ''>>({
  sands: '',
  goblet: '',
  circlet: '',
});
const minEnergyRechargePct = ref('');
const minCritRatePct = ref('');

const targetRuns = ref(90);
const targetQuantile = ref(0.5);

const sampleSource = ref<'domain' | 'strongbox' | 'elixir'>('domain');
const sampleSlot = ref<ArtifactSlot | 'all'>('all');
const sampleCount = ref(5);
const elixirMainStat = ref<StatKey>('attackPercent');
const elixirSubstatA = ref<SubstatStatKey>('critRate');
const elixirSubstatB = ref<SubstatStatKey>('critDamage');

const setNameMap = computed(() => new Map(props.sets.map(item => [item.id, item.name])));

const fiveStarSetOptions = computed(() => {
  const filtered = props.sets.filter(item => item.rarities.includes(5));
  return (filtered.length ? filtered : props.sets).map(item => ({ id: item.id, name: item.name, icon: item.id }));
});

watch(
  [() => props.defaultSetId, fiveStarSetOptions],
  ([defaultId, options]) => {
    if (!options.length) {
      set4Id.value = '';
      set2a.value = '';
      set2b.value = '';
      return;
    }
    const preferred = options.find(opt => opt.id === defaultId)?.id ?? options[0].id;
    const secondary = options.find(opt => opt.id !== preferred)?.id ?? preferred;
    if (!set4Id.value || !options.some(opt => opt.id === set4Id.value)) set4Id.value = preferred;
    if (!set2a.value || !options.some(opt => opt.id === set2a.value)) set2a.value = preferred;
    if (!set2b.value || !options.some(opt => opt.id === set2b.value)) set2b.value = secondary;
  },
  { immediate: true },
);

const elixirMainStatChoices = computed(() =>
  sampleSlot.value === 'all' ? [] : statPickerOptions(accountMainStats[sampleSlot.value]),
);

const elixirSubstatAChoices = computed(() =>
  statPickerOptions(substatStatKeys.filter(stat => stat !== elixirMainStat.value && stat !== elixirSubstatB.value)),
);

const elixirSubstatBChoices = computed(() =>
  statPickerOptions(substatStatKeys.filter(stat => stat !== elixirMainStat.value && stat !== elixirSubstatA.value)),
);

watch(
  sampleSlot,
  slot => {
    if (slot === 'all') return;
    const legal = accountMainStats[slot];
    if (!legal.includes(elixirMainStat.value)) {
      elixirMainStat.value = legal.includes('critRate')
        ? 'critRate'
        : legal.includes('attackPercent')
          ? 'attackPercent'
          : legal[0];
    }
  },
  { immediate: true },
);

watch(
  elixirMainStat,
  mainStat => {
    const candidates = substatStatKeys.filter(stat => stat !== mainStat);
    if (!candidates.includes(elixirSubstatA.value)) {
      elixirSubstatA.value = candidates[0];
    }
    if (!candidates.includes(elixirSubstatB.value) || elixirSubstatB.value === elixirSubstatA.value) {
      elixirSubstatB.value = candidates.find(stat => stat !== elixirSubstatA.value) ?? candidates[0];
    }
  },
  { immediate: true },
);

const showElixirCraftInputs = computed(
  () => mode.value === 'random-sample' && sampleSource.value === 'elixir' && sampleSlot.value !== 'all',
);

const progressPhaseLabel = computed(() =>
  formatAnalysisProgressPhase(props.progress?.phase, { fallback: '推演生成中' }),
);

const displayPieces = computed(() =>
  (props.result?.pieces ?? []).map(piece => ({
    id: piece.item.id,
    effectiveRolls: piece.effectiveRolls,
    artifact: artifactItemToDisplayArtifact(
      piece.item,
      setNameMap.value.get(piece.item.setId),
      { id: piece.item.id, inventoryId: null },
    ),
  })),
);

function resolveSetConstraint(): OptimizerSetConstraint {
  if (setMode.value === 'set4' && set4Id.value) return { mode: 'set4', setId: set4Id.value };
  if (setMode.value === 'set22' && set2a.value && set2b.value) {
    return { mode: 'set22', pairs: [[set2a.value, set2b.value]] };
  }
  return { mode: 'any' };
}

function parseStatConstraints(): OptimizerStatConstraints | undefined {
  const next: OptimizerStatConstraints = {};
  let hasAny = false;
  const er = Number(minEnergyRechargePct.value.trim());
  if (minEnergyRechargePct.value.trim() && Number.isFinite(er) && er > 0) {
    next.minEnergyRecharge = er * 0.01;
    hasAny = true;
  }
  const cr = Number(minCritRatePct.value.trim());
  if (minCritRatePct.value.trim() && Number.isFinite(cr) && cr > 0) {
    next.minCritRate = cr * 0.01;
    hasAny = true;
  }
  return hasAny ? next : undefined;
}

function triggerRun() {
  if (!props.canRun) return;
  const setConstraint = resolveSetConstraint();
  if (mode.value === 'budget-optimal') {
    const pickedMains: Partial<Record<VariableMainSlot, StatKey>> = {};
    for (const slot of ['sands', 'goblet', 'circlet'] as const) {
      if (mainStats[slot]) pickedMains[slot] = mainStats[slot] as StatKey;
    }
    const statConstraints = parseStatConstraints();
    emit('run', {
      mode: 'budget-optimal',
      setConstraint,
      totalEffectiveRolls: totalEffectiveRolls.value,
      rollTierPolicy: rollTierPolicy.value,
      initialLines: initialLines.value,
      ...(Object.keys(pickedMains).length ? { mainStats: pickedMains } : {}),
      ...(statConstraints ? { statConstraints } : {}),
    });
    return;
  }

  if (mode.value === 'farming-quantile') {
    emit('run', {
      mode: 'farming-quantile',
      setConstraint,
      targetRuns: targetRuns.value,
      targetQuantile: targetQuantile.value,
    });
    return;
  }

  emit('run', {
    mode: 'random-sample',
    setConstraint,
    sampleSource: sampleSource.value,
    sampleSlot: sampleSlot.value,
    ...(sampleSlot.value !== 'all' ? { sampleCount: sampleCount.value } : {}),
    ...(showElixirCraftInputs.value
      ? {
          elixirMainStat: elixirMainStat.value,
          elixirSubstats: [elixirSubstatA.value, elixirSubstatB.value] as const,
        }
      : {}),
  });
}

const hasFullFiveSlots = computed(() =>
  Boolean(props.result && props.result.pieces.length === 5 && new Set(props.result.pieces.map(piece => piece.item.slot)).size === 5),
);
</script>

<template>
  <section class="ui-panel-section projection-panel" aria-label="圣遗物生成">
    <header class="ui-panel-head">
      <div class="ui-panel-title-group">
        <h2>圣遗物生成</h2>
        <span v-if="baseDamage !== null" class="ui-meta-pill" :title="`当前基准精确值：${formatExactInteger(baseDamage)}`">
          当前基准 {{ formatExpected(baseDamage) }}
        </span>
      </div>
      <div class="ui-panel-controls">
        <button
          v-if="result && !running"
          type="button"
          class="ui-action soft"
          data-accent="hydro"
          data-size="md"
          title="清除当前生成的圣遗物预览结果"
          @click="emit('clear')"
        >清空结果</button>
        <button
          v-if="running"
          type="button"
          class="ui-action"
          data-accent="pyro"
          title="中止当前的圣遗物生成计算"
          @click="emit('cancel')"
        >停止计算</button>
        <button
          v-else
          type="button"
          class="ui-action"
          data-accent="anemo"
          title="按当前设定的模式、套装和词条规则生成圣遗物并试算伤害"
          :disabled="!canRun"
          @click="triggerRun"
        >生成圣遗物</button>
      </div>
    </header>

    <ProjectionProgressBanner
      v-if="running"
      :progress="progress"
      :phase-label="progressPhaseLabel"
      variant="banner"
      label="生成计算进度"
    />

    <div class="ui-section-stack">
      <section class="config-card" aria-label="生成模式与套装">
        <div class="config-row-split">
          <div class="ui-field-group">
            <span class="ui-field-label" title="选择按词条预算寻优、按刷本运气水平模拟，或按游戏内掉率随机抽样">生成模式</span>
            <ChoiceGroup
              joined
              small
              tone="primary"
              label="圣遗物生成模式"
              :model-value="mode"
              :options="modeOptions"
              @update:model-value="mode = $event as GeneratorMode"
            />
          </div>

          <div class="ui-field-group">
            <span class="ui-field-label" title="限制生成圣遗物需要满足的套装效果（4件套、2+2或不限套装）">套装约束</span>
            <ChoiceGroup
              joined
              small
              tone="info"
              label="套装约束"
              :model-value="setMode"
              :options="setModeOptions"
              @update:model-value="setMode = $event as SetConstraintMode"
            />
          </div>
        </div>

        <div v-if="setMode === 'set4'" class="set-picker-row">
          <SingleSelectPicker
            :model-value="set4Id"
            :options="fiveStarSetOptions"
            label="选择 4 件套套装"
            image-kind="artifacts"
            @update:model-value="set4Id = $event"
          />
        </div>
        <div v-else-if="setMode === 'set22'" class="set22-picker-row">
          <SingleSelectPicker
            :model-value="set2a"
            :options="fiveStarSetOptions"
            label="选择第一组 2 件套"
            image-kind="artifacts"
            @update:model-value="set2a = $event"
          />
          <span class="join-tag">2件 +</span>
          <SingleSelectPicker
            :model-value="set2b"
            :options="fiveStarSetOptions"
            label="选择第二组 2 件套"
            image-kind="artifacts"
            @update:model-value="set2b = $event"
          />
          <span class="join-tag">2件</span>
        </div>
      </section>

      <section v-if="mode === 'budget-optimal'" class="config-card" aria-label="标准词条预算参数">
        <div class="config-row-split">
          <div class="ui-field-group">
            <span class="ui-field-label" title="五件圣遗物合计的有效副词条总次数（含初始词条与强化命中），系统会自动分配到最优属性">总有效词条数</span>
            <div class="ui-control-row">
              <ChoiceGroup
                joined
                small
                tone="primary"
                label="常用词条预算预设"
                :model-value="totalEffectiveRolls"
                :options="budgetPresets"
                @update:model-value="totalEffectiveRolls = Number($event)"
              />
              <NumberStepper
                class="compact-stepper"
                :model-value="totalEffectiveRolls"
                :minimum="5"
                :maximum="maxBudgetRolls"
                :step="1"
                label="总有效词条数"
                @update:model-value="totalEffectiveRolls = $event"
              />
            </div>
          </div>

          <div class="ui-field-group">
            <span class="ui-field-label" title="单次副词条的数值档位，游戏内每次强化会在 0.7 / 0.8 / 0.9 / 1.0 四档中随机">词条档位</span>
            <ChoiceGroup
              joined
              small
              tone="info"
              label="副词条档位"
              :model-value="rollTierPolicy"
              :options="rollTierOptions"
              @update:model-value="rollTierPolicy = $event as GeneratorRollTierPolicy"
            />
          </div>

          <div class="ui-field-group">
            <span class="ui-field-label" title="初始 4 词条的圣遗物满级共 9 次词条（满套上限 45 条），初始 3 词条共 8 次（满套上限 40 条）">初始词条数</span>
            <ChoiceGroup
              joined
              small
              tone="special"
              label="初始词条数"
              :model-value="initialLines"
              :options="initialLinesOptions"
              @update:model-value="initialLines = Number($event) as 3 | 4"
            />
          </div>
        </div>

        <div class="mainstat-and-bounds-grid">
          <div
            v-for="slotKey in (['sands', 'goblet', 'circlet'] as const)"
            :key="slotKey"
            class="ui-field-group"
          >
            <span class="ui-field-label" title="留空由系统自动挑选伤害最高的主词条，也可手动锁定主词条">{{ variableSlotLabels[slotKey] }}</span>
            <SingleSelectPicker
              :model-value="mainStats[slotKey]"
              :options="mainStatChoicesBySlot[slotKey]"
              :label="variableSlotLabels[slotKey]"
              allow-empty
              empty-label="自动最优"
              @update:model-value="mainStats[slotKey] = $event as StatKey"
              @clear="mainStats[slotKey] = ''"
            >
              <template #selected-icon="{ option }">
                <StatLabel v-if="option" :stat="option.id as StatKey" icon-only :size="18" />
              </template>
              <template #option-icon="{ option }">
                <StatLabel :stat="option.id as StatKey" icon-only :size="18" />
              </template>
            </SingleSelectPicker>
          </div>

          <label class="ui-field-group" title="面板下限：要求生成配装后的角色元素充能效率不低于此百分比，留空表示不限制">
            <span class="ui-field-label">面板下限：充能%</span>
            <span class="percent-input ui-control">
              <input
                :value="minEnergyRechargePct"
                type="number"
                min="0"
                step="any"
                placeholder="不限"
                autocomplete="off"
                aria-label="最低元素充能效率百分比"
                @input="minEnergyRechargePct = readInputValue($event)"
              >
              <b aria-hidden="true">%</b>
            </span>
          </label>

          <label class="ui-field-group" title="面板下限：要求生成配装后的角色暴击率不低于此百分比，留空表示不限制">
            <span class="ui-field-label">面板下限：暴击%</span>
            <span class="percent-input ui-control">
              <input
                :value="minCritRatePct"
                type="number"
                min="0"
                step="any"
                placeholder="不限"
                autocomplete="off"
                aria-label="最低暴击率百分比"
                @input="minCritRatePct = readInputValue($event)"
              >
              <b aria-hidden="true">%</b>
            </span>
          </label>
        </div>
      </section>

      <section v-else-if="mode === 'farming-quantile'" class="config-card" aria-label="等价刷本水平参数">
        <div class="config-row-split">
          <div class="ui-field-group">
            <span class="ui-field-label" title="按每次消耗 20 原粹树脂计算，刷取指定次数秘境副本后的等效积累水平">等价刷本次数</span>
            <div class="ui-control-row">
              <ChoiceGroup
                joined
                small
                tone="primary"
                label="刷本次数预设"
                :model-value="targetRuns"
                :options="runsPresets"
                @update:model-value="targetRuns = Number($event)"
              />
              <NumberStepper
                class="compact-stepper"
                :model-value="targetRuns"
                :minimum="1"
                :maximum="2000"
                :step="10"
                label="等价刷本次数"
                @update:model-value="targetRuns = $event"
              />
            </div>
          </div>

          <div class="ui-field-group">
            <span class="ui-field-label" title="在同等刷本次数下对应的运气高低，从偏非到欧皇依次提升">目标运气水平</span>
            <ChoiceGroup
              joined
              small
              tone="info"
              label="目标运气水平"
              :model-value="targetQuantile"
              :options="quantileOptions"
              @update:model-value="targetQuantile = Number($event)"
            />
          </div>
        </div>
      </section>

      <section v-else class="config-card" aria-label="随机掉落抽样参数">
        <div class="config-row-split">
          <div class="ui-field-group">
            <span class="ui-field-label" title="不同获取途径的初始四词条概率与保底机制不同">获取来源</span>
            <ChoiceGroup
              joined
              small
              tone="primary"
              label="抽样来源"
              :model-value="sampleSource"
              :options="sampleSourceOptions"
              @update:model-value="sampleSource = $event as 'domain' | 'strongbox' | 'elixir'"
            />
          </div>

          <div class="ui-field-group slot-select-field">
            <span class="ui-field-label" title="可一次性抽样整套 5 个部位，或单独抽取指定部位多件查看结果">抽样部位</span>
            <SingleSelectPicker
              :model-value="sampleSlot"
              :options="sampleSlotOptions"
              label="抽样部位"
              @update:model-value="sampleSlot = $event as ArtifactSlot | 'all'"
            >
              <template #selected-icon="{ option }">
                <GameIcon v-if="option && option.icon" kind="artifactSlots" :id="option.icon" :size="18" />
              </template>
              <template #option-icon="{ option }">
                <GameIcon v-if="option.icon" kind="artifactSlots" :id="option.icon" :size="18" />
              </template>
            </SingleSelectPicker>
          </div>

          <div v-if="sampleSlot !== 'all'" class="ui-field-group">
            <span class="ui-field-label" title="单次模拟抽取指定部位的件数（1 至 10 件）">抽样数量</span>
            <NumberStepper
              class="compact-stepper"
              :model-value="sampleCount"
              :minimum="1"
              :maximum="10"
              :step="1"
              label="抽样数量"
              @update:model-value="sampleCount = $event"
            />
          </div>
        </div>

        <div v-if="showElixirCraftInputs" class="elixir-sample-row">
          <div class="ui-field-group">
            <span class="ui-field-label" title="使用祝圣之霜定向合成时指定的主词条">祝圣之霜主词条</span>
            <SingleSelectPicker
              :model-value="elixirMainStat"
              :options="elixirMainStatChoices"
              label="祝圣之霜主词条"
              @update:model-value="elixirMainStat = $event as StatKey"
            >
              <template #selected-icon="{ option }">
                <StatLabel v-if="option" :stat="option.id as StatKey" icon-only :size="18" />
              </template>
              <template #option-icon="{ option }">
                <StatLabel :stat="option.id as StatKey" icon-only :size="18" />
              </template>
            </SingleSelectPicker>
          </div>

          <div class="ui-field-group">
            <span class="ui-field-label" title="定向合成时自选的第一条副词条（与第二条合计保底命中 2 次）">自选副词条 1</span>
            <SingleSelectPicker
              :model-value="elixirSubstatA"
              :options="elixirSubstatAChoices"
              label="自选副词条 1"
              @update:model-value="elixirSubstatA = $event as SubstatStatKey"
            >
              <template #selected-icon="{ option }">
                <StatLabel v-if="option" :stat="option.id as StatKey" icon-only :size="18" />
              </template>
              <template #option-icon="{ option }">
                <StatLabel :stat="option.id as StatKey" icon-only :size="18" />
              </template>
            </SingleSelectPicker>
          </div>

          <div class="ui-field-group">
            <span class="ui-field-label" title="定向合成时自选的第二条副词条（与第一条合计保底命中 2 次）">自选副词条 2</span>
            <SingleSelectPicker
              :model-value="elixirSubstatB"
              :options="elixirSubstatBChoices"
              label="自选副词条 2"
              @update:model-value="elixirSubstatB = $event as SubstatStatKey"
            >
              <template #selected-icon="{ option }">
                <StatLabel v-if="option" :stat="option.id as StatKey" icon-only :size="18" />
              </template>
              <template #option-icon="{ option }">
                <StatLabel :stat="option.id as StatKey" icon-only :size="18" />
              </template>
            </SingleSelectPicker>
          </div>
        </div>
      </section>
    </div>

    <section v-if="result" class="ui-section-stack" aria-label="生成结果">
      <header class="result-summary-bar">
        <div class="summary-metrics">
          <div class="summary-metric" title="穿戴这套生成圣遗物后的期望伤害以及相对当前基准的提升幅度">
            <span class="metric-label">生成后期望伤害</span>
            <strong class="metric-value" data-testid="projection-generated-damage">
              {{ result.generatedDamage !== null ? formatExpected(result.generatedDamage) : '—' }}
              <span
                v-if="result.damageGainRatio !== null"
                :class="result.damageGainRatio >= 0 ? 'is-positive' : 'is-negative'"
              >{{ formatSignedGainPct(result.damageGainRatio) }}</span>
            </strong>
          </div>
          <div class="summary-metric" title="所生成圣遗物中全部有效副词条的合计次数">
            <span class="metric-label">总有效词条数</span>
            <strong class="metric-value">{{ result.totalEffectiveRolls }} 条</strong>
          </div>
          <div class="summary-metric" title="检查生成的配装是否满足设定的充能效率与暴击率下限要求">
            <span class="metric-label">面板下限</span>
            <span
              class="ui-tone-chip"
              :data-tone="result.constraintsSatisfied ? 'anemo' : 'geo'"
            >{{ result.constraintsSatisfied ? '已达标' : '部分未达标' }}</span>
          </div>
        </div>

        <div class="ui-panel-controls">
          <button
            type="button"
            class="ui-action soft"
            data-accent="anemo"
            data-size="md"
            title="将生成的 5 件圣遗物直接应用到当前伤害计算器配置中进行对比"
            :disabled="!canApplyToCalculator || !hasFullFiveSlots"
            @click="emit('apply-to-calculator', result)"
          >应用到计算器</button>
          <button
            type="button"
            class="ui-action soft"
            data-accent="hydro"
            data-size="md"
            title="将生成的 5 件圣遗物保存为一条可复用的圣遗物组合方案"
            :disabled="!hasFullFiveSlots"
            @click="emit('save-combination', result)"
          >存为圣遗物组合</button>
          <button
            type="button"
            class="ui-action soft"
            data-accent="electro"
            data-size="md"
            title="将当前生成的圣遗物写入账号圣遗物库中"
            :disabled="result.pieces.length === 0"
            @click="emit('import-to-inventory', result)"
          >加入圣遗物库</button>
        </div>
      </header>

      <ul class="ui-plain-list pieces-grid" aria-label="生成的圣遗物列表">
        <li
          v-for="entry in displayPieces"
          :key="entry.id"
          class="artifact-item-card piece-card"
          :data-rarity="entry.artifact.real?.rarity ?? 5"
          data-density="relaxed"
          data-testid="projection-piece-card"
        >
          <ArtifactSummary :item="entry.artifact" variant="relaxed" hide-wearers :favorite="0">
            <template #footer>
              <div class="piece-card-foot" title="该件圣遗物的有效副词条总次数（含初始与强化命中）">
                <span>有效词条</span>
                <strong>{{ entry.effectiveRolls }} 条</strong>
              </div>
            </template>
          </ArtifactSummary>
        </li>
      </ul>
    </section>
  </section>
</template>
