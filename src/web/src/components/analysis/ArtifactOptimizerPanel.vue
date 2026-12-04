<script setup lang="ts">
import { computed, onMounted, reactive, ref, shallowRef, watch } from 'vue';
import type { OptimizerSearchMode, OptimizerSetConstraint, OptimizerStatConstraints } from '@leyline/engine';
import type { Build, DamageCalculatorDocument, StatKey } from '@leyline/schema';
import { useArtifactOptimizer } from '../../composables/use-artifact-optimizer';
import { accountSlotLabels, accountSlots, type AccountArtifact, type AccountSlot } from '../../domain/account/account';
import { artifactMainValue, formatExactStatValue, formatGameStat, loadAccountGameData } from '../../domain/account/account-presentation';
import { accountMainStats } from '../../domain/account/account-real';
import { filterOptimizationCandidates } from '../../domain/analysis/optimization';
import type {
  ArtifactOptimizationOptions,
  ArtifactOptimizationResult,
  OptimizationCandidateView,
  OptimizerInventoryFilter,
} from '../../domain/analysis/types';
import { damageNumber } from '../../domain/calculator/factors';
import { formatExpected } from '../../domain/calculator/presentation';
import { compareReleaseNewest, releaseMetadata } from '../../domain/shared/catalog-release';
import ArtifactPortrait from '../ArtifactPortrait.vue';
import ArtifactSetSummary from '../ArtifactSetSummary.vue';
import ChoiceGroup from '../ChoiceGroup.vue';
import GameIcon from '../GameIcon.vue';
import StatLabel from '../StatLabel.vue';

export interface OptimizerSetOption {
  id: string;
  name: string;
  rarity?: number;
  rarities?: readonly number[];
  slots?: readonly AccountSlot[];
}

interface SetPairRow {
  id: number;
  a: string;
  b: string;
}

type SetConstraintMode = 'set4' | 'set22';
type VariableMainSlot = 'sands' | 'goblet' | 'circlet';
type ConstraintFieldKey = keyof OptimizerStatConstraints;

const props = withDefaults(defineProps<{
  document?: DamageCalculatorDocument | null;
  inventory: readonly AccountArtifact[];
  actorId?: string;
  equippedByOthersIds?: readonly string[];
  favoriteIds?: readonly string[];
  favoriteLevels?: Readonly<Record<string, number>>;
  setOptions?: readonly OptimizerSetOption[];
  artifactMain?: Build['artifactMain'];
  baselineExpectedDamage?: number | null;
}>(), {
  document: null,
  actorId: undefined,
  equippedByOthersIds: () => [],
  favoriteIds: () => [],
  favoriteLevels: () => ({}),
  setOptions: undefined,
  artifactMain: undefined,
  baselineExpectedDamage: null,
});

const emit = defineEmits<{
  compare: [candidate: OptimizationCandidateView, result: ArtifactOptimizationResult];
  apply: [candidate: OptimizationCandidateView, result: ArtifactOptimizationResult];
  'save-combination': [candidate: OptimizationCandidateView, result: ArtifactOptimizationResult];
  'save-loadout': [candidate: OptimizationCandidateView, result: ArtifactOptimizationResult];
}>();

const {
  running,
  progress,
  error,
  result,
  optimize,
  cancel,
  clear,
} = useArtifactOptimizer();

const catalogSets = shallowRef<OptimizerSetOption[]>([]);
const catalogArtifactMain = shallowRef<Build['artifactMain'] | undefined>(undefined);

onMounted(async () => {
  if (props.setOptions?.length && props.artifactMain) return;
  try {
    const data = await loadAccountGameData();
    if (!props.setOptions?.length) catalogSets.value = data.catalog.sets;
    if (!props.artifactMain) catalogArtifactMain.value = data.main;
  } catch {
    // Keep inventory and build fallback sets when offline catalog is unavailable.
  }
});

const setModeOptions = [
  { value: 'set4', label: '指定 4 件套' },
  { value: 'set22', label: '多组 2+2' },
];

const searchModeOptions = [
  { value: 'exact-bnb', label: '精确分支定界' },
  { value: 'heuristic-prefilter', label: '启发式高速预筛' },
];

const minLevelOptions = [
  { value: 0, label: '不限等级（0+）' },
  { value: 4, label: '+4 及以上' },
  { value: 8, label: '+8 及以上' },
  { value: 12, label: '+12 及以上' },
  { value: 16, label: '+16 及以上' },
  { value: 20, label: '+20 满级' },
];

const variableSlotConfigs: readonly { slot: VariableMainSlot; label: string; stats: readonly StatKey[] }[] = [
  { slot: 'sands', label: accountSlotLabels.sands, stats: accountMainStats.sands },
  { slot: 'goblet', label: accountSlotLabels.goblet, stats: accountMainStats.goblet },
  { slot: 'circlet', label: accountSlotLabels.circlet, stats: accountMainStats.circlet },
];

const statConstraintFields: readonly { key: ConstraintFieldKey; label: string; unit: string; scale: number }[] = [
  { key: 'minCritRate', label: '暴击率', unit: '%', scale: 0.01 },
  { key: 'minCritDamage', label: '暴击伤害', unit: '%', scale: 0.01 },
  { key: 'minEnergyRecharge', label: '元素充能', unit: '%', scale: 0.01 },
  { key: 'minElementalMastery', label: '元素精通', unit: '', scale: 1 },
  { key: 'minHp', label: '生命上限', unit: '', scale: 1 },
  { key: 'minAttack', label: '攻击力', unit: '', scale: 1 },
  { key: 'minDefense', label: '防御力', unit: '', scale: 1 },
];

const panelStatOrder: readonly { key: keyof OptimizationCandidateView['panel']; stat: StatKey; label: string }[] = [
  { key: 'hp', stat: 'hp', label: '生命' },
  { key: 'attack', stat: 'attack', label: '攻击' },
  { key: 'defense', stat: 'defense', label: '防御' },
  { key: 'elementalMastery', stat: 'elementalMastery', label: '精通' },
  { key: 'energyRecharge', stat: 'energyRecharge', label: '充能' },
  { key: 'critRate', stat: 'critRate', label: '暴击' },
  { key: 'critDamage', stat: 'critDamage', label: '暴伤' },
];

