<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { ArtifactSlot, DustPairOptionResult, ElixirOptionResult } from '@leyline/engine';
import type { StatKey, SubstatStatKey } from '@leyline/schema';
import { accountSlotLabels, type AccountArtifact } from '../../domain/account/account';
import { formatGameStat } from '../../domain/account/account-presentation';
import { formatExpected } from '../../domain/calculator';
import type {
  DustGuaranteeTier,
  DustInventoryRankResult,
  DustRankTaskPayload,
  DustRerollResult,
  DustSingleTaskPayload,
  ElixirAnalysisResult,
  ElixirTaskPayload,
  OptimizerSetConstraint,
  ProjectionProgressPayload,
  ProjectionRerollSubtab,
  UpgradeDecisionResult,
  UpgradeDecisionTaskPayload,
} from '../../domain/projection/types';
import { formatExactInteger, formatSharePct } from '../charts/echarts-theme';
import EChartCanvas from '../charts/EChartCanvas.vue';
import ChoiceGroup from '../ui/ChoiceGroup.vue';
import GameIcon from '../ui/GameIcon.vue';
import SingleSelectPicker from '../ui/SingleSelectPicker.vue';
import StatLabel from '../ui/StatLabel.vue';
import {
  PROJECTION_SLOT_ORDER,
  buildGainHistogramOption,
  formatCompactExp,
  formatProjectionSlot,
  formatProjectionStat,
  formatSignedDamage,
  formatSignedGainPct,
} from './projection-charts';

interface SetEntry {
  id: string;
  name: string;
  rarities: number[];
}

const props = defineProps<{
  sets: readonly SetEntry[];
  defaultSetId: string;
  baseDamage: number | null;
  running: boolean;
  progress: ProjectionProgressPayload | null;
  canRun: boolean;
  equippedArtifacts: readonly AccountArtifact[];
  inventoryArtifacts: readonly AccountArtifact[];
  dustSingleResult: DustRerollResult | null;
  dustRankResult: DustInventoryRankResult | null;
  elixirResult: ElixirAnalysisResult | null;
  upgradeResult: UpgradeDecisionResult | null;
}>();

const emit = defineEmits<{
  'run-dust-single': [options: Omit<DustSingleTaskPayload, 'subkind' | 'document' | 'target' | 'actorId' | 'candidateSets'>];
  'run-dust-rank': [options: Omit<DustRankTaskPayload, 'subkind' | 'document' | 'target' | 'actorId' | 'candidateSets' | 'inventory'>];
  'run-elixir': [options: Omit<ElixirTaskPayload, 'subkind' | 'document' | 'target' | 'actorId' | 'candidateSets'>];
  'run-upgrade': [options: Omit<UpgradeDecisionTaskPayload, 'subkind' | 'document' | 'target' | 'actorId' | 'candidateSets'>];
  cancel: [];
}>();

const SHORT_STAT_LABELS: Readonly<Record<StatKey, string>> = {
  hp: '生命',
  hpPercent: '生命%',
  attack: '攻击',
  attackPercent: '攻击%',
  defense: '防御',
  defensePercent: '防御%',
  critRate: '暴击',
  critDamage: '暴伤',
  energyRecharge: '充能',
  elementalMastery: '精通',
  physicalBonus: '物理伤',
  anemoBonus: '风伤',
  geoBonus: '岩伤',
  electroBonus: '雷伤',
  hydroBonus: '水伤',
  pyroBonus: '火伤',
  cryoBonus: '冰伤',
  dendroBonus: '草伤',
  healingBonus: '治疗',
};

const subtabOptions = [
  { value: 'dust', label: '启圣之尘' },
  { value: 'elixir', label: '祝圣之霜' },
  { value: 'upgrade', label: '胚子强化' },
];

const dustModeOptions = [
  { value: 'single', label: '单件精算' },
  { value: 'rank', label: '全库洗练排行' },
];

const guaranteeOptions = [
  { value: 2, label: '普通保底 2次' },
  { value: 3, label: '高阶保底 3次' },
  { value: 4, label: '终阶保底 4次' },
];

const initialLinesOptions = [
  { value: 'auto', label: '自动推算' },
  { value: 3, label: '初始 3 词条' },
  { value: 4, label: '初始 4 词条' },
];

const rankSetConstraintOptions = [
  { value: 'keep', label: '保持当前套装' },
  { value: 'any', label: '不限套装' },
];

