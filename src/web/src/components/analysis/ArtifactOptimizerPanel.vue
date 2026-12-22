<script setup lang="ts">
import { computed, onMounted, reactive, ref, shallowRef, watch } from 'vue';
import {
  inferFixedSetConstraint,
  type OptimizerSearchMode,
  type OptimizerSetConstraint,
} from '@leyline/engine';
import type { Build, DamageCalculatorDocument, StatKey } from '@leyline/schema';
import { useArtifactOptimizer } from '../../composables/analysis/use-artifact-optimizer';
import type { AccountArtifact, AccountCharacter } from '../../domain/account/account';
import { loadAccountGameData } from '../../domain/account/account-presentation';
import { collectEquippedOutsideTeamIds, filterOptimizationCandidates } from '../../domain/analysis/optimization';
import type {
  ArtifactOptimizationOptions,
  ArtifactOptimizationResult,
  OptimizationCandidateView,
  OptimizerInventoryFilter,
  TeamActorOptimizationOption,
  VisualizationTargetInput,
} from '../../domain/analysis/types';
import { compareReleaseNewest, releaseMetadata } from '../../domain/shared/catalog-release';
import ChoiceGroup from '../ui/ChoiceGroup.vue';
import OptimizerConstraintsForm from './OptimizerConstraintsForm.vue';
import OptimizerResultsList from './OptimizerResultsList.vue';
import OptimizerRunHeader from './OptimizerRunHeader.vue';
import {
  cleanArtifactSetName,
  computeInitialSetDefaults,
  countActiveStatConstraints,
  createEmptyStatConstraintInputs,
  formatFixedSetConstraintSummary,
  nextUnusedPair,
  parseStatConstraints,
  resolveSetConstraint,
  setOptionLabel,
  statConstraintFields,
  type ConstraintFieldKey,
  type OptimizerSetOption,
  type SetChoiceOption,
  type SetConstraintMode,
  type SetPairRow,
  type VariableMainSlot,
} from './optimizer-view-model';

export type { OptimizerSetOption } from './optimizer-view-model';