const setMode = ref<SetConstraintMode>('set4');
const set4Id = ref('');
let nextPairRowId = 1;
const set22Pairs = ref<SetPairRow[]>([{ id: nextPairRowId++, a: '', b: '' }]);

const mainStatFilters = reactive<Record<VariableMainSlot, StatKey[]>>({
  sands: [],
  goblet: [],
  circlet: [],
});

const statConstraintInputs = reactive<Record<ConstraintFieldKey, string>>({
  minCritRate: '',
  minCritDamage: '',
  minEnergyRecharge: '',
  minElementalMastery: '',
  minHp: '',
  minAttack: '',
  minDefense: '',
});

const onlyMaxLevel = ref(false);
const minLevelSelect = ref(0);
const fiveStarOnly = ref(true);
const excludeEquippedByOthers = ref(false);
const favoritesOnly = ref(false);
const searchMode = ref<OptimizerSearchMode>('exact-bnb');
const prefilterLimitPerBucket = ref(10);

const targetActorId = computed(() => props.actorId ?? props.document?.actorId);
const activeActor = computed(() => {
  const doc = props.document;
  if (!doc) return undefined;
  return doc.project.candidate.actors.find(entry => entry.id === targetActorId.value);
});

const effectiveArtifactMain = computed(() =>
  props.artifactMain ?? activeActor.value?.build?.artifactMain ?? catalogArtifactMain.value,
);

const physicalInventory = computed(() =>
  props.inventory.filter(item => item.inventoryId !== null),
);