const rankTopNOptions = [
  { value: 10, label: 'Top 10' },
  { value: 20, label: 'Top 20' },
];

const upgradeSlotOptions = [
  { value: 'all', label: '全部' },
  ...PROJECTION_SLOT_ORDER.map(slot => ({ value: slot, label: formatProjectionSlot(slot) })),
];

const upgradeTargetOptions = [
  { value: 0, label: '超过当前穿戴件' },
  { value: 0.02, label: '+2%' },
  { value: 0.05, label: '+5%' },
];

const activeSubtab = ref<ProjectionRerollSubtab>('dust');
const dustMode = ref<'single' | 'rank'>('single');
const guaranteeTier = ref<DustGuaranteeTier>(2);
const initialLinesChoice = ref<'auto' | 3 | 4>('auto');
const selectedDustArtifactId = ref('');
const selectedDustPairKey = ref('');

const rankSetMode = ref<'keep' | 'any'>('keep');
const rankTopN = ref<10 | 20>(10);

const elixirSetId = ref('');
const selectedElixirIndex = ref(0);

const upgradeSlotFilter = ref<ArtifactSlot | 'all'>('all');
const selectedUpgradeArtifactId = ref('');
const upgradeTargetRatio = ref<0 | 0.02 | 0.05>(0);

const setNameMap = computed(() => {
  const map = new Map<string, string>();
  for (const item of props.sets) {
    map.set(item.id, item.name);
  }
  return map;
});

function resolveSetName(item: AccountArtifact): string {
  const setId = item.real?.setId;
  if (setId && setNameMap.value.has(setId)) {
    return setNameMap.value.get(setId)!;
  }
  const base = item.name.replace(/\s*\u00b7\s*/g, ' ').trim();
  const suffix = accountSlotLabels[item.slot];
  if (base.endsWith(suffix)) {
    return base.slice(0, base.length - suffix.length).trim() || setId || base;
  }
  return item.mona?.sourceSetName || setId || '未知套装';
}

function shortStat(stat: StatKey): string {
  return SHORT_STAT_LABELS[stat] ?? formatProjectionStat(stat);
}

function pairKey(pair: readonly [SubstatStatKey, SubstatStatKey]): string {
  return `${pair[0]}:${pair[1]}`;
}

function formatPairText(pair: readonly [SubstatStatKey, SubstatStatKey]): string {
  return `${shortStat(pair[0])} / ${shortStat(pair[1])}`;
}

function isEligibleDustArtifact(item: AccountArtifact): boolean {
  return Boolean(
    item.real
    && !item.mona?.setIdentityPending
    && item.real.rarity === 5
    && item.real.level >= 20
    && item.real.substats.length === 4,
  );
}

function isEligibleUpgradeArtifact(item: AccountArtifact): boolean {
  return Boolean(
    item.real
    && !item.mona?.setIdentityPending
    && item.real.rarity === 5
    && item.real.level < 20,
  );
}

const equippedIdSet = computed(() => new Set(props.equippedArtifacts.map(item => item.id)));

const dustCandidateItems = computed<AccountArtifact[]>(() => {
  const seen = new Set<string>();
  const list: AccountArtifact[] = [];
  const equippedSorted = [...props.equippedArtifacts].sort(
    (a, b) => PROJECTION_SLOT_ORDER.indexOf(a.slot) - PROJECTION_SLOT_ORDER.indexOf(b.slot),
  );
  for (const item of equippedSorted) {
    if (!isEligibleDustArtifact(item) || seen.has(item.id)) continue;
    seen.add(item.id);
    list.push(item);
  }
  for (const item of props.inventoryArtifacts) {
    if (!isEligibleDustArtifact(item) || seen.has(item.id)) continue;
    seen.add(item.id);
    list.push(item);
  }
  return list;
});

const dustPickerOptions = computed(() =>
  dustCandidateItems.value.map(item => {
    const equippedTag = equippedIdSet.value.has(item.id) ? '[已穿戴] ' : '';
    const slotName = formatProjectionSlot(item.slot);
    const setName = resolveSetName(item);
    const mainName = shortStat(item.real!.mainStat);
    const subText = item.real!.substats.map(sub => shortStat(sub.stat)).join('/');
    return {
      id: item.id,
      name: `${equippedTag}${slotName} ${setName} ${mainName} (${subText})`,
      icon: item.real ? `${item.real.setId}-${item.slot}` : undefined,
    };
  }),
);

