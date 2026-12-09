<script setup lang="ts">
import { computed, onMounted, reactive, ref, shallowRef, watch } from 'vue';
import type { OptimizerSearchMode } from '@leyline/engine';
import type { Build, DamageCalculatorDocument, StatKey } from '@leyline/schema';
import { useArtifactOptimizer } from '../../composables/use-artifact-optimizer';
import type { AccountArtifact } from '../../domain/account/account';
import { loadAccountGameData } from '../../domain/account/account-presentation';
import { filterOptimizationCandidates } from '../../domain/analysis/optimization';
import type {
  ArtifactOptimizationOptions,
  ArtifactOptimizationResult,
  OptimizationCandidateView,
  OptimizerInventoryFilter,
} from '../../domain/analysis/types';
import { compareReleaseNewest, releaseMetadata } from '../../domain/shared/catalog-release';
import OptimizerConstraintsForm from './OptimizerConstraintsForm.vue';
import OptimizerResultsList from './OptimizerResultsList.vue';
import OptimizerRunHeader from './OptimizerRunHeader.vue';
import {
  cleanArtifactSetName,
  computeInitialSetDefaults,
  nextUnusedPair,
  parseStatConstraints,
  resolveSetConstraint,
  type ConstraintFieldKey,
  type OptimizerSetOption,
  type SetChoiceOption,
  type SetConstraintMode,
  type SetPairRow,
  type VariableMainSlot,
} from './optimizer-helpers';

export type { OptimizerSetOption } from './optimizer-helpers';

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

const availableSetChoices = computed<SetChoiceOption[]>(() => {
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

function initializeDefaultsFromActor() {
  const defaults = computeInitialSetDefaults(availableSetChoices.value, activeActor.value?.build);
  if (!defaults) return;
  setMode.value = defaults.mode;
  set4Id.value = defaults.set4Id;
  set22Pairs.value = [{ id: nextPairRowId++, a: defaults.pair.a, b: defaults.pair.b }];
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

function updatePairRow(index: number, side: 'a' | 'b', value: string) {
  const row = set22Pairs.value[index];
  if (row) row[side] = value;
}

function addPairRow() {
  const pair = nextUnusedPair(availableSetChoices.value, set22Pairs.value);
  if (!pair) return;
  set22Pairs.value.push({ id: nextPairRowId++, a: pair.a, b: pair.b });
}

function removePairRow(index: number) {
  if (set22Pairs.value.length <= 1) return;
  set22Pairs.value.splice(index, 1);
}

function toggleMainStat(slot: VariableMainSlot, stat: StatKey) {
  const current = mainStatFilters[slot];
  mainStatFilters[slot] = current.includes(stat)
    ? current.filter(entry => entry !== stat)
    : [...current, stat];
}

function clearSlotMainStats(slot: VariableMainSlot) {
  mainStatFilters[slot] = [];
}

function updateStatConstraint(key: ConstraintFieldKey, value: string) {
  statConstraintInputs[key] = value;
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

const resolvedSetConstraint = computed(() =>
  resolveSetConstraint(setMode.value, set4Id.value, set22Pairs.value),
);

const canOptimize = computed(() =>
  Boolean(props.document?.recordId && activeActor.value?.build && resolvedSetConstraint.value),
);

const effectiveBaselineDisplay = computed(() =>
  result.value?.baselineDamage ?? props.baselineExpectedDamage ?? null,
);

async function startOptimization() {
  const doc = props.document;
  const setConstraint = resolvedSetConstraint.value;
  if (!doc?.recordId || !activeActor.value?.build || !setConstraint) return;

  const statConstraints = parseStatConstraints(statConstraintInputs);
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
</script>

<template>
  <section class="library-section optimizer-panel" aria-label="圣遗物优化">
    <OptimizerRunHeader
      v-model:only-max-level="onlyMaxLevel"
      v-model:five-star-only="fiveStarOnly"
      v-model:exclude-equipped-by-others="excludeEquippedByOthers"
      v-model:favorites-only="favoritesOnly"
      v-model:min-level-select="minLevelSelect"
      v-model:search-mode="searchMode"
      v-model:prefilter-limit-per-bucket="prefilterLimitPerBucket"
      :effective-baseline-display="effectiveBaselineDisplay"
      :has-result="Boolean(result)"
      :running="running"
      :can-optimize="canOptimize"
      :preview-candidate-count="previewCandidateCount"
      :progress="progress"
      :error="error"
      :has-non-monotonic-warning="Boolean(result?.hasNonMonotonicWarning)"
      :warning-message="result?.message"
      @clear="clear"
      @cancel="cancel"
      @start="startOptimization"
    >
      <OptimizerConstraintsForm
        v-model:set-mode="setMode"
        v-model:set4-id="set4Id"
        :set22-pairs="set22Pairs"
        :available-set-choices="availableSetChoices"
        :main-stat-filters="mainStatFilters"
        :stat-constraint-inputs="statConstraintInputs"
        @update-pair="updatePairRow"
        @add-pair="addPairRow"
        @remove-pair="removePairRow"
        @toggle-main-stat="toggleMainStat"
        @clear-slot-main-stats="clearSlotMainStats"
        @update-stat-constraint="updateStatConstraint"
      />
    </OptimizerRunHeader>

    <OptimizerResultsList
      :result="result"
      :set-name-map="setNameMap"
      :artifact-main="effectiveArtifactMain"
      :favorite-levels="favoriteLevels"
      @compare="(candidate, res) => emit('compare', candidate, res)"
      @apply="(candidate, res) => emit('apply', candidate, res)"
      @save-combination="(candidate, res) => emit('save-combination', candidate, res)"
      @save-loadout="(candidate, res) => emit('save-loadout', candidate, res)"
    />
  </section>
</template>

<style scoped>
.optimizer-panel {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 14px;
  min-width: 0;
}
</style>