const inventorySetCounts = computed(() => {
  const counts = new Map<string, number>();
  for (const item of physicalInventory.value) {
    if (item.mona?.setIdentityPending || !item.real) continue;
    if (fiveStarOnly.value && item.real.rarity < 5) continue;
    const id = item.real.setId;
    if (!id || id === 'none') continue;
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
});

function cleanArtifactSetName(item: AccountArtifact): string {
  const base = item.name.replace(/\s*\u00b7\s*/g, ' ').trim();
  const suffix = accountSlotLabels[item.slot];
  if (base.endsWith(suffix)) {
    return base.slice(0, base.length - suffix.length).trim() || item.real?.setId || base;
  }
  return base.split(/\s+/)[0] || item.real?.setId || '未知套装';
}

const availableSetChoices = computed(() => {
  const map = new Map<string, { id: string; name: string; rarity: number }>();

  for (const entry of props.setOptions ?? catalogSets.value) {
    const supportsHighRarity = entry.rarities
      ? entry.rarities.some(rarity => rarity === 5 || rarity === 4)
      : entry.rarity === undefined || entry.rarity >= 4;
    if (!supportsHighRarity) continue;
    map.set(entry.id, {
      id: entry.id,
      name: entry.name,
      rarity: entry.rarity ?? (entry.rarities ? Math.max(...entry.rarities) : 5),
    });
  }

  for (const set of activeActor.value?.build?.sets ?? []) {
    if (!map.has(set.id)) {
      map.set(set.id, { id: set.id, name: set.name, rarity: set.rarity });
    }
  }

  for (const item of physicalInventory.value) {
    if (item.mona?.setIdentityPending || !item.real) continue;
    const setId = item.real.setId;
    if (!setId || setId === 'none' || map.has(setId)) continue;
    map.set(setId, {
      id: setId,
      name: cleanArtifactSetName(item),
      rarity: item.real.rarity,
    });
  }

  const counts = inventorySetCounts.value;
  return [...map.values()]
    .map(entry => ({
      ...entry,
      count: counts.get(entry.id) ?? 0,
    }))
    .sort((a, b) => {
      const aOwned = a.count > 0 ? 1 : 0;
      const bOwned = b.count > 0 ? 1 : 0;
      if (aOwned !== bOwned) return bOwned - aOwned;
      if (a.count !== b.count) return b.count - a.count;
      return (
        b.rarity - a.rarity
        || compareReleaseNewest(releaseMetadata('artifacts', a.id, a.name), releaseMetadata('artifacts', b.id, b.name))
        || a.name.localeCompare(b.name, 'zh-CN')
      );
    });
});

const setNameMap = computed(() => {
  const map = new Map<string, string>();
  for (const entry of availableSetChoices.value) {
    map.set(entry.id, entry.name);
  }
  for (const set of activeActor.value?.build?.sets ?? []) {
    if (!map.has(set.id)) map.set(set.id, set.name);
  }
  return map;
});

function setOptionLabel(choice: { id: string; name: string; count: number }): string {
  return choice.count > 0 ? `${choice.name}（${choice.count}件）` : choice.name;
}

function initializeDefaultsFromActor() {
  const choices = availableSetChoices.value;
  if (!choices.length) return;

  const build = activeActor.value?.build;
  const equippedCounts = new Map<string, number>();
  for (const piece of build?.artifacts ?? []) {
    if (!piece.setId || piece.setId === 'none') continue;
    equippedCounts.set(piece.setId, (equippedCounts.get(piece.setId) ?? 0) + 1);
  }
  const equippedSorted = [...equippedCounts.entries()].sort((a, b) => b[1] - a[1]);
  const fourSet = equippedSorted.find(([, count]) => count >= 4)?.[0];
  const twoSets = equippedSorted.filter(([, count]) => count >= 2).map(([id]) => id);

  const fallbackFirst = choices[0]?.id ?? '';
  const fallbackSecond = choices.find(choice => choice.id !== fallbackFirst)?.id ?? fallbackFirst;

  if (fourSet) {
    setMode.value = 'set4';
    set4Id.value = fourSet;
    set22Pairs.value = [{
      id: nextPairRowId++,
      a: fourSet,
      b: choices.find(choice => choice.id !== fourSet)?.id ?? fourSet,
    }];
  } else if (twoSets.length >= 2) {
    setMode.value = 'set22';
    set4Id.value = twoSets[0];
    set22Pairs.value = [{ id: nextPairRowId++, a: twoSets[0], b: twoSets[1] }];
  } else if (twoSets.length === 1) {
    setMode.value = 'set4';
    set4Id.value = twoSets[0];
    set22Pairs.value = [{
      id: nextPairRowId++,
      a: twoSets[0],
      b: choices.find(choice => choice.id !== twoSets[0])?.id ?? twoSets[0],
    }];
  } else {
    setMode.value = 'set4';
    set4Id.value = fallbackFirst;
    set22Pairs.value = [{ id: nextPairRowId++, a: fallbackFirst, b: fallbackSecond }];
  }
}

watch(
  [() => props.document?.actorId, () => props.document?.recordId, () => props.actorId],
  ([docActorId, recordId, actorId], prev) => {
    if (prev && docActorId === prev[0] && recordId === prev[1] && actorId === prev[2]) return;
    clear();
    initializeDefaultsFromActor();
  },
  { immediate: true },
);

watch(
  availableSetChoices,
  choices => {
    if (!choices.length) return;
    const validIds = new Set(choices.map(choice => choice.id));
    if (!set4Id.value || !validIds.has(set4Id.value)) {
      initializeDefaultsFromActor();
      return;
    }
    for (const row of set22Pairs.value) {
      if (!row.a || !validIds.has(row.a)) row.a = choices[0].id;
      if (!row.b || !validIds.has(row.b)) row.b = choices.find(choice => choice.id !== row.a)?.id ?? choices[0].id;
    }
  },
  { immediate: true },
);

function addPairRow() {
  const choices = availableSetChoices.value;
  if (!choices.length) return;
  const existingKeys = new Set(
    set22Pairs.value.map(row => (row.a <= row.b ? `${row.a}\0${row.b}` : `${row.b}\0${row.a}`)),
  );
  let nextA = choices[0].id;
  let nextB = choices[1]?.id ?? choices[0].id;
  outer: for (let i = 0; i < choices.length; i++) {
    for (let j = i + 1; j < choices.length; j++) {
      const a = choices[i].id;
      const b = choices[j].id;
      const key = a <= b ? `${a}\0${b}` : `${b}\0${a}`;
      if (!existingKeys.has(key)) {
        nextA = a;
        nextB = b;
        break outer;
      }
    }
  }
  set22Pairs.value.push({ id: nextPairRowId++, a: nextA, b: nextB });
}

function removePairRow(index: number) {
  if (set22Pairs.value.length <= 1) return;
  set22Pairs.value.splice(index, 1);
}

function toggleMainStat(slot: VariableMainSlot, stat: StatKey) {
  const current = mainStatFilters[slot];
  if (current.includes(stat)) {
    mainStatFilters[slot] = current.filter(entry => entry !== stat);
  } else {
    mainStatFilters[slot] = [...current, stat];
  }
}

function clearSlotMainStats(slot: VariableMainSlot) {
  mainStatFilters[slot] = [];
}

const currentFilter = computed<OptimizerInventoryFilter>(() => {
  const effectiveMinLevel = onlyMaxLevel.value ? 20 : minLevelSelect.value;
  return {
    ...(effectiveMinLevel > 0 ? { minLevel: effectiveMinLevel } : {}),
    fiveStarOnly: fiveStarOnly.value,
    excludeEquippedByOthers: excludeEquippedByOthers.value,
    favoritesOnly: favoritesOnly.value,
    mainStats: {
      ...(mainStatFilters.sands.length ? { sands: [...mainStatFilters.sands] } : {}),
      ...(mainStatFilters.goblet.length ? { goblet: [...mainStatFilters.goblet] } : {}),
      ...(mainStatFilters.circlet.length ? { circlet: [...mainStatFilters.circlet] } : {}),
    },
  };
});

const previewCandidateCount = computed(() => {
  const main = effectiveArtifactMain.value;
  if (!main) return 0;
  return filterOptimizationCandidates({
    inventory: physicalInventory.value,
    artifactMain: main,
    filter: currentFilter.value,
    equippedByOthersIds: props.equippedByOthersIds,
    favoriteIds: props.favoriteIds,
  }).length;
});

function parseStatConstraints(): OptimizerStatConstraints | undefined {
  const next: OptimizerStatConstraints = {};
  let hasAny = false;
  for (const field of statConstraintFields) {
    const raw = statConstraintInputs[field.key].trim();
    if (!raw) continue;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < 0) continue;
    next[field.key] = parsed * field.scale;
    hasAny = true;
  }
  return hasAny ? next : undefined;
}

const resolvedSetConstraint = computed<OptimizerSetConstraint | null>(() => {
  if (setMode.value === 'set4') {
    if (!set4Id.value) return null;
    return { mode: 'set4', setId: set4Id.value };
  }
  const seen = new Set<string>();
  const pairs: [string, string][] = [];
  for (const row of set22Pairs.value) {
    if (!row.a || !row.b) continue;
    const normalized: [string, string] = row.a <= row.b ? [row.a, row.b] : [row.b, row.a];
    const key = `${normalized[0]}\0${normalized[1]}`;
    if (seen.has(key)) continue;
    seen.add(key);
    pairs.push(normalized);
  }
  if (!pairs.length) return null;
  return { mode: 'set22', pairs };
});

const canOptimize = computed(() =>
  Boolean(props.document?.recordId && activeActor.value?.build && resolvedSetConstraint.value),
);

async function startOptimization() {
  const doc = props.document;
  const setConstraint = resolvedSetConstraint.value;
  if (!doc?.recordId || !activeActor.value?.build || !setConstraint) return;

  const statConstraints = parseStatConstraints();
  const limit = Math.min(100, Math.max(2, Math.floor(Number(prefilterLimitPerBucket.value) || 10)));
  const options: ArtifactOptimizationOptions = {
    setConstraint,
    ...(statConstraints ? { statConstraints } : {}),
    searchMode: searchMode.value,
    ...(searchMode.value === 'heuristic-prefilter' ? { prefilterLimitPerBucket: limit } : {}),
    topK: 10,
    filter: currentFilter.value,
  };

  await optimize({
    document: doc,
    inventory: physicalInventory.value,
    actorId: targetActorId.value,
    equippedByOthersIds: props.equippedByOthersIds,
    favoriteIds: props.favoriteIds,
    options,
  });
}