const selectedDustArtifact = computed<AccountArtifact | undefined>(() =>
  dustCandidateItems.value.find(item => item.id === selectedDustArtifactId.value),
);

watch(
  dustCandidateItems,
  items => {
    if (!items.length) {
      selectedDustArtifactId.value = '';
      return;
    }
    if (!items.some(item => item.id === selectedDustArtifactId.value)) {
      selectedDustArtifactId.value = items[0].id;
    }
  },
  { immediate: true },
);

watch(
  () => props.dustSingleResult,
  res => {
    selectedDustPairKey.value = res ? pairKey(res.bestOption.selectedStats) : '';
  },
  { immediate: true },
);

const selectedDustOption = computed<DustPairOptionResult | null>(() => {
  const res = props.dustSingleResult;
  if (!res) return null;
  return res.allOptions.find(opt => pairKey(opt.selectedStats) === selectedDustPairKey.value) ?? res.bestOption;
});

const dustHistogramOption = computed(() => {
  const res = props.dustSingleResult;
  const opt = selectedDustOption.value;
  if (!res || !opt) return null;
  return buildGainHistogramOption(opt.gainHistogram, res.baseDamage, 'hydro');
});

const fiveStarSetOptions = computed(() => {
  const filtered = props.sets.filter(item => item.rarities.includes(5));
  const source = filtered.length ? filtered : props.sets;
  return source.map(item => ({ id: item.id, name: item.name, icon: item.id }));
});

watch(
  [() => props.defaultSetId, fiveStarSetOptions],
  ([defaultId, options]) => {
    if (!options.length) {
      elixirSetId.value = '';
      return;
    }
    if (!elixirSetId.value || !options.some(opt => opt.id === elixirSetId.value)) {
      const preferred = options.find(opt => opt.id === defaultId);
      elixirSetId.value = preferred ? preferred.id : options[0].id;
    }
  },
  { immediate: true },
);

watch(
  () => props.elixirResult,
  () => {
    selectedElixirIndex.value = 0;
  },
);

const selectedElixirEntry = computed<ElixirOptionResult | null>(() => {
  const entries = props.elixirResult?.entries ?? [];
  if (!entries.length) return null;
  return entries[selectedElixirIndex.value] ?? entries[0];
});

const elixirHistogramOption = computed(() => {
  const res = props.elixirResult;
  const entry = selectedElixirEntry.value;
  if (!res || !entry) return null;
  return buildGainHistogramOption(entry.gainHistogram, res.baseDamage, 'electro');
});

const allUpgradeCandidates = computed(() =>
  props.inventoryArtifacts.filter(isEligibleUpgradeArtifact),
);

const filteredUpgradeCandidates = computed(() => {
  if (upgradeSlotFilter.value === 'all') return allUpgradeCandidates.value;
  return allUpgradeCandidates.value.filter(item => item.slot === upgradeSlotFilter.value);
});

const upgradePickerOptions = computed(() =>
  filteredUpgradeCandidates.value.map(item => {
    const lvl = item.real!.level;
    const slotName = formatProjectionSlot(item.slot);
    const setName = resolveSetName(item);
    const mainName = shortStat(item.real!.mainStat);
    const subText = item.real!.substats.map(sub => shortStat(sub.stat)).join('/');
    return {
      id: item.id,
      name: `+${lvl} ${slotName} ${setName} ${mainName} (${subText})`,
      icon: item.real ? `${item.real.setId}-${item.slot}` : undefined,
    };
  }),
);

const selectedUpgradeArtifact = computed<AccountArtifact | undefined>(() =>
  filteredUpgradeCandidates.value.find(item => item.id === selectedUpgradeArtifactId.value),
);

watch(
  filteredUpgradeCandidates,
  items => {
    if (!items.length) {
      selectedUpgradeArtifactId.value = '';
      return;
    }
    if (!items.some(item => item.id === selectedUpgradeArtifactId.value)) {
      selectedUpgradeArtifactId.value = items[0].id;
    }
  },
  { immediate: true },
);

const upgradeHistogramOption = computed(() => {
  const res = props.upgradeResult;
  if (!res) return null;
  return buildGainHistogramOption(res.gainHistogram, res.baseDamage, 'geo');
});

