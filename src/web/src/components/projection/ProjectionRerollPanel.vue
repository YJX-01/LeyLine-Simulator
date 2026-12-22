<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type {
  ArtifactSlot,
  DustPairOptionResult,
  ElixirOptionResult,
} from '@leyline/engine';
import type { StatKey, SubstatStatKey } from '@leyline/schema';
import type { AccountArtifact } from '../../domain/account/account';
import { formatGameStat } from '../../domain/account/account-presentation';
import { formatExpected } from '../../domain/calculator';
import type {
  DustGuaranteeTier,
  DustInventoryRankEntry,
  DustInventoryRankResult,
  DustRankTaskPayload,
  DustRerollResult,
  DustSingleTaskPayload,
  ElixirAnalysisResult,
  ElixirTaskPayload,
  OptimizerSetConstraint,
  ProjectionProgressPayload,
  ProjectionRerollSubtab,
  TeamActorInputOption,
  TeamDustRankTaskPayload,
  TeamElixirTaskPayload,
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
  PROJECTION_SLOT_ORDER, buildGainHistogramOption, formatCompactExp, formatProjectionSlot,
  formatSignedDamage, formatSignedGainPct, type SetEntry, type TeamActorOptionInput,
} from './projection-charts';
import {
  formatSetConstraintText, formatSubstatPair, resolveArtifactSetName,
  shortProjectionStat, substatPairKey,
} from './projection-options';
import ProjectionProgressBanner from './ProjectionProgressBanner.vue';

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
  isTeamMode?: boolean;
  teamActors?: readonly TeamActorOptionInput[];
  teamDustRankResult?: DustInventoryRankResult | null;
  teamElixirResult?: ElixirAnalysisResult | null;
}>();

const emit = defineEmits<{
  'run-dust-single': [options: Omit<DustSingleTaskPayload, 'subkind' | 'document' | 'target' | 'actorId' | 'candidateSets'>];
  'run-dust-rank': [options: Omit<DustRankTaskPayload, 'subkind' | 'document' | 'target' | 'actorId' | 'candidateSets' | 'inventory'>];
  'run-elixir': [options: Omit<ElixirTaskPayload, 'subkind' | 'document' | 'target' | 'actorId' | 'candidateSets'>];
  'run-upgrade': [options: Omit<UpgradeDecisionTaskPayload, 'subkind' | 'document' | 'target' | 'actorId' | 'candidateSets'>];
  'run-team-dust-rank': [options: Omit<TeamDustRankTaskPayload, 'subkind' | 'document' | 'target' | 'actorId' | 'candidateSets' | 'inventory'>];
  'run-team-elixir': [options: Omit<TeamElixirTaskPayload, 'subkind' | 'document' | 'target' | 'actorId' | 'candidateSets'>];
  cancel: [];
}>();

const setNameMap = computed(() => new Map(props.sets.map(item => [item.id, item.name])));
const resolveSetName = (item: AccountArtifact) => resolveArtifactSetName(item, setNameMap.value);
const shortStat = (stat: StatKey) => shortProjectionStat(stat);
const pairKey = (pair: readonly [SubstatStatKey, SubstatStatKey]) => substatPairKey(pair);
const formatPairText = (pair: readonly [SubstatStatKey, SubstatStatKey]) => formatSubstatPair(pair);
const formatSetConstraint = (constraint: OptimizerSetConstraint) => formatSetConstraintText(constraint, setNameMap.value);

const subtabOptions = [
  { value: 'dust', label: '启圣之尘', title: '重塑 +20 五星圣遗物的强化次数分配，保留原 4 条副词条种类，可在原结果与新结果中二选一' },
  { value: 'elixir', label: '祝圣之霜', title: '在圣言自明机自选主词条与 2 条副词条定制圣遗物，拉满保底至少命中自选词条 2 次' },
  { value: 'upgrade', label: '胚子强化', title: '评估仓库里尚未满级（+0～+16）的胚子继续强化到 +20 能否超越当前装备及是否值得继续投入狗粮' },
];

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