function cancelOptimization() {
  cancel();
}

const progressPercent = computed(() => {
  const ratio = progress.value?.ratio ?? 0;
  if (!Number.isFinite(ratio)) return 0;
  return Math.max(0, Math.min(100, Math.round(ratio * 100)));
});

const progressPhaseLabel = computed(() => {
  const phase = progress.value?.phase;
  if (phase === 'pre-check') return '预筛校验';
  if (phase === 'searching') return '分支搜索';
  if (phase === 'completed') return '结果重评';
  return '准备中';
});

const integerFormatter = new Intl.NumberFormat('zh-CN', { useGrouping: true, maximumFractionDigits: 0 });
function formatCount(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '0';
  return integerFormatter.format(value);
}

function formatSignedDelta(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return '—';
  const sign = value > 0 ? '+' : '';
  return `${sign}${formatExpected(value)}`;
}

function formatSignedPercent(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return '—';
  const pct = value * 100;
  const normalized = Math.abs(pct) < 0.005 ? 0 : pct;
  const sign = normalized > 0 ? '+' : '';
  return `${sign}${normalized.toFixed(2)}%`;
}

function exactDamageTooltip(value: number | null | undefined): string | undefined {
  if (value == null || !Number.isFinite(value)) return undefined;
  return `精确值：${damageNumber(value)}`;
}

function exactDeltaTooltip(candidate: OptimizationCandidateView): string | undefined {
  if (candidate.baselineDamage == null || candidate.delta == null || candidate.deltaPercent == null) {
    return undefined;
  }
  const sign = candidate.delta > 0 ? '+' : '';
  return `基准 ${damageNumber(candidate.baselineDamage)}，差值 ${sign}${damageNumber(candidate.delta)}（${formatSignedPercent(candidate.deltaPercent)}）`;
}

function exactStatTooltip(stat: StatKey, value: number | null | undefined): string | undefined {
  if (value == null || !Number.isFinite(value)) return undefined;
  return `精确值：${formatExactStatValue(stat, value)}`;
}

function formatCandidateSetSummary(setCounts: Record<string, number>): string {
  const entries = Object.entries(setCounts)
    .filter(([id, count]) => id !== 'none' && count > 0)
    .sort((a, b) => b[1] - a[1]);
  const four = entries.find(([, count]) => count >= 4);
  if (four) {
    const name = setNameMap.value.get(four[0]) ?? four[0];
    return `${name} 4件套`;
  }
  const pairs = entries.filter(([, count]) => count >= 2).slice(0, 2);
  if (pairs.length >= 2) {
    return pairs
      .map(([id]) => `${setNameMap.value.get(id) ?? id} 2件`)
      .join(' + ');
  }
  if (pairs.length === 1) {
    return `${setNameMap.value.get(pairs[0][0]) ?? pairs[0][0]} 2件`;
  }
  return '散件组合';
}

function orderedPieces(pieces: readonly AccountArtifact[]): AccountArtifact[] {
  const bySlot = new Map(pieces.map(piece => [piece.slot, piece]));
  return accountSlots.flatMap(slot => {
    const item = bySlot.get(slot);
    return item ? [item] : [];
  });
}

function pieceMainValue(item: AccountArtifact): number | undefined {
  return item.real ? artifactMainValue(item, effectiveArtifactMain.value) : undefined;
}

function pieceMainText(item: AccountArtifact): string {
  if (!item.real) return '—';
  return formatGameStat(item.real.mainStat, pieceMainValue(item), false);
}

function pieceMainTooltip(item: AccountArtifact): string | undefined {
  if (!item.real) return undefined;
  const val = pieceMainValue(item);
  return val !== undefined ? `精确值：${formatExactStatValue(item.real.mainStat, val)}` : undefined;
}

function pieceSubTooltip(sub: { stat: StatKey; value: number }): string | undefined {
  return `精确值：${formatExactStatValue(sub.stat, sub.value)}`;
}

function deltaToneClass(delta: number | null): string {
  if (delta == null || !Number.isFinite(delta)) return '';
  if (delta > 0) return 'is-positive';
  if (delta < 0) return 'is-negative';
  return 'is-neutral';
}

const emptyStateTitle = computed(() => {
  if (!result.value) return '';
  if (result.value.status === 'aborted') return '已停止计算';
  if (result.value.status === 'unsupported') return '暂不支持当前优化目标';
  return '未找到满足条件的圣遗物组合';
});

const effectiveBaselineDisplay = computed(() =>
  result.value?.baselineDamage ?? props.baselineExpectedDamage ?? null,
);
</script>