const upgradeRecommendationMeta = computed(() => {
  const rec = props.upgradeResult?.recommendation;
  if (rec === 'continue') return { label: '继续强化', tone: 'anemo' };
  if (rec === 'gamble-next') return { label: '赌下一跳', tone: 'geo' };
  return { label: '建议止损', tone: 'pyro' };
});

const progressPercent = computed(() => {
  const ratio = props.progress?.ratio ?? 0;
  if (!Number.isFinite(ratio)) return 0;
  return Math.max(0, Math.min(100, Math.round(ratio * 100)));
});

const progressPhaseLabel = computed(() => {
  const phase = props.progress?.phase;
  if (phase === 'scan') return '初筛扫描';
  if (phase === 'refine') return '精确重算';
  if (phase === 'completed') return '整理结果';
  return '推演计算中';
});

function inferEquippedSetConstraint(): OptimizerSetConstraint {
  if (rankSetMode.value === 'any') return { mode: 'any' };
  const counts = new Map<string, number>();
  for (const item of props.equippedArtifacts) {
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

function runDustSingle() {
  const targetArtifact = selectedDustArtifact.value;
  if (!props.canRun || !targetArtifact) return;
  emit('run-dust-single', {
    targetArtifact,
    guaranteeTier: guaranteeTier.value,
    ...(initialLinesChoice.value === 'auto' ? {} : { initialLinesOverride: initialLinesChoice.value }),
    tierPrecision: 'exact',
  });
}

function runDustRank() {
  if (!props.canRun) return;
  emit('run-dust-rank', {
    guaranteeTier: guaranteeTier.value,
    setConstraint: inferEquippedSetConstraint(),
    topN: rankTopN.value,
  });
}

function jumpToDustSingle(pieceId: string) {
  const target = dustCandidateItems.value.find(item => item.id === pieceId);
  if (!target) return;
  selectedDustArtifactId.value = target.id;
  dustMode.value = 'single';
  if (props.canRun && !props.running) {
    emit('run-dust-single', {
      targetArtifact: target,
      guaranteeTier: guaranteeTier.value,
      ...(initialLinesChoice.value === 'auto' ? {} : { initialLinesOverride: initialLinesChoice.value }),
      tierPrecision: 'exact',
    });
  }
}

function runElixir() {
  if (!props.canRun || !elixirSetId.value) return;
  emit('run-elixir', {
    targetSetId: elixirSetId.value,
  });
}

function runUpgrade() {
  const candidateArtifact = selectedUpgradeArtifact.value;
  if (!props.canRun || !candidateArtifact) return;
  emit('run-upgrade', {
    candidateArtifact,
    ...(upgradeTargetRatio.value > 0 ? { targetGainRatio: upgradeTargetRatio.value } : {}),
  });
}

function exactDamageTitle(value: number): string {
  return `当前基准精确值：${formatExactInteger(value)}`;
}

function handleRowKeydown(event: KeyboardEvent, action: () => void) {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    action();
  }
}
</script>

<template>
  <section class="library-section reroll-panel" aria-label="重塑与强化">
    <header class="panel-head">
      <div class="panel-title-group">
        <h2>重塑与强化</h2>
        <span v-if="baseDamage !== null" class="baseline-badge" :title="exactDamageTitle(baseDamage)">
          当前基准 {{ formatExpected(baseDamage) }}
        </span>
      </div>
      <ChoiceGroup
        joined
        small
        tone="anemo"
        label="重塑与强化子页"
        :model-value="activeSubtab"
        :options="subtabOptions"
        @update:model-value="activeSubtab = $event as ProjectionRerollSubtab"
      />
    </header>

    <section v-if="running" class="progress-banner" aria-label="推演计算进度">
      <div class="progress-head">
        <span class="progress-phase" role="status">{{ progressPhaseLabel }}</span>
        <span class="progress-count">
          <template v-if="progress && progress.total > 0">{{ progress.completed }} / {{ progress.total }} </template>
          <strong>{{ progressPercent }}%</strong>
        </span>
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

    <template v-if="activeSubtab === 'dust'">
      <section class="config-block" aria-label="启圣之尘配置">
        <div class="config-row-split">
          <div class="field-group">
            <span class="field-label">分析模式</span>
            <ChoiceGroup
              joined
              small
              tone="hydro"
              label="启圣之尘分析模式"
              :model-value="dustMode"
              :options="dustModeOptions"
              @update:model-value="dustMode = $event as 'single' | 'rank'"
            />
          </div>
          <div class="field-group">
            <span class="field-label">保底档位</span>
            <ChoiceGroup
              joined
              small
              tone="anemo"
              label="启圣之尘保底档位"
              :model-value="guaranteeTier"
              :options="guaranteeOptions"
              @update:model-value="guaranteeTier = Number($event) as DustGuaranteeTier"
            />
          </div>
        </div>

        <template v-if="dustMode === 'single'">
          <div class="single-artifact-row">
            <div class="field-group grow-field">
              <span class="field-label">目标圣遗物（+20 五星）</span>
              <SingleSelectPicker
                v-if="dustPickerOptions.length"
                :model-value="selectedDustArtifactId"
                :options="dustPickerOptions"
                label="选择重塑目标圣遗物"
                image-kind="artifacts"
                @update:model-value="selectedDustArtifactId = $event"
              />
              <div v-else class="empty-inline-hint">暂无可用的满级五星圣遗物</div>
            </div>

            <div class="field-group">
              <span class="field-label">初始词条数</span>
              <ChoiceGroup
                joined
                small
                tone="electro"
                label="初始词条数判定"
                :model-value="initialLinesChoice"
                :options="initialLinesOptions"
                @update:model-value="initialLinesChoice = ($event === 'auto' ? 'auto' : Number($event) as 3 | 4)"
              />
            </div>

            <div class="action-cell">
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
                :disabled="!canRun || !selectedDustArtifact"
                @click="runDustSingle"
              >计算重塑收益</button>
            </div>
          </div>

          <div v-if="selectedDustArtifact?.real" class="artifact-preview-strip">
            <GameIcon
              kind="artifacts"
              :id="`${selectedDustArtifact.real.setId}-${selectedDustArtifact.slot}`"
              :size="32"
            />
            <span class="preview-main">
              <StatLabel :stat="selectedDustArtifact.real.mainStat" short />
            </span>
            <ul class="preview-subs">
              <li v-for="sub in selectedDustArtifact.real.substats" :key="sub.stat" class="preview-sub-chip">
                <StatLabel :stat="sub.stat" short />
                <span>{{ formatGameStat(sub.stat, sub.value, false) }}</span>
              </li>
            </ul>
          </div>
        </template>

        <template v-else>
          <div class="rank-controls-row">
            <div class="field-group">
              <span class="field-label">套装约束</span>
              <ChoiceGroup
                joined
                small
                tone="anemo"
                label="全库扫描套装约束"
                :model-value="rankSetMode"
                :options="rankSetConstraintOptions"
                @update:model-value="rankSetMode = $event as 'keep' | 'any'"
              />
            </div>
            <div class="field-group">
              <span class="field-label">展示数量</span>
              <ChoiceGroup
                joined
                small
                tone="hydro"
                label="排行数量上限"
                :model-value="rankTopN"
                :options="rankTopNOptions"
                @update:model-value="rankTopN = Number($event) as 10 | 20"
              />
            </div>
            <div class="action-cell">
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
                :disabled="!canRun"
                @click="runDustRank"
              >扫描全库候选</button>
            </div>
          </div>
        </template>
      </section>

      <template v-if="dustMode === 'single' && dustSingleResult">
        <div class="result-section">
          <div class="result-subhead">
            <h3>重塑收益精算结果</h3>
            <span class="meta-pill">
              初始 4 词条概率 {{ formatSharePct(dustSingleResult.initialFourLineProbability, 0) }}
            </span>
          </div>

          <dl class="kpi-grid">
            <div class="kpi-card is-anemo">
              <dt>最优自选 2 词条</dt>
              <dd>{{ formatPairText(dustSingleResult.bestOption.selectedStats) }}</dd>
            </div>
            <div class="kpi-card">
              <dt>消耗尘数</dt>
              <dd>{{ dustSingleResult.dustCost }} 尘</dd>
            </div>
            <div class="kpi-card is-hydro">
              <dt>期望提升</dt>
              <dd>
                {{ formatSignedDamage(dustSingleResult.bestOption.expectedGain) }}
                ({{ formatSignedGainPct(dustSingleResult.bestOption.expectedGainRatio) }})
              </dd>
            </div>
            <div class="kpi-card">
              <dt>单位尘收益</dt>
              <dd>{{ formatSignedGainPct(dustSingleResult.bestOption.gainRatioPerDust) }} / 尘</dd>
            </div>
            <div class="kpi-card">
              <dt>变强概率</dt>
              <dd>{{ formatSharePct(dustSingleResult.bestOption.improveProbability) }}</dd>
            </div>
            <div class="kpi-card">
              <dt>提升≥2%概率</dt>
              <dd>{{ formatSharePct(dustSingleResult.bestOption.probGainAtLeast2Pct) }}</dd>
            </div>
          </dl>

          <div class="table-wrap">
            <table class="data-table" aria-label="六组自选词条方案对比">
              <thead>
                <tr>
                  <th>自选 2 词条</th>
                  <th class="num">期望提升</th>
                  <th class="num">提升比例</th>
                  <th class="num">单位尘收益</th>
                  <th class="num">变强概率</th>
                  <th class="num">≥2%概率</th>
                  <th class="num">≥5%概率</th>
                  <th class="num">P50 中位</th>
                  <th class="num">P90 高分</th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="opt in dustSingleResult.allOptions"
                  :key="pairKey(opt.selectedStats)"
                  tabindex="0"
                  class="is-clickable"
                  :class="{
                    'is-selected': selectedDustOption && pairKey(opt.selectedStats) === pairKey(selectedDustOption.selectedStats),
                    'is-best': pairKey(opt.selectedStats) === pairKey(dustSingleResult.bestOption.selectedStats),
                  }"
                  :aria-selected="selectedDustOption ? pairKey(opt.selectedStats) === pairKey(selectedDustOption.selectedStats) : false"
                  @click="selectedDustPairKey = pairKey(opt.selectedStats)"
                  @keydown="handleRowKeydown($event, () => { selectedDustPairKey = pairKey(opt.selectedStats); })"
                >
                  <td>
                    <span class="pair-cell">
                      <strong>{{ formatPairText(opt.selectedStats) }}</strong>
                      <span
                        v-if="pairKey(opt.selectedStats) === pairKey(dustSingleResult.bestOption.selectedStats)"
                        class="mini-tag is-anemo"
                      >最优</span>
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
            </table>
          </div>

          <div v-if="dustHistogramOption" class="chart-block">
            <div class="chart-head">
              <h3>收益分布直方图</h3>
              <span v-if="selectedDustOption" class="meta-pill">
                {{ formatPairText(selectedDustOption.selectedStats) }}
              </span>
            </div>
            <EChartCanvas :option="dustHistogramOption" :height="260" label="启圣之尘重塑收益分布" />
          </div>
        </div>
      </template>

      <template v-if="dustMode === 'rank' && dustRankResult">
        <div class="result-section">
          <div class="result-subhead">
            <h3>全库洗练排行（按单位尘收益排序）</h3>
            <span class="meta-pill">已扫描 {{ dustRankResult.scannedCount }} 件</span>
          </div>

          <div v-if="!dustRankResult.entries.length" class="empty-inline-hint">
            当前条件下无符合要求的满级五星圣遗物
          </div>

          <div v-else class="table-wrap">
            <table class="data-table" aria-label="全库启圣之尘洗练排行">
              <thead>
                <tr>
                  <th>部位</th>
                  <th>套装</th>
                  <th>主词条</th>
                  <th>状态</th>
                  <th class="num">消耗尘数</th>
                  <th class="num">初始4条概率</th>
                  <th>推荐自选词条</th>
                  <th class="num">期望提升</th>
                  <th class="num">单位尘收益</th>
                  <th class="num">变强概率</th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="entry in dustRankResult.entries"
                  :key="entry.pieceId"
                  tabindex="0"
                  class="is-clickable"
                  @click="jumpToDustSingle(entry.pieceId)"
                  @keydown="handleRowKeydown($event, () => jumpToDustSingle(entry.pieceId))"
                >
                  <td>{{ formatProjectionSlot(entry.slot) }}</td>
                  <td>{{ setNameMap.get(entry.setId) ?? entry.setId }}</td>
                  <td>{{ shortStat(entry.mainStat) }}</td>
                  <td>
                    <span class="mini-tag" :class="entry.isEquipped ? 'is-anemo' : 'is-neutral'">
                      {{ entry.isEquipped ? '已穿戴' : '库存' }}
                    </span>
                  </td>
                  <td class="num">{{ entry.dustCost }}</td>
                  <td class="num">{{ formatSharePct(entry.initialFourLineProbability, 0) }}</td>
                  <td><strong>{{ formatPairText(entry.bestSelectedStats) }}</strong></td>
                  <td class="num">{{ formatSignedGainPct(entry.expectedGainRatio) }}</td>
                  <td class="num is-accent">{{ formatSignedGainPct(entry.gainRatioPerDust) }}</td>
                  <td class="num">{{ formatSharePct(entry.improveProbability) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </template>
    </template>

    <template v-else-if="activeSubtab === 'elixir'">
      <section class="config-block" aria-label="祝圣之霜配置">
        <div class="single-artifact-row">
          <div class="field-group grow-field">
            <span class="field-label">目标套装</span>
            <SingleSelectPicker
              :model-value="elixirSetId"
              :options="fiveStarSetOptions"
              label="选择祝圣之霜目标套装"
              image-kind="artifacts"
              @update:model-value="elixirSetId = $event"
            />
          </div>
          <div class="action-cell">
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
              :disabled="!canRun || !elixirSetId"
              @click="runElixir"
            >评估各部位收益</button>
          </div>
        </div>
      </section>

      <div v-if="elixirResult" class="result-section">
        <div class="result-subhead">
          <h3>各部位定向合成收益排行</h3>
          <span class="meta-pill">
            {{ setNameMap.get(elixirResult.targetSetId) ?? elixirResult.targetSetId }}
          </span>
        </div>

        <div v-if="!elixirResult.entries.length" class="empty-inline-hint">
          暂无可评估的祝圣之霜部位方案
        </div>

        <template v-else>
          <div class="table-wrap">
            <table class="data-table" aria-label="祝圣之霜各部位收益对比">
              <thead>
                <tr>
                  <th>部位</th>
                  <th>主词条</th>
                  <th>推荐双副词条</th>
                  <th class="num">消耗霜数</th>
                  <th class="num">期望提升</th>
                  <th class="num">单位霜收益</th>
                  <th class="num">变强概率</th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="(entry, index) in elixirResult.entries"
                  :key="`${entry.slot}-${entry.mainStat}`"
                  tabindex="0"
                  class="is-clickable"
                  :class="{ 'is-selected': index === selectedElixirIndex }"
                  :aria-selected="index === selectedElixirIndex"
                  @click="selectedElixirIndex = index"
                  @keydown="handleRowKeydown($event, () => { selectedElixirIndex = index; })"
                >
                  <td>{{ formatProjectionSlot(entry.slot) }}</td>
                  <td>{{ shortStat(entry.mainStat) }}</td>
                  <td><strong>{{ formatPairText(entry.selectedSubstats) }}</strong></td>
                  <td class="num">{{ entry.elixirCost }}</td>
                  <td class="num">
                    {{ formatSignedDamage(entry.expectedGain) }}
                    ({{ formatSignedGainPct(entry.expectedGainRatio) }})
                  </td>
                  <td class="num is-accent">{{ formatSignedGainPct(entry.gainRatioPerElixir) }}</td>
                  <td class="num">{{ formatSharePct(entry.improveProbability) }}</td>
                </tr>
              </tbody>
            </table>
          </div>

          <div v-if="elixirHistogramOption && selectedElixirEntry" class="chart-block">
            <div class="chart-head">
              <h3>合成收益分布直方图</h3>
              <span class="meta-pill">
                {{ formatProjectionSlot(selectedElixirEntry.slot) }}
                {{ shortStat(selectedElixirEntry.mainStat) }}
                ({{ formatPairText(selectedElixirEntry.selectedSubstats) }})
              </span>
            </div>
            <EChartCanvas :option="elixirHistogramOption" :height="260" label="祝圣之霜合成收益分布" />
          </div>
        </template>
      </div>
    </template>

    <template v-else>
      <section class="config-block" aria-label="胚子强化决策配置">
        <div class="config-row-split">
          <div class="field-group">
            <span class="field-label">部位筛选</span>
            <ChoiceGroup
              joined
              small
              tone="hydro"
              label="胚子部位筛选"
              :model-value="upgradeSlotFilter"
              :options="upgradeSlotOptions"
              @update:model-value="upgradeSlotFilter = $event as ArtifactSlot | 'all'"
            />
          </div>
          <div class="field-group">
            <span class="field-label">达标阈值</span>
            <ChoiceGroup
              joined
              small
              tone="anemo"
              label="胚子强化达标阈值"
              :model-value="upgradeTargetRatio"
              :options="upgradeTargetOptions"
              @update:model-value="upgradeTargetRatio = Number($event) as 0 | 0.02 | 0.05"
            />
          </div>
        </div>

        <div class="single-artifact-row">
          <div class="field-group grow-field">
            <span class="field-label">未满级五星胚子（+0 至 +19）</span>
            <SingleSelectPicker
              v-if="upgradePickerOptions.length"
              :model-value="selectedUpgradeArtifactId"
              :options="upgradePickerOptions"
              label="选择待评估圣遗物胚子"
              image-kind="artifacts"
              @update:model-value="selectedUpgradeArtifactId = $event"
            />
            <div v-else class="empty-inline-hint">
              {{ allUpgradeCandidates.length ? '当前部位暂无未满级五星胚子，可切换上方部位筛选' : '圣遗物库中暂无未满级五星胚子' }}
            </div>
          </div>

          <div class="action-cell">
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
              :disabled="!canRun || !selectedUpgradeArtifact"
              @click="runUpgrade"
            >评估强化决策</button>
          </div>
        </div>

        <div v-if="selectedUpgradeArtifact?.real" class="artifact-preview-strip">
          <GameIcon
            kind="artifacts"
            :id="`${selectedUpgradeArtifact.real.setId}-${selectedUpgradeArtifact.slot}`"
            :size="32"
          />
          <span class="preview-level">+{{ selectedUpgradeArtifact.real.level }}</span>
          <span class="preview-main">
            <StatLabel :stat="selectedUpgradeArtifact.real.mainStat" short />
          </span>
          <ul class="preview-subs">
            <li v-for="sub in selectedUpgradeArtifact.real.substats" :key="sub.stat" class="preview-sub-chip">
              <StatLabel :stat="sub.stat" short />
              <span>{{ formatGameStat(sub.stat, sub.value, false) }}</span>
            </li>
          </ul>
        </div>
      </section>

      <div v-if="upgradeResult" class="result-section">
        <div class="result-subhead">
          <h3>强化期望与止损评估</h3>
          <span class="decision-badge" :data-tone="upgradeRecommendationMeta.tone">
            {{ upgradeRecommendationMeta.label }}
          </span>
        </div>

        <dl class="kpi-grid">
          <div class="kpi-card is-anemo">
            <dt>超越当前件概率</dt>
            <dd>{{ formatSharePct(upgradeResult.beatBaselineProbability) }}</dd>
          </div>
          <div class="kpi-card is-hydro">
            <dt>达标概率</dt>
            <dd>{{ formatSharePct(upgradeResult.reachTargetProbability) }}</dd>
          </div>
          <div class="kpi-card">
            <dt>期望最终伤害</dt>
            <dd>
              {{ formatExpected(upgradeResult.expectedFinalDamage) }}
              ({{ formatSignedGainPct(upgradeResult.expectedGainRatio) }})
            </dd>
          </div>
          <div class="kpi-card">
            <dt>剩余经验与摩拉</dt>
            <dd>
              {{ formatCompactExp(upgradeResult.remainingExpCost) }} 经验 /
              {{ formatCompactExp(upgradeResult.remainingMoraCost) }} 摩拉
            </dd>
          </div>
          <div class="kpi-card">
            <dt>每万经验收益</dt>
            <dd>
              {{ formatSignedDamage(upgradeResult.gainPer10kExp) }}
              <template v-if="upgradeResult.baseDamage > 0">
                ({{ formatSignedGainPct(upgradeResult.gainPer10kExp / upgradeResult.baseDamage) }})
              </template>
            </dd>
          </div>
        </dl>

        <div v-if="upgradeResult.checkpoints.length" class="table-wrap">
          <table class="data-table" aria-label="强化节点止损检查点">
            <thead>
              <tr>
                <th>节点</th>
                <th class="num">本阶段经验</th>
                <th class="num">保留达标率</th>
                <th class="num">继续拉满期望提升</th>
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
          </table>
        </div>

        <div v-if="upgradeHistogramOption" class="chart-block">
          <div class="chart-head">
            <h3>满级提升分布直方图</h3>
            <span class="meta-pill">剩余 {{ upgradeResult.remainingRolls }} 次强化</span>
          </div>
          <EChartCanvas :option="upgradeHistogramOption" :height="260" label="胚子强化满级提升分布" />
        </div>
      </div>
    </template>
  </section>
</template>

<style scoped src="./projection-reroll-panel.css"></style>