const upgradeSlotOptions = [
  { value: 'all', label: '全部', title: '显示圣遗物库中全部五个部位的未满级五星胚子' },
  ...PROJECTION_SLOT_ORDER.map(slot => ({
    value: slot,
    label: formatProjectionSlot(slot),
    title: `仅筛选${formatProjectionSlot(slot)}部位的未满级五星胚子`,
  })),
];

const upgradeTargetOptions = [
  { value: 0, label: '超过当前穿戴件', title: '以刚好超越角色当前装备该部位时的伤害作为达标标准' },
  { value: 0.02, label: '+2%', title: '要求强化至满级后相对当前配装总伤害至少提升 2%' },
  { value: 0.05, label: '+5%', title: '要求强化至满级后相对当前配装总伤害至少提升 5%' },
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

function toArtifactPickerOption(item: AccountArtifact, prefix: string) {
  const real = item.real!;
  return {
    id: item.id,
    name: `${prefix}${formatProjectionSlot(item.slot)} ${resolveSetName(item)} ${shortStat(real.mainStat)} (${real.substats.map(sub => shortStat(sub.stat)).join('/')})`,
    icon: `${real.setId}-${item.slot}`,
  };
}

const dustPickerOptions = computed(() =>
  dustCandidateItems.value.map(item =>
    toArtifactPickerOption(item, equippedIdSet.value.has(item.id) ? '[已穿戴] ' : ''),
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
  selectedDustPairKey.value = res ? pairKey(res.bestOption.selectedStats) : '';
}, { immediate: true });

const selectedDustOption = computed<DustPairOptionResult | null>(() => {
  const res = props.dustSingleResult;
  return res
    ? (res.allOptions.find(opt => pairKey(opt.selectedStats) === selectedDustPairKey.value) ?? res.bestOption)
    : null;
});
const dustHistogramOption = computed(() =>
  (props.dustSingleResult && selectedDustOption.value)
    ? buildGainHistogramOption(selectedDustOption.value.gainHistogram, props.dustSingleResult.baseDamage, 'hydro')
    : null,
);
const fiveStarSetOptions = computed(() => {
  const filtered = props.sets.filter(item => item.rarities.includes(5));
  return (filtered.length ? filtered : props.sets).map(item => ({ id: item.id, name: item.name, icon: item.id }));
});

watch(
  [() => props.defaultSetId, fiveStarSetOptions],
  ([defaultId, options]) => {
    if (!options.length) {
      elixirSetId.value = '';
      return;
    }
    if (!elixirSetId.value || !options.some(opt => opt.id === elixirSetId.value)) {
      elixirSetId.value = (options.find(opt => opt.id === defaultId) ?? options[0]).id;
    }
  },
  { immediate: true },
);

const activeElixirResult = computed(() => props.isTeamMode ? (props.teamElixirResult ?? null) : props.elixirResult);
watch(activeElixirResult, () => {
  selectedElixirIndex.value = 0;
});
const selectedElixirEntry = computed<ElixirOptionResult | null>(() => {
  const entries = activeElixirResult.value?.entries ?? [];
  return entries.length ? (entries[selectedElixirIndex.value] ?? entries[0]) : null;
});
const elixirHistogramOption = computed(() =>
  (activeElixirResult.value && selectedElixirEntry.value)
    ? buildGainHistogramOption(selectedElixirEntry.value.gainHistogram, activeElixirResult.value.baseDamage, 'electro')
    : null,
);

const activeDustRankResult = computed(() => props.isTeamMode ? (props.teamDustRankResult ?? null) : props.dustRankResult);
const allUpgradeCandidates = computed(() => props.inventoryArtifacts.filter(isEligibleUpgradeArtifact));
const filteredUpgradeCandidates = computed(() =>
  upgradeSlotFilter.value === 'all'
    ? allUpgradeCandidates.value
    : allUpgradeCandidates.value.filter(item => item.slot === upgradeSlotFilter.value),
);

const upgradePickerOptions = computed(() =>
  filteredUpgradeCandidates.value.map(item => toArtifactPickerOption(item, `+${item.real!.level} `)),
);
const selectedUpgradeArtifact = computed<AccountArtifact | undefined>(() =>
  filteredUpgradeCandidates.value.find(item => item.id === selectedUpgradeArtifactId.value),
);
watch(filteredUpgradeCandidates, items => {
  if (!items.length) {
    selectedUpgradeArtifactId.value = '';
    return;
  }
  if (!items.some(item => item.id === selectedUpgradeArtifactId.value)) {
    selectedUpgradeArtifactId.value = items[0].id;
  }
}, { immediate: true });
const upgradeHistogramOption = computed(() =>
  props.upgradeResult
    ? buildGainHistogramOption(props.upgradeResult.gainHistogram, props.upgradeResult.baseDamage, 'geo')
    : null,
);

const upgradeRecommendationMeta = computed(() => {
  const rec = props.upgradeResult?.recommendation;
  if (rec === 'continue') return { label: '继续强化', tone: 'anemo', title: '继续强化至 +20 的综合期望收益较高且达标概率良好，建议继续投入狗粮' };
  if (rec === 'gamble-next') return { label: '赌下一跳', tone: 'geo', title: '建议先强化到下一个 4 级节点观察命中情况，若未命中关键词条再考虑止损' };
  return { label: '建议止损', tone: 'pyro', title: '继续拉满超越目标的概率较低或经验性价比不佳，不建议继续投入狗粮' };
});

const progressPhaseLabel = computed(() => {
  const phase = props.progress?.phase;
  return phase === 'scan' ? '初筛扫描' : phase === 'refine' ? '精确重算' : phase === 'completed' ? '整理结果' : '推演计算中';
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

function buildTeamActorsPayload(): TeamActorInputOption[] {
  return (props.teamActors ?? []).map(actor => ({
    actorId: actor.actorId,
    actorName: actor.actorName,
    setConstraint: actor.defaultSetConstraint,
  }));
}

function runDustRank() {
  if (!props.canRun) return;
  if (props.isTeamMode) {
    const actors = buildTeamActorsPayload();
    if (!actors.length) return;
    emit('run-team-dust-rank', {
      actors,
      guaranteeTier: guaranteeTier.value,
      topN: rankTopN.value,
    });
    return;
  }
  emit('run-dust-rank', {
    guaranteeTier: guaranteeTier.value,
    setConstraint: inferEquippedSetConstraint(),
    topN: rankTopN.value,
  });
}

function jumpToDustSingle(pieceId: string) {
  if (props.isTeamMode) return;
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
  if (!props.canRun) return;
  if (props.isTeamMode) {
    const actors = buildTeamActorsPayload();
    if (!actors.length) return;
    emit('run-team-elixir', { actors });
    return;
  }
  if (!elixirSetId.value) return;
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
const teamActorOfDust = (entry: DustInventoryRankEntry) => entry.actorName;
const teamActorOfElixir = (entry: ElixirOptionResult) => entry.actorName;
const exactDamageTitle = (value: number) => `当前基准精确值：${formatExactInteger(value)}`;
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

    <ProjectionProgressBanner
      v-if="running"
      :progress="progress"
      :phase-label="progressPhaseLabel"
      variant="banner"
      label="推演计算进度"
    />

    <template v-if="activeSubtab === 'dust'">
      <section class="config-block" aria-label="启圣之尘配置">
        <template v-if="isTeamMode">
          <div class="rank-controls-row">
            <div class="field-group">
              <span class="field-label" title="选择重塑时保底命中自选 2 条副词条的最低强化次数">保底档位</span>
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
            <div class="field-group">
              <span class="field-label" title="控制全队洗练总榜最多展示的方案条数">展示数量</span>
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
                title="中止当前全队洗练总榜扫描"
                @click="emit('cancel')"
              >停止计算</button>
              <button
                v-else
                type="button"
                class="ui-action"
                data-accent="anemo"
                title="扫描全队各角色穿戴与圣遗物库中所有 +20 五星圣遗物，按每颗尘带来的全队提伤排序"
                :disabled="!canRun || !teamActors?.length"
                @click="runDustRank"
              >扫描全队洗练总榜</button>
            </div>
          </div>
        </template>

        <template v-else>
          <div class="config-row-split">
            <div class="field-group">
              <span class="field-label" title="切换单件六方案精算或全库横向洗练排行">分析模式</span>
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
              <span class="field-label" title="选择重塑时保底命中自选 2 条副词条的最低强化次数">保底档位</span>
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
                <span class="field-label" title="选择需要评估启圣之尘重塑的 +20 满级五星圣遗物">目标圣遗物（+20 五星）</span>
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
                <span class="field-label" title="决定重塑时可用的总强化次数（初始 4 词条共 5 次强化，初始 3 词条共 4 次强化）">初始词条数</span>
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
                  title="中止当前重塑收益计算"
                  @click="emit('cancel')"
                >停止计算</button>
                <button
                  v-else
                  type="button"
                  class="ui-action"
                  data-accent="anemo"
                  title="精确枚举所选圣遗物全部 6 组双副词条自选方案的期望提升与分布"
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
              <span class="preview-main"><StatLabel :stat="selectedDustArtifact.real.mainStat" short /></span>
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
                <span class="field-label" title="限定是否必须维持角色当前穿戴的套装效果">套装约束</span>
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
                <span class="field-label" title="控制洗练排行最多展示的方案条数">展示数量</span>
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
                  title="中止当前全库扫描"
                  @click="emit('cancel')"
                >停止计算</button>
                <button
                  v-else
                  type="button"
                  class="ui-action"
                  data-accent="anemo"
                  title="扫描当前角色已装备与圣遗物库中的所有 +20 五星圣遗物"
                  :disabled="!canRun"
                  @click="runDustRank"
                >扫描全库候选</button>
              </div>
            </div>
          </template>
        </template>
      </section>

      <template v-if="!isTeamMode && dustMode === 'single' && dustSingleResult">
        <div class="result-section">
          <div class="result-subhead">
            <h3>重塑收益精算结果</h3>
            <span class="meta-pill" title="根据当前数值推算这件圣遗物原本就是初始 4 词条（重塑时有 5 次强化）的概率">
              初始四词条概率 {{ formatSharePct(dustSingleResult.initialFourLineProbability, 0) }}
            </span>
          </div>

          <dl class="kpi-grid">
            <div class="kpi-card is-anemo" title="所有自选组合中每颗启圣之尘期望提伤最高的两条副词条">
              <dt>最优自选 2 词条</dt>
              <dd>{{ formatPairText(dustSingleResult.bestOption.selectedStats) }}</dd>
            </div>
            <div class="kpi-card" title="生之花与死之羽重塑固定消耗 1 颗尘，沙杯冠重塑消耗 2 颗尘">
              <dt>消耗尘数</dt>
              <dd>{{ dustSingleResult.dustCost }} 尘</dd>
            </div>
            <div class="kpi-card is-hydro" title="使用最优自选组合重塑并择优保留后，预期平均带来的伤害提升">
              <dt>期望提升</dt>
              <dd>
                {{ formatSignedDamage(dustSingleResult.bestOption.expectedGain) }}
                ({{ formatSignedGainPct(dustSingleResult.bestOption.expectedGainRatio) }})
              </dd>
            </div>
            <div class="kpi-card" title="按花羽耗 1 颗、沙杯冠耗 2 颗折算，平均每用 1 颗启圣之尘换来的期望提伤">
              <dt>每颗尘提伤</dt>
              <dd>{{ formatSignedGainPct(dustSingleResult.bestOption.gainRatioPerDust) }} / 尘</dd>
            </div>
            <div class="kpi-card" title="重塑后的最终伤害严格高于重塑前当前伤害的概率">
              <dt>变强概率</dt>
              <dd>{{ formatSharePct(dustSingleResult.bestOption.improveProbability) }}</dd>
            </div>
            <div class="kpi-card" title="重塑后最终伤害相比当前至少提升 2% 的概率">
              <dt>提伤≥2%概率</dt>
              <dd>{{ formatSharePct(dustSingleResult.bestOption.probGainAtLeast2Pct) }}</dd>
            </div>
          </dl>

          <div class="table-wrap">
            <table class="data-table" aria-label="六组自选词条方案对比">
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
              <h3 title="展示所选双词条重塑方案在不同提伤幅度区间内的概率分布">收益分布直方图</h3>
              <span v-if="selectedDustOption" class="meta-pill">{{ formatPairText(selectedDustOption.selectedStats) }}</span>
            </div>
            <EChartCanvas :option="dustHistogramOption" :height="260" label="启圣之尘重塑收益分布" />
          </div>
        </div>
      </template>

      <template v-if="(isTeamMode || dustMode === 'rank') && activeDustRankResult">
        <div class="result-section">
          <div class="result-subhead">
            <h3 :title="isTeamMode ? '跨全队所有角色对比洗练性价比，按全队每颗尘提伤从高到低排列' : '扫描角色装备与库存候选，按每颗尘提伤从高到低排列'">
              {{ isTeamMode ? '全队洗练总榜（按每颗尘提伤排序）' : '全库洗练排行（按每颗尘提伤排序）' }}
            </h3>
            <span class="meta-pill" title="本次扫描参与对比的满级五星圣遗物数量">已扫描 {{ activeDustRankResult.scannedCount }} 件</span>
          </div>

          <div v-if="!activeDustRankResult.entries.length" class="empty-inline-hint">
            {{ isTeamMode ? '当前队伍条件下无符合要求的满级五星圣遗物' : '当前条件下无符合要求的满级五星圣遗物' }}
          </div>

          <div v-else class="table-wrap">
            <table class="data-table" :aria-label="isTeamMode ? '全队启圣之尘洗练总榜' : '全库启圣之尘洗练排行'">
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
                  :key="isTeamMode ? `${teamActorOfDust(entry)}-${entry.pieceId}-${idx}` : entry.pieceId"
                  :tabindex="isTeamMode ? undefined : 0"
                  :class="{ 'is-clickable': !isTeamMode }"
                  @click="!isTeamMode && jumpToDustSingle(entry.pieceId)"
                  @keydown="!isTeamMode && handleRowKeydown($event, () => jumpToDustSingle(entry.pieceId))"
                >
                  <td v-if="isTeamMode" class="actor-cell">{{ teamActorOfDust(entry) }}</td>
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
        <div v-if="isTeamMode" class="team-elixir-row">
          <div class="field-group grow-field">
            <span class="field-label" title="全队定制总榜按各队员当前配装推断的目标套装分别评估五个部位，并按全队每颗霜提伤统一排行">
              全队定制总榜（各角色目标套装）
            </span>
            <ul v-if="teamActors?.length" class="team-actor-set-list">
              <li
                v-for="actor in teamActors"
                :key="actor.actorId"
                class="team-actor-set-chip"
                :title="`${actor.actorName} 将按 ${formatSetConstraint(actor.defaultSetConstraint)} 评估祝圣之霜合成收益`"
              >
                <strong>{{ actor.actorName }}</strong>
                <span>{{ formatSetConstraint(actor.defaultSetConstraint) }}</span>
              </li>
            </ul>
            <div v-else class="empty-inline-hint">暂无可评估的队伍角色</div>
          </div>
          <div class="action-cell">
            <button
              v-if="running"
              type="button"
              class="ui-action"
              data-accent="pyro"
              title="中止当前全队祝圣之霜评估"
              @click="emit('cancel')"
            >停止计算</button>
            <button
              v-else
              type="button"
              class="ui-action"
              data-accent="anemo"
              title="遍历全队角色与五个部位，找出每颗祝圣之霜换取全队总伤提升最高的定制方案"
              :disabled="!canRun || !teamActors?.length"
              @click="runElixir"
            >评估全队各部位收益</button>
          </div>
        </div>

        <div v-else class="single-artifact-row">
          <div class="field-group grow-field">
            <span class="field-label" title="选择在圣言自明机定制时产出的五星圣遗物套装">目标套装</span>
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
              title="中止当前祝圣之霜收益评估"
              @click="emit('cancel')"
            >停止计算</button>
            <button
              v-else
              type="button"
              class="ui-action"
              data-accent="anemo"
              title="评估目标套装五个部位与热门主词条组合的祝圣之霜定制性价比"
              :disabled="!canRun || !elixirSetId"
              @click="runElixir"
            >评估各部位收益</button>
          </div>
        </div>
      </section>

      <div v-if="activeElixirResult" class="result-section">
        <div class="result-subhead">
          <h3 :title="isTeamMode ? '跨全队所有角色对比祝圣之霜定制收益，按全队每颗霜提伤从高到低排列' : '对比五个部位定制圣遗物的性价比，按每颗霜提伤从高到低排列'">
            {{ isTeamMode ? '全队定制总榜（按每颗霜提伤排序）' : '各部位定向合成收益排行' }}
          </h3>
          <span v-if="!isTeamMode && elixirResult?.targetSetId" class="meta-pill">
            {{ setNameMap.get(elixirResult.targetSetId) ?? elixirResult.targetSetId }}
          </span>
          <span v-else class="meta-pill" title="已综合对比全队角色各部位定制方案">共 {{ activeElixirResult.entries.length }} 项推荐</span>
        </div>

        <div v-if="!activeElixirResult.entries.length" class="empty-inline-hint">暂无可评估的祝圣之霜部位方案</div>

        <template v-else>
          <div class="table-wrap">
            <table class="data-table" :aria-label="isTeamMode ? '全队祝圣之霜定制总榜' : '祝圣之霜各部位收益对比'">
              <thead>
                <tr>
                  <th v-if="isTeamMode" title="由该角色穿戴定制产出的新圣遗物">角色</th>
                  <th title="拟定向合成的圣遗物部位">部位</th>
                  <th v-if="isTeamMode" title="该角色对应的定制目标套装">套装</th>
                  <th title="定制时指定的主词条">主词条</th>
                  <th title="保底至少合计命中 2 次的自选 2 条副词条">推荐双副词条</th>
                  <th class="num" title="花羽 1 颗、沙 2 颗、冠 3 颗、杯 4 颗">消耗霜数</th>
                  <th class="num" :title="isTeamMode ? '定制替换后预期给全队带来的总伤提升及比例' : '定制替换后预期带来的伤害提升及比例'">期望提升</th>
                  <th class="num" title="按花羽 1 颗、沙 2 颗、冠 3 颗、杯 4 颗折算，平均每用 1 颗祝圣之霜换来的期望提伤">每颗霜提伤</th>
                  <th class="num" title="定制成品强于当前该部位装备的概率">变强概率</th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="(entry, index) in activeElixirResult.entries"
                  :key="isTeamMode ? `${teamActorOfElixir(entry)}-${entry.slot}-${entry.mainStat}-${index}` : `${entry.slot}-${entry.mainStat}`"
                  tabindex="0"
                  class="is-clickable"
                  :class="{ 'is-selected': index === selectedElixirIndex }"
                  :aria-selected="index === selectedElixirIndex"
                  @click="selectedElixirIndex = index"
                  @keydown="handleRowKeydown($event, () => { selectedElixirIndex = index; })"
                >
                  <td v-if="isTeamMode" class="actor-cell">{{ teamActorOfElixir(entry) }}</td>
                  <td>{{ formatProjectionSlot(entry.slot) }}</td>
                  <td v-if="isTeamMode">{{ setNameMap.get(entry.setId) ?? entry.setId }}</td>
                  <td>{{ shortStat(entry.mainStat) }}</td>
                  <td><strong>{{ formatPairText(entry.selectedSubstats) }}</strong></td>
                  <td class="num">{{ entry.elixirCost }}</td>
                  <td class="num">{{ formatSignedDamage(entry.expectedGain) }} ({{ formatSignedGainPct(entry.expectedGainRatio) }})</td>
                  <td class="num is-accent">{{ formatSignedGainPct(entry.gainRatioPerElixir) }}</td>
                  <td class="num">{{ formatSharePct(entry.improveProbability) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <div v-if="elixirHistogramOption && selectedElixirEntry" class="chart-block">
            <div class="chart-head">
              <h3 title="展示当前选中定制方案强满至 +20 后的伤害提升概率分布">合成收益分布直方图</h3>
              <span class="meta-pill">
                <template v-if="isTeamMode">{{ teamActorOfElixir(selectedElixirEntry) }} </template>
                {{ formatProjectionSlot(selectedElixirEntry.slot) }} {{ shortStat(selectedElixirEntry.mainStat) }}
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
            <span class="field-label" title="按圣遗物部位筛选仓库中尚未满级的五星胚子">部位筛选</span>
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
            <span class="field-label" title="设定胚子满级后需要达到的伤害提升标准，用于计算达标概率与止损建议">达标阈值</span>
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
            <span class="field-label" title="选择当前角色的圣遗物库中 +0 至 +19 的未满级五星胚子">未满级五星胚子（+0 至 +19）</span>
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
              title="中止当前胚子强化评估"
              @click="emit('cancel')"
            >停止计算</button>
            <button
              v-else
              type="button"
              class="ui-action"
              data-accent="anemo"
              title="模拟该胚子强化至 +20 的所有可能分布，给出继续强化、赌下一跳或止损建议"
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
          <span class="preview-main"><StatLabel :stat="selectedUpgradeArtifact.real.mainStat" short /></span>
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
          <span class="decision-badge" :data-tone="upgradeRecommendationMeta.tone" :title="upgradeRecommendationMeta.title">
            {{ upgradeRecommendationMeta.label }}
          </span>
        </div>

        <dl class="kpi-grid">
          <div class="kpi-card is-anemo" title="强化到 +20 后，替换掉角色当前穿戴同部位能打出更高伤害的概率">
            <dt>超越当前件概率</dt>
            <dd>{{ formatSharePct(upgradeResult.beatBaselineProbability) }}</dd>
          </div>
          <div class="kpi-card is-hydro" title="强化到 +20 后达到上方所选达标阈值的概率">
            <dt>达标概率</dt>
            <dd>{{ formatSharePct(upgradeResult.reachTargetProbability) }}</dd>
          </div>
          <div class="kpi-card" title="该胚子直接拉满至 +20 后的平均最终伤害及相对当前的提升比例">
            <dt>期望最终伤害</dt>
            <dd>
              {{ formatExpected(upgradeResult.expectedFinalDamage) }}
              ({{ formatSignedGainPct(upgradeResult.expectedGainRatio) }})
            </dd>
          </div>
          <div class="kpi-card" title="从当前等级继续强满至 +20 所需的全部圣遗物经验与摩拉消耗">
            <dt>剩余经验与摩拉</dt>
            <dd>
              {{ formatCompactExp(upgradeResult.remainingExpCost) }} 经验 /
              {{ formatCompactExp(upgradeResult.remainingMoraCost) }} 摩拉
            </dd>
          </div>
          <div class="kpi-card" title="每继续投入 10000 点圣遗物经验预期换来的伤害提升">
            <dt>每万经验提伤</dt>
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
                <th title="4 的倍数关键强化等级检查点">节点</th>
                <th class="num" title="从上一阶段强化到该节点额外需要投入的经验">本阶段经验</th>
                <th class="num" title="强化到该等级且仍有机会超越基准时，继续拉满至 +20 后成功超越基准的概率">达标概率</th>
                <th class="num" title="若到达该节点后继续拉满至 +20 预期能带来的伤害提升">继续拉满期望提升</th>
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
            <h3 title="展示该胚子强满至 +20 后相对当前基准伤害的收益分布">满级提升分布直方图</h3>
            <span class="meta-pill" title="该胚子升到 +20 还可以获得的副词条出现或强化次数">
              剩余 {{ upgradeResult.remainingRolls }} 次强化
            </span>
          </div>
          <EChartCanvas :option="upgradeHistogramOption" :height="260" label="胚子强化满级提升分布" />
        </div>
      </div>
    </template>
  </section>
</template>

<style scoped src="./projection-shared.css"></style>
<style scoped src="./projection-reroll-panel.css"></style>