<template>
  <section class="library-section optimizer-panel" aria-label="圣遗物优化">
    <header class="optimizer-head">
      <div class="optimizer-title-group">
        <h2>圣遗物优化</h2>
        <span class="objective-badge">优化目标：期望伤害</span>
        <span
          v-if="effectiveBaselineDisplay !== null"
          class="baseline-badge"
          :title="exactDamageTooltip(effectiveBaselineDisplay)"
        >当前基准 {{ formatExpected(effectiveBaselineDisplay) }}</span>
      </div>
      <div class="optimizer-head-actions">
        <button
          v-if="result && !running"
          type="button"
          class="ui-action soft"
          data-accent="hydro"
          data-size="md"
          @click="clear"
        >清空结果</button>
        <button
          v-if="running"
          type="button"
          class="ui-action"
          data-accent="pyro"
          @click="cancelOptimization"
        >停止计算</button>
        <button
          v-else
          type="button"
          class="ui-action"
          data-accent="anemo"
          :disabled="!canOptimize"
          @click="startOptimization"
        >开始优化</button>
      </div>
    </header>

    <div class="optimizer-config">
      <section class="config-block" aria-label="套装限定">
        <div class="config-block-head">
          <h3>套装限定</h3>
          <ChoiceGroup
            joined
            small
            tone="anemo"
            label="套装限定模式"
            :model-value="setMode"
            :options="setModeOptions"
            @update:model-value="setMode = $event as SetConstraintMode"
          />
        </div>

        <div v-if="setMode === 'set4'" class="set4-row">
          <GameIcon
            v-if="set4Id"
            kind="artifacts"
            :id="set4Id"
            :size="36"
            class="set-preview-icon"
          />
          <select
            v-model="set4Id"
            class="ui-control"
            aria-label="指定 4 件套"
          >
            <option
              v-for="choice in availableSetChoices"
              :key="choice.id"
              :value="choice.id"
            >{{ setOptionLabel(choice) }}</option>
          </select>
        </div>

        <div v-else class="set22-list">
          <div
            v-for="(row, index) in set22Pairs"
            :key="row.id"
            class="set22-row"
          >
            <div class="set22-pick">
              <GameIcon
                v-if="row.a"
                kind="artifacts"
                :id="row.a"
                :size="32"
                class="set-preview-icon"
              />
              <select
                v-model="row.a"
                class="ui-control"
                :aria-label="`第 ${index + 1} 组套装 A`"
              >
                <option
                  v-for="choice in availableSetChoices"
                  :key="choice.id"
                  :value="choice.id"
                >{{ setOptionLabel(choice) }}</option>
              </select>
            </div>
            <span class="pair-join-tag">2件 +</span>
            <div class="set22-pick">
              <GameIcon
                v-if="row.b"
                kind="artifacts"
                :id="row.b"
                :size="32"
                class="set-preview-icon"
              />
              <select
                v-model="row.b"
                class="ui-control"
                :aria-label="`第 ${index + 1} 组套装 B`"
              >
                <option
                  v-for="choice in availableSetChoices"
                  :key="choice.id"
                  :value="choice.id"
                >{{ setOptionLabel(choice) }}</option>
              </select>
            </div>
            <span class="pair-join-tag">2件</span>
            <button
              type="button"
              class="ui-action soft"
              data-accent="pyro"
              data-size="md"
              :disabled="set22Pairs.length <= 1"
              :aria-label="`删除第 ${index + 1} 组 2+2 组合`"
              @click="removePairRow(index)"
            >删除</button>
          </div>
          <div class="set22-actions">
            <button
              type="button"
              class="ui-action soft"
              data-accent="anemo"
              data-size="md"
              @click="addPairRow"
            >添加 2+2 组合</button>
          </div>
        </div>
      </section>

      <section class="config-block" aria-label="主词条筛选">
        <div class="config-block-head">
          <h3>主词条筛选</h3>
        </div>
        <div class="main-filter-grid">
          <div
            v-for="slotCfg in variableSlotConfigs"
            :key="slotCfg.slot"
            class="main-filter-row"
          >
            <span class="slot-filter-label">{{ slotCfg.label }}</span>
            <div
              class="main-chip-group"
              role="group"
              :aria-label="`${slotCfg.label}主词条`"
            >
              <button
                type="button"
                class="main-chip"
                :aria-pressed="mainStatFilters[slotCfg.slot].length === 0"
                @click="clearSlotMainStats(slotCfg.slot)"
              >不限</button>
              <button
                v-for="stat in slotCfg.stats"
                :key="stat"
                type="button"
                class="main-chip"
                :aria-pressed="mainStatFilters[slotCfg.slot].includes(stat)"
                @click="toggleMainStat(slotCfg.slot, stat)"
              >
                <StatLabel :stat="stat" icon-only :size="16" />
                <StatLabel :stat="stat" short />
              </button>
            </div>
          </div>
        </div>
      </section>

      <section class="config-block" aria-label="面板下限约束">
        <div class="config-block-head">
          <h3>面板下限</h3>
        </div>
        <div class="stat-constraints-grid">
          <label
            v-for="field in statConstraintFields"
            :key="field.key"
            class="constraint-field"
          >
            <span class="constraint-label">{{ field.label }}</span>
            <span class="constraint-input-box ui-control">
              <input
                v-model="statConstraintInputs[field.key]"
                type="number"
                min="0"
                step="any"
                placeholder="不限"
                autocomplete="off"
                :aria-label="`${field.label}下限`"
              >
              <b v-if="field.unit" class="constraint-unit" aria-hidden="true">{{ field.unit }}</b>
            </span>
          </label>
        </div>
      </section>

      <section class="config-block" aria-label="背包范围与搜索算法">
        <div class="config-block-head">
          <h3>背包范围与搜索算法</h3>
          <span
            class="candidate-count-badge"
            :class="{ 'is-low': previewCandidateCount < 5 }"
          >候选圣遗物 {{ formatCount(previewCandidateCount) }} 件</span>
        </div>

        <div class="scope-and-mode-grid">
          <div class="scope-toggles" role="group" aria-label="背包过滤开关">
            <label class="toggle-item">
              <input v-model="onlyMaxLevel" type="checkbox">
              <span>仅满级（+20）</span>
            </label>
            <label class="toggle-item">
              <input v-model="fiveStarOnly" type="checkbox">
              <span>仅 5 星</span>
            </label>
            <label class="toggle-item">
              <input v-model="excludeEquippedByOthers" type="checkbox">
              <span>排除他人已穿戴</span>
            </label>
            <label class="toggle-item">
              <input v-model="favoritesOnly" type="checkbox">
              <span>仅收藏</span>
            </label>
          </div>

          <div class="scope-selects">
            <label class="inline-select-field">
              <span>最低强化等级</span>
              <select
                v-model.number="minLevelSelect"
                class="ui-control"
                :disabled="onlyMaxLevel"
                aria-label="最低强化等级"
              >
                <option
                  v-for="opt in minLevelOptions"
                  :key="opt.value"
                  :value="opt.value"
                >{{ opt.label }}</option>
              </select>
            </label>

            <div class="search-mode-field">
              <span class="field-caption">搜索算法模式</span>
              <div class="search-mode-controls">
                <ChoiceGroup
                  joined
                  small
                  tone="hydro"
                  label="搜索算法模式"
                  :model-value="searchMode"
                  :options="searchModeOptions"
                  @update:model-value="searchMode = $event as OptimizerSearchMode"
                />
                <label
                  v-if="searchMode === 'heuristic-prefilter'"
                  class="prefilter-limit-field"
                >
                  <span>每桶上限</span>
                  <input
                    v-model.number="prefilterLimitPerBucket"
                    type="number"
                    min="2"
                    max="100"
                    step="1"
                    class="ui-control"
                    aria-label="每桶保留上限"
                  >
                </label>
              </div>
            </div>
          </div>
        </div>
      </section>
    </div>

    <section v-if="running" class="optimizer-progress" aria-label="优化计算进度">
      <div class="progress-head">
        <span class="progress-phase" role="status">{{ progressPhaseLabel }}</span>
        <strong class="progress-percent">{{ progressPercent }}%</strong>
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
      <dl class="progress-metrics">
        <div class="progress-metric">
          <dt>已求值节点</dt>
          <dd>{{ formatCount(progress?.evaluated ?? 0) }}</dd>
        </div>
        <div class="progress-metric">
          <dt>剪枝节点</dt>
          <dd>{{ formatCount(progress?.pruned ?? 0) }}</dd>
        </div>
        <div class="progress-metric">
          <dt>当前最优期望</dt>
          <dd class="is-accent">{{ progress?.bestScore ? formatExpected(progress.bestScore) : '—' }}</dd>
        </div>
      </dl>
    </section>

    <p v-if="error" class="optimizer-alert is-error" role="alert">{{ error }}</p>

    <p
      v-if="result?.hasNonMonotonicWarning"
      class="optimizer-alert is-warning"
      role="status"
    >{{ result.message || '检测到非单调效果，精确分支定界已关闭上界剪枝，可切换启发式高速预筛加速。' }}</p>

    <div
      v-if="result && result.status !== 'completed'"
      class="optimizer-empty-state"
      :role="result.status === 'unsupported' ? 'alert' : 'status'"
    >
      <h3>{{ emptyStateTitle }}</h3>
      <p v-if="result.message">{{ result.message }}</p>
    </div>

    <section
      v-else-if="result && result.status === 'completed' && result.candidates.length"
      class="optimizer-results"
      aria-label="优化结果列表"
    >
      <div class="results-summary-bar">
        <h3>Top-{{ result.candidates.length }} 候选方案</h3>
        <div class="results-stats">
          <span class="stat-pill">耗时 {{ formatCount(result.stats.elapsedMs) }} ms</span>
          <span class="stat-pill">求值 {{ formatCount(result.stats.evaluated) }} 次</span>
          <span class="stat-pill">剪枝 {{ formatCount(result.stats.pruned) }} 次</span>
        </div>
      </div>

      <ol class="candidate-list">
        <li
          v-for="candidate in result.candidates"
          :key="candidate.key"
          class="candidate-card"
          :class="{ 'is-top1': candidate.rank === 1 }"
        >
          <header class="candidate-header">
            <div class="candidate-identity">
              <span class="rank-badge" :class="{ 'is-top1': candidate.rank === 1 }">第 {{ candidate.rank }} 名</span>
              <ArtifactSetSummary :artifacts="candidate.pieces" :size="48" />
              <div class="candidate-set-meta">
                <strong class="candidate-set-name">{{ formatCandidateSetSummary(candidate.setCounts) }}</strong>
              </div>
            </div>

            <div class="candidate-damage-group">
              <div class="damage-readout">
                <span class="readout-label">期望伤害</span>
                <strong
                  class="candidate-damage"
                  :title="exactDamageTooltip(candidate.expectedDamage)"
                >{{ formatExpected(candidate.expectedDamage) }}</strong>
              </div>
              <div v-if="candidate.delta !== null && candidate.deltaPercent !== null" class="damage-readout">
                <span class="readout-label">较当前基准</span>
                <strong
                  class="candidate-delta"
                  :class="deltaToneClass(candidate.delta)"
                  :title="exactDeltaTooltip(candidate)"
                >{{ formatSignedDelta(candidate.delta) }}（{{ formatSignedPercent(candidate.deltaPercent) }}）</strong>
              </div>
            </div>
          </header>

          <dl class="candidate-panel-stats" aria-label="关键面板摘要">
            <div
              v-for="statItem in panelStatOrder"
              :key="statItem.key"
              class="panel-stat-cell"
              :title="exactStatTooltip(statItem.stat, candidate.panel[statItem.key])"
            >
              <dt>
                <StatLabel :stat="statItem.stat" icon-only :size="16" />
                <span>{{ statItem.label }}</span>
              </dt>
              <dd>{{ formatGameStat(statItem.stat, candidate.panel[statItem.key], false) }}</dd>
            </div>
          </dl>

          <ul class="candidate-pieces" aria-label="五件圣遗物详情">
            <li
              v-for="piece in orderedPieces(candidate.pieces)"
              :key="piece.id"
              class="piece-item"
            >
              <div class="piece-top">
                <ArtifactPortrait
                  :item="piece"
                  :size="56"
                  main
                  :favorite="favoriteLevels?.[piece.id] ?? 0"
                  transparent-badges
                />
                <div class="piece-main-info">
                  <span class="piece-slot-name">{{ accountSlotLabels[piece.slot] }}</span>
                  <div v-if="piece.real" class="piece-main-stat">
                    <StatLabel :stat="piece.real.mainStat" short />
                    <strong :title="pieceMainTooltip(piece)">{{ pieceMainText(piece) }}</strong>
                  </div>
                </div>
              </div>
              <ul v-if="piece.real?.substats.length" class="piece-substats">
                <li
                  v-for="sub in piece.real.substats"
                  :key="sub.stat"
                  class="piece-sub-row"
                  :title="pieceSubTooltip(sub)"
                >
                  <StatLabel :stat="sub.stat" short />
                  <span>{{ formatGameStat(sub.stat, sub.value, false) }}</span>
                </li>
              </ul>
            </li>
          </ul>

          <footer class="candidate-actions">
            <button
              type="button"
              class="ui-action soft"
              data-accent="hydro"
              data-size="md"
              @click="emit('compare', candidate, result)"
            >归因对比</button>
            <button
              type="button"
              class="ui-action"
              data-accent="anemo"
              data-size="md"
              @click="emit('apply', candidate, result)"
            >应用到计算器</button>
            <button
              type="button"
              class="ui-action soft"
              data-accent="anemo"
              data-size="md"
              @click="emit('save-combination', candidate, result)"
            >存为圣遗物组合</button>
            <button
              type="button"
              class="ui-action soft"
              data-accent="electro"
              data-size="md"
              @click="emit('save-loadout', candidate, result)"
            >存为角色配置</button>
          </footer>
        </li>
      </ol>
    </section>
  </section>