const props = withDefaults(defineProps<{
  document?: DamageCalculatorDocument | null;
  timelineTarget?: VisualizationTargetInput | null;
  targetSignature?: string;
  preferredActorId?: string;
  inventory: readonly AccountArtifact[];
  accountCharacters?: readonly AccountCharacter[];
  actorId?: string;
  equippedByOthersIds?: readonly string[];
  favoriteIds?: readonly string[];
  favoriteLevels?: Readonly<Record<string, number>>;
  setOptions?: readonly OptimizerSetOption[];
  artifactMain?: Build['artifactMain'];
  baselineExpectedDamage?: number | null;
}>(), {
  document: null,
  timelineTarget: null,
  targetSignature: '',
  preferredActorId: undefined,
  accountCharacters: undefined,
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
  'save-combination': [candidate: OptimizationCandidateView, result: ArtifactOptimizationResult, actorId?: string];
  'save-loadout': [candidate: OptimizationCandidateView, result: ArtifactOptimizationResult, actorId?: string];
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

const isTimelineMode = computed(() => Boolean(props.timelineTarget));
const timelineBuiltActors = computed(() =>
  (props.timelineTarget?.project.candidate.actors ?? []).filter(entry => Boolean(entry.build)),
);

const optimizationMode = ref<'single' | 'team'>('single');
const selectedTimelineActorId = ref('');
const selectedTeamActorIds = ref<string[]>([]);
const fixExistingTeamSets = ref(true);
const customTeamSet4ByActor = reactive<Record<string, string>>({});
const teamStatInputsByActor = reactive<Record<string, Record<ConstraintFieldKey, string>>>({});
const activeTeamConstraintActorId = ref('');

const setMode = ref<SetConstraintMode>('set4');
const set4Id = ref('');
let nextPairRowId = 1;
const set22Pairs = ref<SetPairRow[]>([{ id: nextPairRowId++, a: '', b: '' }]);

const mainStatFilters = reactive<Record<VariableMainSlot, StatKey[]>>({
  sands: [],
  goblet: [],
  circlet: [],
});

const statConstraintInputs = reactive<Record<ConstraintFieldKey, string>>(createEmptyStatConstraintInputs());

const onlyMaxLevel = ref(false);
const minLevelSelect = ref(0);
const fiveStarOnly = ref(true);
const excludeEquippedByOthers = ref(false);
const favoritesOnly = ref(false);
const searchMode = ref<OptimizerSearchMode>('exact-bnb');
const prefilterLimitPerBucket = ref(10);

const optimizationModeOptions = computed(() => [
  { value: 'single', label: '单角色优化' },
  { value: 'team', label: '队伍联合优化', disabled: timelineBuiltActors.value.length < 2 },
]);

const timelineActorChoiceOptions = computed(() =>
  timelineBuiltActors.value.map(actor => ({
    value: actor.id,
    label: actor.name ?? actor.build?.character.identity.name ?? actor.id,
  })),
);

const targetActorId = computed(() =>
  isTimelineMode.value
    ? (selectedTimelineActorId.value || props.preferredActorId || timelineBuiltActors.value[0]?.id)
    : (props.actorId ?? props.document?.actorId),
);

const activeActor = computed(() => {
  const project = props.timelineTarget?.project ?? props.document?.project;
  if (!project) return undefined;
  return project.candidate.actors.find(entry => entry.id === targetActorId.value);
});

const effectiveArtifactMain = computed(() =>
  props.artifactMain
  ?? activeActor.value?.build?.artifactMain
  ?? timelineBuiltActors.value[0]?.build?.artifactMain
  ?? catalogArtifactMain.value,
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
  const map = new Map<string, { id: string; name: string; rarity: number; supports4pc: boolean }>();

  for (const entry of props.setOptions ?? catalogSets.value) {
    const supportsHighRarity = entry.rarities
      ? entry.rarities.some(rarity => rarity === 5 || rarity === 4)
      : entry.rarity === undefined || entry.rarity >= 4;
    if (!supportsHighRarity) continue;
    map.set(entry.id, {
      id: entry.id,
      name: entry.name,
      rarity: entry.rarity ?? (entry.rarities ? Math.max(...entry.rarities) : 5),
      supports4pc: !entry.slots || entry.slots.length >= 4,
    });
  }

  const projectActors = (props.timelineTarget?.project ?? props.document?.project)?.candidate.actors ?? [];
  for (const actor of projectActors) {
    for (const set of actor.build?.sets ?? []) {
      if (!map.has(set.id)) {
        map.set(set.id, { id: set.id, name: set.name, rarity: set.rarity, supports4pc: set.slots.length >= 4 });
      }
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
      supports4pc: true,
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

const fourPieceSetChoices = computed(() =>
  availableSetChoices.value.filter(choice => choice.supports4pc !== false),
);

const setNameMap = computed(() => {
  const map = new Map<string, string>();
  for (const entry of availableSetChoices.value) map.set(entry.id, entry.name);
  const projectActors = (props.timelineTarget?.project ?? props.document?.project)?.candidate.actors ?? [];
  for (const actor of projectActors) {
    for (const set of actor.build?.sets ?? []) {
      if (!map.has(set.id)) map.set(set.id, set.name);
    }
  }
  return map;
});

function ensureTeamActorState(actorId: string) {
  if (!teamStatInputsByActor[actorId]) {
    teamStatInputsByActor[actorId] = createEmptyStatConstraintInputs();
  }
  if (!customTeamSet4ByActor[actorId]) {
    customTeamSet4ByActor[actorId] = '__fixed__';
  }
}

watch(
  [() => props.timelineTarget?.project.id, timelineBuiltActors, () => props.preferredActorId],
  ([projectId, actors, preferred], prev) => {
    if (!actors.length) return;
    const validIds = new Set(actors.map(actor => actor.id));
    for (const actor of actors) ensureTeamActorState(actor.id);

    const projectChanged = !prev || projectId !== prev[0];
    if (projectChanged) {
      optimizationMode.value = actors.length >= 2 ? 'team' : 'single';
      selectedTeamActorIds.value = actors.map(actor => actor.id);
    } else {
      selectedTeamActorIds.value = selectedTeamActorIds.value.filter(id => validIds.has(id));
      if (!selectedTeamActorIds.value.length) selectedTeamActorIds.value = actors.map(actor => actor.id);
      if (actors.length < 2 && optimizationMode.value === 'team') optimizationMode.value = 'single';
    }

    if (!selectedTimelineActorId.value || !validIds.has(selectedTimelineActorId.value)) {
      selectedTimelineActorId.value = preferred && validIds.has(preferred) ? preferred : actors[0].id;
    }
    if (!activeTeamConstraintActorId.value || !selectedTeamActorIds.value.includes(activeTeamConstraintActorId.value)) {
      activeTeamConstraintActorId.value = selectedTeamActorIds.value[0] ?? actors[0].id;
    }
  },
  { immediate: true },
);

function initializeDefaultsFromActor() {
  const defaults = computeInitialSetDefaults(availableSetChoices.value, activeActor.value?.build);
  if (!defaults) return;
  setMode.value = defaults.mode;
  set4Id.value = defaults.set4Id;
  set22Pairs.value = [{ id: nextPairRowId++, a: defaults.pair.a, b: defaults.pair.b }];
}

watch(
  [
    () => props.document?.actorId,
    () => props.document?.recordId,
    () => props.actorId,
    () => props.timelineTarget?.project.id,
    () => props.targetSignature,
    () => props.timelineTarget?.recordIds.join(','),
    selectedTimelineActorId,
    optimizationMode,
  ],
  (next, prev) => {
    if (prev && next.every((val, i) => val === prev[i])) return;
    clear();
  },
  { immediate: true },
);

watch(
  [
    () => props.document?.actorId,
    () => props.actorId,
    () => props.timelineTarget?.project.id,
    selectedTimelineActorId,
  ],
  (next, prev) => {
    if (prev && next.every((val, i) => val === prev[i])) return;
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

function toggleTeamActor(actorId: string, checked: boolean) {
  const current = selectedTeamActorIds.value;
  if (checked) {
    if (!current.includes(actorId)) selectedTeamActorIds.value = [...current, actorId];
  } else if (current.length > 1) {
    selectedTeamActorIds.value = current.filter(id => id !== actorId);
  }
  if (!selectedTeamActorIds.value.includes(activeTeamConstraintActorId.value)) {
    activeTeamConstraintActorId.value = selectedTeamActorIds.value[0] ?? '';
  }
}

function updateTeamStatConstraint(actorId: string, key: ConstraintFieldKey, value: string) {
  if (!teamStatInputsByActor[actorId]) {
    teamStatInputsByActor[actorId] = createEmptyStatConstraintInputs();
  }
  teamStatInputsByActor[actorId][key] = value;
}

function readInputValue(event: Event): string {
  return (event.target as HTMLInputElement).value;
}

function readSelectValue(event: Event): string {
  return (event.target as HTMLSelectElement).value;
}

function readChecked(event: Event): boolean {
  return (event.target as HTMLInputElement).checked;
}

const isTeamOptimizationActive = computed(() =>
  isTimelineMode.value && optimizationMode.value === 'team',
);

const teamActorConstraintTabOptions = computed(() =>
  timelineBuiltActors.value
    .filter(actor => selectedTeamActorIds.value.includes(actor.id))
    .map(actor => {
      const name = actor.name ?? actor.build?.character.identity.name ?? actor.id;
      const count = countActiveStatConstraints(teamStatInputsByActor[actor.id]);
      return {
        value: actor.id,
        label: count > 0 ? `${name}（${count}项）` : name,
      };
    }),
);

const activeTeamConstraintInputs = computed(() =>
  teamStatInputsByActor[activeTeamConstraintActorId.value] ?? createEmptyStatConstraintInputs(),
);

const currentFilter = computed<OptimizerInventoryFilter>(() => {
  const effectiveMinLevel = onlyMaxLevel.value ? 20 : minLevelSelect.value;
  return {
    ...(effectiveMinLevel > 0 ? { minLevel: effectiveMinLevel } : {}),
    fiveStarOnly: fiveStarOnly.value,
    excludeEquippedByOthers: excludeEquippedByOthers.value,
    favoritesOnly: favoritesOnly.value,
    ...(!isTeamOptimizationActive.value
      ? {
          mainStats: {
            ...(mainStatFilters.sands.length ? { sands: [...mainStatFilters.sands] } : {}),
            ...(mainStatFilters.goblet.length ? { goblet: [...mainStatFilters.goblet] } : {}),
            ...(mainStatFilters.circlet.length ? { circlet: [...mainStatFilters.circlet] } : {}),
          },
        }
      : {}),
  };
});

const effectiveEquippedByOthersIds = computed(() => {
  if (isTimelineMode.value && props.accountCharacters?.length) {
    const activeIds = isTeamOptimizationActive.value
      ? selectedTeamActorIds.value
      : (targetActorId.value ? [targetActorId.value] : []);
    return collectEquippedOutsideTeamIds(
      props.accountCharacters,
      props.timelineTarget?.project,
      activeIds,
    );
  }
  return props.equippedByOthersIds;
});

const previewCandidateCount = computed(() => {
  const main = effectiveArtifactMain.value;
  if (!main) return 0;
  return filterOptimizationCandidates({
    inventory: physicalInventory.value,
    artifactMain: main,
    filter: currentFilter.value,
    equippedByOthersIds: effectiveEquippedByOthersIds.value,
    favoriteIds: props.favoriteIds,
  }).length;
});

const resolvedSetConstraint = computed(() =>
  resolveSetConstraint(setMode.value, set4Id.value, set22Pairs.value),
);

const canOptimize = computed(() => {
  if (isTimelineMode.value) {
    if (!props.timelineTarget?.recordIds.length) return false;
    if (isTeamOptimizationActive.value) return selectedTeamActorIds.value.length > 0;
    return Boolean(activeActor.value?.build && resolvedSetConstraint.value);
  }
  return Boolean(props.document?.recordId && activeActor.value?.build && resolvedSetConstraint.value);
});

const objectiveBadgeLabel = computed(() => {
  if (!isTimelineMode.value || !props.timelineTarget) return '优化目标：期望伤害';
  const count = props.timelineTarget.recordIds.length;
  return count > 1 ? `优化目标：选区期望总伤（${count} 段）` : '优化目标：单段期望伤害';
});

const effectiveBaselineDisplay = computed(() =>
  result.value?.baselineDamage ?? props.baselineExpectedDamage ?? null,
);

function actorFixedSetLabel(build: Build | undefined): string {
  if (!build) return '无配装';
  return formatFixedSetConstraintSummary(inferFixedSetConstraint(build), setNameMap.value);
}

function resolveTeamActorSetConstraint(actorId: string, build: Build | undefined): OptimizerSetConstraint | undefined {
  if (fixExistingTeamSets.value || !build) return undefined;
  const choice = customTeamSet4ByActor[actorId];
  if (!choice || choice === '__fixed__') return inferFixedSetConstraint(build);
  if (choice === '__any__') return { mode: 'any' };
  return { mode: 'set4', setId: choice };
}

async function startOptimization() {
  const limit = Math.min(100, Math.max(2, Math.floor(Number(prefilterLimitPerBucket.value) || 10)));

  if (isTimelineMode.value && props.timelineTarget) {
    if (isTeamOptimizationActive.value) {
      const teamActors: TeamActorOptimizationOption[] = timelineBuiltActors.value
        .filter(actor => selectedTeamActorIds.value.includes(actor.id))
        .map(actor => {
          const statConstraints = parseStatConstraints(teamStatInputsByActor[actor.id] ?? createEmptyStatConstraintInputs());
          const setConstraint = resolveTeamActorSetConstraint(actor.id, actor.build);
          return {
            actorId: actor.id,
            ...(setConstraint ? { setConstraint } : {}),
            ...(statConstraints ? { statConstraints } : {}),
          };
        });
      if (!teamActors.length) return;
      const options: ArtifactOptimizationOptions = {
        mode: 'team',
        teamActors,
        teamSetPreset: fixExistingTeamSets.value ? 'fixed-existing-sets' : 'custom',
        setConstraint: { mode: 'any' },
        searchMode: searchMode.value,
        ...(searchMode.value === 'heuristic-prefilter' ? { prefilterLimitPerBucket: limit } : {}),
        topK: 5,
        filter: currentFilter.value,
      };
      await optimize({
        target: props.timelineTarget,
        inventory: physicalInventory.value,
        equippedByOthersIds: effectiveEquippedByOthersIds.value,
        favoriteIds: props.favoriteIds,
        options,
      });
      return;
    }

    const setConstraint = resolvedSetConstraint.value;
    if (!activeActor.value?.build || !setConstraint) return;
    const statConstraints = parseStatConstraints(statConstraintInputs);
    const options: ArtifactOptimizationOptions = {
      mode: 'single',
      setConstraint,
      ...(statConstraints ? { statConstraints } : {}),
      searchMode: searchMode.value,
      ...(searchMode.value === 'heuristic-prefilter' ? { prefilterLimitPerBucket: limit } : {}),
      topK: 10,
      filter: currentFilter.value,
    };
    await optimize({
      target: props.timelineTarget,
      inventory: physicalInventory.value,
      actorId: targetActorId.value,
      equippedByOthersIds: effectiveEquippedByOthersIds.value,
      favoriteIds: props.favoriteIds,
      options,
    });
    return;
  }

  const doc = props.document;
  const setConstraint = resolvedSetConstraint.value;
  if (!doc?.recordId || !activeActor.value?.build || !setConstraint) return;

  const statConstraints = parseStatConstraints(statConstraintInputs);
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
    equippedByOthersIds: effectiveEquippedByOthersIds.value,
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
      :objective-label="objectiveBadgeLabel"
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
      <section v-if="isTimelineMode" class="config-block" aria-label="时间轴优化方式">
        <div class="config-block-head">
          <h3>优化方式</h3>
          <ChoiceGroup
            joined
            small
            tone="anemo"
            label="优化方式"
            :model-value="optimizationMode"
            :options="optimizationModeOptions"
            @update:model-value="optimizationMode = $event as 'single' | 'team'"
          />
        </div>

        <div v-if="optimizationMode === 'single'" class="timeline-single-actor-row">
          <span class="field-label">目标优化角色</span>
          <ChoiceGroup
            joined
            small
            tone="hydro"
            label="目标优化角色"
            :model-value="targetActorId ?? ''"
            :options="timelineActorChoiceOptions"
            @update:model-value="selectedTimelineActorId = String($event)"
          />
        </div>

        <div v-else class="team-joint-config">
          <div class="team-preset-row">
            <label class="toggle-item" title="推荐：节省算力且保持时间轴套装增益一致">
              <input
                :checked="fixExistingTeamSets"
                type="checkbox"
                @change="fixExistingTeamSets = readChecked($event)"
              >
              <span>按现有配队固定 2/4 件套</span>
            </label>
          </div>

          <div class="team-members-grid" role="group" aria-label="参与联合优化的队员">
            <div
              v-for="actor in timelineBuiltActors"
              :key="actor.id"
              class="team-member-card"
              :class="{ 'is-checked': selectedTeamActorIds.includes(actor.id) }"
            >
              <label class="team-member-check">
                <input
                  type="checkbox"
                  :checked="selectedTeamActorIds.includes(actor.id)"
                  :disabled="selectedTeamActorIds.includes(actor.id) && selectedTeamActorIds.length <= 1"
                  @change="toggleTeamActor(actor.id, readChecked($event))"
                >
                <strong>{{ actor.name ?? actor.build?.character.identity.name ?? actor.id }}</strong>
              </label>

              <span v-if="fixExistingTeamSets" class="fixed-set-pill">
                {{ actorFixedSetLabel(actor.build) }}
              </span>
              <select
                v-else
                :value="customTeamSet4ByActor[actor.id] ?? '__fixed__'"
                class="ui-control team-set-select"
                :aria-label="`${actor.name ?? actor.id} 套装限定`"
                @change="customTeamSet4ByActor[actor.id] = readSelectValue($event)"
              >
                <option value="__fixed__">保持现有（{{ actorFixedSetLabel(actor.build) }}）</option>
                <option value="__any__">不限套装（散件）</option>
                <option
                  v-for="choice in fourPieceSetChoices"
                  :key="choice.id"
                  :value="choice.id"
                >{{ setOptionLabel(choice) }} 4件套</option>
              </select>
            </div>
          </div>
        </div>
      </section>

      <section
        v-if="isTeamOptimizationActive && teamActorConstraintTabOptions.length"
        class="config-block"
        aria-label="队员静态面板下限"
      >
        <div class="config-block-head">
          <h3>静态面板下限（不含临时增益）</h3>
          <ChoiceGroup
            joined
            small
            tone="hydro"
            label="切换配置下限的队员"
            :model-value="activeTeamConstraintActorId"
            :options="teamActorConstraintTabOptions"
            @update:model-value="activeTeamConstraintActorId = String($event)"
          />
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
                :value="activeTeamConstraintInputs[field.key]"
                type="number"
                min="0"
                step="any"
                placeholder="不限"
                autocomplete="off"
                :aria-label="`${field.label}下限`"
                @input="updateTeamStatConstraint(activeTeamConstraintActorId, field.key, readInputValue($event))"
              >
              <b v-if="field.unit" class="constraint-unit" aria-hidden="true">{{ field.unit }}</b>
            </span>
          </label>
        </div>
      </section>

      <OptimizerConstraintsForm
        v-if="!isTeamOptimizationActive"
        v-model:set-mode="setMode"
        v-model:set4-id="set4Id"
        :set22-pairs="set22Pairs"
        :available-set-choices="availableSetChoices"
        :main-stat-filters="mainStatFilters"
        :stat-constraint-inputs="statConstraintInputs"
        :panel-constraint-title="isTimelineMode ? '静态面板下限（不含临时增益）' : undefined"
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
      :source="isTimelineMode ? 'timeline' : 'calculator'"
      @compare="(candidate, res) => emit('compare', candidate, res)"
      @apply="(candidate, res) => emit('apply', candidate, res)"
      @save-combination="(candidate, res, actorId) => emit('save-combination', candidate, res, actorId)"
      @save-loadout="(candidate, res, actorId) => emit('save-loadout', candidate, res, actorId)"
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

.timeline-single-actor-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
}

.field-label {
  color: var(--muted);
  font-size: var(--font-body);
  font-weight: 600;
}

.team-joint-config {
  display: grid;
  gap: 10px;
  min-width: 0;
}

.team-preset-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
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

.team-members-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr));
  gap: 8px 10px;
  min-width: 0;
}

.team-member-card {
  display: grid;
  gap: 6px;
  padding: 8px 10px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface-raised);
  min-width: 0;
}

.team-member-card.is-checked {
  border-color: color-mix(in srgb, var(--element-anemo-primary) 55%, var(--line));
}

.team-member-check {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: var(--ink);
  font-size: var(--font-body);
  cursor: pointer;
}

.fixed-set-pill {
  color: var(--muted);
  font-size: var(--font-body);
  overflow-wrap: anywhere;
}

.team-set-select {
  width: 100%;
  min-width: 0;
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
</style>