</template>

<style scoped>
.optimizer-panel {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 14px;
  min-width: 0;
}

.optimizer-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 12px;
  min-width: 0;
}

.optimizer-title-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 10px;
  min-width: 0;
}

.optimizer-title-group h2 {
  margin: 0;
  font-size: var(--font-control);
  font-weight: 700;
}

.objective-badge,
.baseline-badge,
.candidate-count-badge,
.stat-pill {
  display: inline-flex;
  align-items: center;
  min-height: var(--control-height-sm);
  padding: 0 8px;
  border-radius: var(--control-radius);
  font-size: var(--font-body);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.objective-badge {
  background: var(--element-anemo-light);
  color: var(--element-anemo-deep);
}

.baseline-badge,
.stat-pill {
  background: var(--surface);
  border: 1px solid var(--line);
  color: var(--ink);
}

.candidate-count-badge {
  background: var(--element-hydro-light);
  color: var(--element-hydro-deep);
}

.candidate-count-badge.is-low {
  background: var(--element-geo-light);
  color: var(--element-geo-deep);
}

.optimizer-head-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.optimizer-config {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
  padding-top: 12px;
  border-top: 1px solid var(--line);
  min-width: 0;
}

.config-block {
  display: grid;
  gap: 10px;
  padding: 12px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface);
  min-width: 0;
}

.config-block-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  min-width: 0;
}

.config-block-head h3 {
  margin: 0;
  color: var(--ink);
  font-size: var(--font-body);
  font-weight: 700;
}

.set4-row {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.set4-row select {
  flex: 1 1 auto;
  min-width: 0;
}

.set-preview-icon {
  flex: none;
}

.set22-list {
  display: grid;
  gap: 8px;
  min-width: 0;
}

.set22-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr) auto auto;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.set22-pick {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.set22-pick select {
  flex: 1 1 auto;
  min-width: 0;
}

.pair-join-tag {
  color: var(--muted);
  font-size: var(--font-body);
  font-weight: 700;
  white-space: nowrap;
}

.set22-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.main-filter-grid {
  display: grid;
  gap: 10px;
  min-width: 0;
}

.main-filter-row {
  display: grid;
  grid-template-columns: 64px minmax(0, 1fr);
  align-items: start;
  gap: 8px 10px;
  min-width: 0;
}

.slot-filter-label {
  display: inline-flex;
  align-items: center;
  min-height: var(--control-height-md);
  color: var(--muted);
  font-size: var(--font-body);
  font-weight: 700;
  white-space: nowrap;
}

.main-chip-group {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}

.main-chip {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: var(--control-height-md);
  min-height: var(--control-height-md);
  padding: 0 10px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface-raised);
  color: var(--muted);
  font-size: var(--font-body);
  font-weight: 600;
  white-space: nowrap;
}

.main-chip[aria-pressed='true'] {
  border-color: var(--element-anemo-primary);
  background: var(--element-anemo-light);
  color: var(--element-anemo-deep);
  font-weight: 700;
}

.stat-constraints-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 148px), 1fr));
  gap: 8px 10px;
  min-width: 0;
}

.constraint-field {
  display: grid;
  gap: 5px;
  min-width: 0;
}

.constraint-label {
  color: var(--muted);
  font-size: var(--font-body);
  font-weight: 600;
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

.scope-and-mode-grid {
  display: grid;
  gap: 10px;
  min-width: 0;
}

.scope-toggles {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 16px;
  min-width: 0;
}

.toggle-item {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: var(--control-height-md);
  color: var(--ink);
  font-size: var(--font-body);
  font-weight: 600;
  cursor: pointer;
}

.scope-selects {
  display: grid;
  grid-template-columns: minmax(170px, 220px) minmax(0, 1fr);
  align-items: end;
  gap: 10px 14px;
  min-width: 0;
}

.inline-select-field,
.search-mode-field {
  display: grid;
  gap: 6px;
  min-width: 0;
}

.inline-select-field span,
.field-caption {
  color: var(--muted);
  font-size: var(--font-body);
  font-weight: 600;
}

.search-mode-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
  min-width: 0;
}

.search-mode-controls :deep(.choice-group) {
  flex: 1 1 240px;
  max-width: 340px;
  min-width: 0;
}

.prefilter-limit-field {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.prefilter-limit-field span {
  color: var(--muted);
  font-size: var(--font-body);
  font-weight: 600;
  white-space: nowrap;
}

.prefilter-limit-field input {
  width: 76px;
  text-align: center;
  font-variant-numeric: tabular-nums;
}

.optimizer-progress {
  display: grid;
  gap: 10px;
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
  color: var(--element-hydro-deep);
  font-size: var(--font-control);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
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

.progress-metrics {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
  margin: 0;
  min-width: 0;
}

.progress-metric {
  display: grid;
  gap: 2px;
  padding: 6px 8px;
  border-radius: var(--control-radius);
  background: var(--surface-raised);
  min-width: 0;
}

.progress-metric dt {
  color: var(--muted);
  font-size: var(--font-body);
}

.progress-metric dd {
  margin: 0;
  color: var(--ink);
  font-size: var(--font-control);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}

.progress-metric dd.is-accent {
  color: var(--element-anemo-deep);
}

.optimizer-alert {
  margin: 0;
  padding: 10px 12px;
  border-radius: var(--control-radius);
  font-size: var(--font-body);
  font-weight: 600;
  overflow-wrap: anywhere;
}

.optimizer-alert.is-error {
  border: 1px solid color-mix(in srgb, var(--element-pyro-primary) 45%, var(--line));
  background: var(--element-pyro-light);
  color: var(--element-pyro-deep);
}

.optimizer-alert.is-warning {
  border: 1px solid color-mix(in srgb, var(--element-geo-primary) 50%, var(--line));
  background: var(--element-geo-light);
  color: var(--element-geo-deep);
}

.optimizer-empty-state {
  display: grid;
  gap: 6px;
  padding: 20px 16px;
  border: 1px dashed var(--line);
  border-radius: var(--control-radius);
  background: var(--surface);
  text-align: center;
}

.optimizer-empty-state h3 {
  margin: 0;
  font-size: var(--font-control);
  font-weight: 700;
  color: var(--ink);
}

.optimizer-empty-state p {
  margin: 0;
  font-size: var(--font-body);
  color: var(--muted);
}

.optimizer-results {
  display: grid;
  gap: 12px;
  padding-top: 12px;
  border-top: 1px solid var(--line);
  min-width: 0;
}

.results-summary-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  min-width: 0;
}

.results-summary-bar h3 {
  margin: 0;
  font-size: var(--font-control);
  font-weight: 700;
}

.results-stats {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.candidate-list {
  display: grid;
  gap: 12px;
  margin: 0;
  padding: 0;
  list-style: none;
  min-width: 0;
}

.candidate-card {
  display: grid;
  gap: 12px;
  padding: 12px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--surface);
  min-width: 0;
}

.candidate-card.is-top1 {
  border-color: var(--element-anemo-primary);
  box-shadow: inset 0 2px 0 var(--element-anemo-primary);
}

.candidate-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 16px;
  min-width: 0;
}

.candidate-identity {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.rank-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: var(--control-height-sm);
  padding: 0 8px;
  border-radius: var(--control-radius);
  border: 1px solid var(--line);
  background: var(--surface-raised);
  color: var(--ink);
  font-size: var(--font-body);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.rank-badge.is-top1 {
  border-color: var(--element-anemo-primary);
  background: var(--element-anemo-light);
  color: var(--element-anemo-deep);
}

.candidate-set-meta {
  display: grid;
  gap: 2px;
  min-width: 0;
}

.candidate-set-name {
  font-size: var(--font-control);
  font-weight: 700;
  color: var(--ink);
  overflow-wrap: anywhere;
}

.candidate-damage-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 18px;
  min-width: 0;
}

.damage-readout {
  display: grid;
  gap: 2px;
  min-width: 0;
}

.readout-label {
  color: var(--muted);
  font-size: var(--font-body);
}

.candidate-damage {
  color: var(--element-anemo-deep);
  font-size: var(--font-dialog);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.candidate-delta {
  font-size: var(--font-body);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.candidate-delta.is-positive {
  color: var(--element-anemo-deep);
}

.candidate-delta.is-negative {
  color: var(--element-pyro-deep);
}

.candidate-delta.is-neutral {
  color: var(--muted);
}

.candidate-panel-stats {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: 8px;
  margin: 0;
  padding: 8px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface-raised);
  min-width: 0;
}

.panel-stat-cell {
  display: grid;
  gap: 2px;
  min-width: 0;
}

.panel-stat-cell dt {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--muted);
  font-size: var(--font-body);
  white-space: nowrap;
}

.panel-stat-cell dd {
  margin: 0;
  color: var(--ink);
  font-size: var(--font-body);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.candidate-pieces {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
  min-width: 0;
}

.piece-item {
  display: grid;
  align-content: start;
  gap: 8px;
  padding: 8px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface-raised);
  min-width: 0;
}

.piece-top {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.piece-main-info {
  display: grid;
  gap: 2px;
  min-width: 0;
}

.piece-slot-name {
  color: var(--muted);
  font-size: var(--font-body);
}

.piece-main-stat {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  color: var(--element-geo-deep);
  font-size: var(--font-body);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.piece-substats {
  display: grid;
  gap: 3px;
  margin: 0;
  padding: 6px 0 0;
  border-top: 1px solid var(--line);
  list-style: none;
  min-width: 0;
}

.piece-sub-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  color: var(--ink);
  font-size: var(--font-body);
  font-variant-numeric: tabular-nums;
  min-width: 0;
}

.piece-sub-row span:last-child {
  font-weight: 700;
  white-space: nowrap;
}

.candidate-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
  min-width: 0;
}

@media (max-width: 1080px) {
  .candidate-panel-stats {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }

  .candidate-pieces {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}

@media (max-width: 720px) {
  .set22-row {
    grid-template-columns: minmax(0, 1fr);
    padding: 8px;
    border: 1px solid var(--line);
    border-radius: var(--control-radius);
    background: var(--surface-raised);
  }

  .main-filter-row {
    grid-template-columns: minmax(0, 1fr);
    gap: 6px;
  }

  .scope-selects {
    grid-template-columns: minmax(0, 1fr);
  }

  .progress-metrics {
    grid-template-columns: minmax(0, 1fr);
  }

  .candidate-panel-stats {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .candidate-pieces {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 480px) {
  .candidate-pieces {
    grid-template-columns: minmax(0, 1fr);
  }

  .candidate-actions {
    justify-content: stretch;
  }

  .candidate-actions .ui-action {
    flex: 1 1 136px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .progress-track > i {
    transition: none;
  }
}
</style>
