<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, ref, shallowRef, toRaw, watch } from 'vue';
import {
  inferFixedSetConstraint,
  syncReplacedActorSetBuffs,
  type OptimizerSetConstraint,
} from '@leyline/engine';
import { loadCatalog } from '@leyline/game-data';
import type { ArtifactItem, DamageCalculatorDocument, Project, StatKey } from '@leyline/schema';
import AnalysisContextBar from '../../components/analysis/AnalysisContextBar.vue';
import LibraryCornerOrnaments from '../../components/library/LibraryCornerOrnaments.vue';
import LibraryEmptyState from '../../components/library/LibraryEmptyState.vue';
import ProjectionEvolutionPanel from '../../components/projection/ProjectionEvolutionPanel.vue';
import ProjectionGeneratorPanel from '../../components/projection/ProjectionGeneratorPanel.vue';
import ProjectionRerollPanel from '../../components/projection/ProjectionRerollPanel.vue';
import ProjectionRoiPanel from '../../components/projection/ProjectionRoiPanel.vue';
import ChoiceGroup from '../../components/ui/ChoiceGroup.vue';
import ConfirmationDialog from '../../components/ui/ConfirmationDialog.vue';
import { useArtifactProjection } from '../../composables/analysis/use-artifact-projection';
import { useErrorToast } from '../../composables/ui/use-error-toast';
import { accountSlotLabels, cloneAccount, type AccountArtifact } from '../../domain/account/account';
import { physicalArtifact } from '../../domain/account/build-snapshot';
import { defaultEffectiveStats } from '../../domain/account/character-loadout-name';
import { buildRollBasis } from '../../domain/account/effective-roll-basis';
import type { AnalysisSourceKind } from '../../domain/analysis/types';
import type {
  ArtifactGenerateResult,
  DustRankTaskPayload,
  DustSingleTaskPayload,
  ElixirTaskPayload,
  EvolutionTaskPayload,
  GenerateArtifactsTaskPayload,
  ProjectionScopeMode,
  ProjectionTabId,
  RoiCompareTaskPayload,
  TeamDustRankTaskPayload,
  TeamElixirTaskPayload,
  TeamEvolutionTaskPayload,
  TeamRoiCompareTaskPayload,
  UpgradeDecisionTaskPayload,
} from '../../domain/projection/types';
import { compareReleaseNewest, releaseMetadata } from '../../domain/shared/catalog-release';
import { useArtifactCombinationsStore } from '../../stores/library/artifact-combinations';
import type { useAxisEditorStore } from '../../stores/axis/axis-editor';
import type { useAxisWorkspaceStore } from '../../stores/axis/axis-workspace';
import { useCalculatorSessionStore } from '../../stores/workspace/calculator-session';
import { useCharacterLoadoutsStore } from '../../stores/library/character-loadouts';
import { useToastStore } from '../../stores/workspace/toast';
import { buildCandidateBuild, resolveActiveAccountCharacter } from '../../domain/analysis/target-derivation';
import { useDamageAnalysisPage } from '../../composables/analysis/use-damage-analysis-page';

const SavedDamageList = defineAsyncComponent(() => import('../../components/calculator/SavedDamageList.vue'));

interface FiveStarSetEntry {
  id: string;
  name: string;
  rarities: number[];
}

const props = withDefaults(defineProps<{
  accountId?: string;
  axisStore?: ReturnType<typeof useAxisWorkspaceStore>;
  axisEditorStore?: ReturnType<typeof useAxisEditorStore>;
}>(), {
  accountId: undefined,
  axisStore: undefined,
  axisEditorStore: undefined,
});

const emit = defineEmits<{
  'navigate-calculator': [];
  'navigate-timeline': [];
  'request-axis': [];
}>();

const sourceOptions = [
  { value: 'calculator', label: '静态计算器', title: '以伤害计算器中的单次或已保存伤害为目标进行圣遗物推演' },
  { value: 'timeline', label: '时间轴', title: '以时间轴选定范围内的队伍伤害总和为目标进行圣遗物推演，支持全队联合推演' },
];

const tabOptions: { value: ProjectionTabId; label: string; title: string }[] = [
  { value: 'evolution', label: '成长推演', title: '预测未来多次刷本下的伤害成长曲线、词条缺口与五部位短板' },
  { value: 'roi', label: '刷本收益', title: '对比不同圣遗物副本、还圣奥迹与定向合成组合的刷取效率' },
  { value: 'reroll', label: '重塑与强化', title: '评估启圣之尘重塑排行、祝圣之霜定向合成收益与胚子强化止损' },
  { value: 'generator', label: '圣遗物生成', title: '按词条预算、等价练度或真实掉落概率生成合法五星圣遗物并试算提升' },
];

const scopeOptions: { value: ProjectionScopeMode; label: string; title: string }[] = [
  { value: 'single', label: '单人推演', title: '固定其他队友配装，专注推演单个角色的圣遗物提升' },
  { value: 'team', label: '全队联合', title: '以整支队伍时间轴总伤为目标，评估同副本双套养多人、跨副本刷取收益以及全队道具分配总榜' },
];

const {
  account,
  analysisSource,
  isTimelineSource,
  timelineScope,
  timelineScopeCounts,
  timelineSummary,
  effectiveTimelineProject,
  activeTimeRange,
  timelineDurationBoundsMs,
  hasAnalyzableTarget,
  activeTimelineOptimizeTarget,
  savedPickerOpen,
  loadedSaved,
  loadingSaved,
  loadError,
  liveSnapshot,
  isViewingSaved,
  activeDocument,
  activeSelectedLabel,
  activeRoleName,
  activeTeamName,
  standaloneElementLabel,
  activeWorking,
  activeCriticalDisplayValue,
  activeExpectedDisplayValue,
  activeDamageVisual,
  baselineExpectedDamage,
  artifacts,
  baseActor,
  setAnalysisSource,
  setTimelineScope,
  updateTimelineRange,
  syncWithCalculator,
  openSavedDamage,
  onSavedDeleted,
} = useDamageAnalysisPage(props.accountId, {
  initialMode: 'optimizer',
  getAxisStore: () => props.axisStore,
  getAxisEditorStore: () => props.axisEditorStore,
  onRequestAxis: () => emit('request-axis'),
});

const artifactCombinations = useArtifactCombinationsStore();
const calculatorSession = useCalculatorSessionStore();
const characterLoadouts = useCharacterLoadoutsStore();
const toast = useToastStore();

const projection = useArtifactProjection();
const activeTab = ref<ProjectionTabId>('evolution');
const projectionScope = ref<ProjectionScopeMode>('single');
const actionError = ref('');
const importingToInventory = ref(false);
const pendingImportResult = shallowRef<ArtifactGenerateResult | null>(null);

useErrorToast(loadError, { onDismiss: () => { loadError.value = ''; } });
useErrorToast(projection.error, { onDismiss: () => { projection.error.value = ''; } });
useErrorToast(actionError, { onDismiss: () => { actionError.value = ''; } });

const fiveStarSets = shallowRef<FiveStarSetEntry[]>([]);
const fiveStarSetNameMap = computed(() => {
  const map = new Map<string, string>();
  for (const item of fiveStarSets.value) {
    map.set(item.id, item.name);
  }
  return map;
});

onMounted(async () => {
  try {
    const catalog = await loadCatalog();
    fiveStarSets.value = catalog.sets
      .filter(set => set.rarities.includes(5))
      .map(set => ({ id: set.id, name: set.name, rarities: [...set.rarities] }))
      .sort((a, b) =>
        compareReleaseNewest(
          releaseMetadata('artifacts', a.id, a.name),
          releaseMetadata('artifacts', b.id, b.name),
        ) || a.name.localeCompare(b.name, 'zh-CN'),
      );
  } catch (cause) {
    actionError.value = cause instanceof Error ? cause.message : '圣遗物套装列表读取失败。';
  }
});

const timelineBuiltActors = computed(() =>
  (effectiveTimelineProject.value?.candidate.actors ?? []).filter(entry => Boolean(entry.build)),
);

const timelineActorOptions = computed(() =>
  timelineBuiltActors.value.map(actor => ({
    value: actor.id,
    label: actor.name ?? actor.build?.character.identity.name ?? actor.id,
  })),
);

const canTeamProject = computed(() => isTimelineSource.value && timelineBuiltActors.value.length >= 2);
const isTeamMode = computed(() => canTeamProject.value && projectionScope.value === 'team');

watch(canTeamProject, allowed => {
  if (!allowed && projectionScope.value !== 'single') {
    projectionScope.value = 'single';
  }
});

const teamActorSpecs = computed(() =>
  timelineBuiltActors.value.map(actor => {
    const defaultSetConstraint: OptimizerSetConstraint = actor.build
      ? inferFixedSetConstraint(actor.build)
      : { mode: 'any' };
    return {
      actorId: actor.id,
      actorName: actor.name ?? actor.build?.character.identity.name ?? actor.id,
      defaultSetConstraint,
    };
  }),
);

const defaultTimelineActorId = computed(() => {
  const built = timelineBuiltActors.value;
  if (!built.length) return '';
  const preferred = timelineSummary.value?.byActor.find(row => built.some(actor => actor.id === row.actorId))?.actorId;
  return preferred ?? built[0].id;
});

const selectedTimelineActorId = ref('');

watch(
  [() => effectiveTimelineProject.value?.id, timelineBuiltActors, defaultTimelineActorId],
  () => {
    const built = timelineBuiltActors.value;
    if (!built.length) {
      selectedTimelineActorId.value = '';
      return;
    }
    if (!selectedTimelineActorId.value || !built.some(actor => actor.id === selectedTimelineActorId.value)) {
      selectedTimelineActorId.value = defaultTimelineActorId.value;
    }
  },
  { immediate: true },
);

const targetActorId = computed(() =>
  isTimelineSource.value ? selectedTimelineActorId.value : (activeDocument.value?.actorId ?? ''),
);

const targetActor = computed(() =>
  isTimelineSource.value
    ? timelineBuiltActors.value.find(actor => actor.id === targetActorId.value)
    : baseActor.value,
);

const targetRoleName = computed(() =>
  targetActor.value?.name ?? targetActor.value?.build?.character.identity.name ?? activeRoleName.value,
);

const defaultSetId = computed(() => {
  const validIds = new Set(fiveStarSets.value.map(set => set.id));
  const counts = new Map<string, number>();
  for (const piece of targetActor.value?.build?.artifacts ?? []) {
    if (piece.rarity !== 5 || !piece.setId || piece.setId === 'none') continue;
    if (validIds.size > 0 && !validIds.has(piece.setId)) continue;
    counts.set(piece.setId, (counts.get(piece.setId) ?? 0) + 1);
  }
  let bestId = '';
  let bestCount = 0;
  for (const [id, count] of counts) {
    if (count > bestCount) {
      bestId = id;
      bestCount = count;
    }
  }
  return bestId || fiveStarSets.value[0]?.id || '';
});

function collectBuildFiveStarArtifacts(build: NonNullable<typeof targetActor.value>['build']): AccountArtifact[] {
  if (!build) return [];
  const list: AccountArtifact[] = [];
  for (const piece of build.artifacts) {
    if (piece.rarity !== 5) continue;
    const original = piece.inventory?.accountId === account.account.id
      ? account.account.artifacts.find(entry => entry.id === piece.inventory?.itemId)
      : undefined;
    if (original && original.real?.rarity === 5) {
      list.push(original);
      continue;
    }
    const setName = fiveStarSetNameMap.value.get(piece.setId)
      ?? build.sets.find(entry => entry.id === piece.setId)?.name
      ?? '圣遗物';
    list.push({
      id: piece.id,
      name: `${setName} ${accountSlotLabels[piece.slot]}`,
      slot: piece.slot,
      attack: 0,
      real: physicalArtifact(piece),
    });
  }
  return list;
}

const equippedArtifacts = computed<AccountArtifact[]>(() =>
  collectBuildFiveStarArtifacts(targetActor.value?.build),
);

const canRunProjection = computed(() =>
  hasAnalyzableTarget.value && Boolean(targetActorId.value) && Boolean(targetActor.value?.build),
);

const canApplyToCalculator = computed(() =>
  Boolean(targetActor.value?.build && (activeDocument.value || (isTimelineSource.value && effectiveTimelineProject.value))),
);

const evolutionRunning = computed(() =>
  projection.running.value
  && (projection.activeSubkind.value === 'evolution' || projection.activeSubkind.value === 'team-evolution'),
);
const roiRunning = computed(() =>
  projection.running.value
  && (projection.activeSubkind.value === 'roi' || projection.activeSubkind.value === 'team-roi'),
);
const rerollRunning = computed(() =>
  projection.running.value && (
    projection.activeSubkind.value === 'dust-single'
    || projection.activeSubkind.value === 'dust-rank'
    || projection.activeSubkind.value === 'team-dust-rank'
    || projection.activeSubkind.value === 'elixir'
    || projection.activeSubkind.value === 'team-elixir'
    || projection.activeSubkind.value === 'upgrade'
  ),
);
const generatorRunning = computed(() => projection.running.value && projection.activeSubkind.value === 'generate');

const SINGLE_PROJECTION_SUBKINDS = ['evolution', 'roi', 'dust-single', 'dust-rank', 'elixir', 'upgrade', 'generate'] as const;

watch(targetActorId, () => {
  for (const subkind of SINGLE_PROJECTION_SUBKINDS) {
    projection.clear(subkind);
  }
});

watch(
  [
    analysisSource,
    () => loadedSaved.value?.id,
    () => activeDocument.value?.recordId,
    () => account.account.id,
    timelineScope,
    () => effectiveTimelineProject.value?.id,
    () => (isTimelineSource.value || isViewingSaved.value ? undefined : liveSnapshot.value?.revision),
    () => activeTimeRange.value?.startMs,
    () => activeTimeRange.value?.endMs,
    () => (isTimelineSource.value ? props.axisStore?.currentSignature : undefined),
  ],
  () => {
    projection.clear();
  },
);

function buildTargetPayload() {
  const actorId = targetActorId.value;
  if (!actorId) return null;
  if (isTimelineSource.value) {
    const target = activeTimelineOptimizeTarget.value;
    if (!target) return null;
    return {
      target: { ...target, actorId },
      actorId,
    };
  }
  const doc = activeDocument.value;
  if (!doc) return null;
  return {
    document: doc,
    actorId,
  };
}

function handleRunEvolution(
  options: Omit<EvolutionTaskPayload, 'subkind' | 'document' | 'target' | 'actorId' | 'candidateSets' | 'inventory'>,
) {
  if (!canRunProjection.value) return;
  const payload = buildTargetPayload();
  if (!payload) return;
  void projection.run({
    subkind: 'evolution',
    ...payload,
    ...options,
    inventory: account.account.artifacts,
  });
}

function handleRunRoi(
  options: Omit<RoiCompareTaskPayload, 'subkind' | 'document' | 'target' | 'actorId' | 'candidateSets' | 'inventory'>,
) {
  if (!canRunProjection.value) return;
  const payload = buildTargetPayload();
  if (!payload) return;
  void projection.run({
    subkind: 'roi',
    ...payload,
    ...options,
    inventory: account.account.artifacts,
  });
}

function handleRunDustSingle(
  options: Omit<DustSingleTaskPayload, 'subkind' | 'document' | 'target' | 'actorId' | 'candidateSets'>,
) {
  if (!canRunProjection.value) return;
  const payload = buildTargetPayload();
  if (!payload) return;
  void projection.run({
    subkind: 'dust-single',
    ...payload,
    ...options,
  });
}

function mergeDustInventory(extraItems: readonly AccountArtifact[]): AccountArtifact[] {
  const merged = new Map<string, AccountArtifact>();
  for (const item of account.account.artifacts) merged.set(item.id, item);
  for (const item of extraItems) merged.set(item.id, item);
  return [...merged.values()];
}

function handleRunDustRank(
  options: Omit<DustRankTaskPayload, 'subkind' | 'document' | 'target' | 'actorId' | 'candidateSets' | 'inventory'>,
) {
  if (!canRunProjection.value) return;
  const payload = buildTargetPayload();
  if (!payload) return;
  void projection.run({ subkind: 'dust-rank', ...payload, ...options, inventory: mergeDustInventory(equippedArtifacts.value) });
}

function handleRunElixir(
  options: Omit<ElixirTaskPayload, 'subkind' | 'document' | 'target' | 'actorId' | 'candidateSets'>,
) {
  if (!canRunProjection.value) return;
  const payload = buildTargetPayload();
  if (!payload) return;
  void projection.run({
    subkind: 'elixir',
    ...payload,
    ...options,
  });
}

function handleRunUpgrade(
  options: Omit<UpgradeDecisionTaskPayload, 'subkind' | 'document' | 'target' | 'actorId' | 'candidateSets'>,
) {
  if (!canRunProjection.value) return;
  const payload = buildTargetPayload();
  if (!payload) return;
  void projection.run({
    subkind: 'upgrade',
    ...payload,
    ...options,
  });
}

function handleRunGenerator(
  options: Omit<GenerateArtifactsTaskPayload, 'subkind' | 'document' | 'target' | 'actorId' | 'candidateSets'>,
) {
  if (!canRunProjection.value) return;
  const payload = buildTargetPayload();
  if (!payload) return;
  void projection.run({
    subkind: 'generate',
    ...payload,
    ...options,
  });
}

function resolveTeamTarget() {
  if (!isTeamMode.value || !hasAnalyzableTarget.value) return null;
  return activeTimelineOptimizeTarget.value ?? null;
}

function handleRunTeamEvolution(
  options: Omit<TeamEvolutionTaskPayload, 'subkind' | 'document' | 'target' | 'actorId' | 'candidateSets' | 'inventory'>,
) {
  const target = resolveTeamTarget();
  if (!target) return;
  void projection.run({ subkind: 'team-evolution', target, ...options, inventory: account.account.artifacts });
}

function handleRunTeamRoi(
  options: Omit<TeamRoiCompareTaskPayload, 'subkind' | 'document' | 'target' | 'actorId' | 'candidateSets' | 'inventory'>,
) {
  const target = resolveTeamTarget();
  if (!target) return;
  void projection.run({ subkind: 'team-roi', target, ...options, inventory: account.account.artifacts });
}

function handleRunTeamDustRank(
  options: Omit<TeamDustRankTaskPayload, 'subkind' | 'document' | 'target' | 'actorId' | 'candidateSets' | 'inventory'>,
) {
  const target = resolveTeamTarget();
  if (!target) return;
  const equipped = timelineBuiltActors.value.flatMap(actor => collectBuildFiveStarArtifacts(actor.build));
  void projection.run({ subkind: 'team-dust-rank', target, ...options, inventory: mergeDustInventory(equipped) });
}

function handleRunTeamElixir(
  options: Omit<TeamElixirTaskPayload, 'subkind' | 'document' | 'target' | 'actorId' | 'candidateSets'>,
) {
  const target = resolveTeamTarget();
  if (!target) return;
  void projection.run({ subkind: 'team-elixir', target, ...options });
}

function toAccountArtifact(piece: ArtifactGenerateResult['pieces'][number], detached: boolean): AccountArtifact {
  const id = crypto.randomUUID();
  const rawItem = JSON.parse(JSON.stringify(toRaw(piece.item))) as ArtifactItem;
  rawItem.id = id;
  const setName = fiveStarSetNameMap.value.get(rawItem.setId) ?? rawItem.setId;
  return {
    id,
    ...(detached ? { inventoryId: null } : {}),
    name: `${setName} ${accountSlotLabels[rawItem.slot]}`,
    slot: rawItem.slot,
    attack: 0,
    ...(detached ? {} : { rollSource: 'manual' as const }),
    real: rawItem,
  };
}

function resolveTargetEffectiveStats(): StatKey[] {
  if (!isTimelineSource.value && !isViewingSaved.value && liveSnapshot.value?.effectiveStats.length) {
    return [...liveSnapshot.value.effectiveStats];
  }
  const roleLabel = targetRoleName.value;
  const matched = resolveActiveAccountCharacter(
    account.account.characters,
    !isTimelineSource.value && !isViewingSaved.value ? liveSnapshot.value?.linkedConfiguration?.characterId : undefined,
    targetActor.value?.build?.character.id,
    roleLabel,
  );
  const resolved = matched
    ? characterLoadouts.effectiveStats(account.account.id, matched.id, roleLabel ?? matched.name)
    : defaultEffectiveStats(roleLabel ?? '');
  return resolved.length
    ? resolved
    : ['critRate', 'critDamage', 'attackPercent', 'elementalMastery', 'energyRecharge'];
}

function hasCompleteFiveSlots(result: ArtifactGenerateResult): boolean {
  return result.pieces.length === 5 && new Set(result.pieces.map(piece => piece.item.slot)).size === 5;
}

async function handleApplyToCalculator(result: ArtifactGenerateResult) {
  if (!hasCompleteFiveSlots(result)) return;
  const actorId = targetActorId.value;
  const targetBuild = targetActor.value?.build;
  if (!actorId || !targetBuild) return;
  actionError.value = '';
  try {
    const pieces = result.pieces.map(piece => toAccountArtifact(piece, true));
    const nextBuild = await buildCandidateBuild(targetBuild, pieces, [], '');
    if (targetActorId.value !== actorId || targetActor.value?.build !== targetBuild) return;

    if (!isTimelineSource.value && !isViewingSaved.value && liveSnapshot.value?.applyBuild) {
      liveSnapshot.value.applyBuild(nextBuild);
      toast.show('已将生成的 5 件圣遗物应用到伤害计算器', { tone: 'info' });
      return;
    }

    let importDoc: DamageCalculatorDocument;
    if (!isTimelineSource.value && activeDocument.value) {
      const cloned = JSON.parse(JSON.stringify(toRaw(activeDocument.value))) as DamageCalculatorDocument;
      delete cloned.baseline;
      cloned.project = {
        ...cloned.project,
        candidate: {
          ...cloned.project.candidate,
          actors: cloned.project.candidate.actors.map(actor =>
            actor.id === actorId ? { ...actor, build: nextBuild } : actor,
          ),
        },
      };
      importDoc = cloned;
    } else if (isTimelineSource.value && effectiveTimelineProject.value) {
      const clonedProject = JSON.parse(JSON.stringify(toRaw(effectiveTimelineProject.value))) as Project;
      clonedProject.candidate = {
        ...clonedProject.candidate,
        actors: clonedProject.candidate.actors.map(actor => {
          if (actor.id !== actorId) return actor;
          const updated = { ...actor, build: nextBuild };
          delete updated.accountSnapshot;
          return updated;
        }),
      };
      if (clonedProject.buffs !== undefined) {
        const syncedBuffs = syncReplacedActorSetBuffs(clonedProject, clonedProject, [
          { actorId, origBuild: targetBuild, nextBuild },
        ]);
        if (syncedBuffs !== undefined) {
          clonedProject.buffs = syncedBuffs;
        }
      }
      const recordId = clonedProject.timeline.find(entry => entry.kind === 'damage' && entry.actor === actorId)?.id;
      importDoc = {
        kind: 'damage-calculator',
        project: clonedProject,
        actorId,
        ...(recordId ? { recordId } : {}),
      };
    } else {
      throw new Error('请先在伤害计算或时间轴中选择有效目标。');
    }

    calculatorSession.requestImport(account.account.id, importDoc);
    toast.show('已将生成配装导入到伤害计算器', { tone: 'info' });
  } catch (cause) {
    actionError.value = cause instanceof Error ? cause.message : '应用到伤害计算器失败。';
  }
}

function handleSaveCombination(result: ArtifactGenerateResult) {
  if (!hasCompleteFiveSlots(result)) return;
  actionError.value = '';
  try {
    const items = result.pieces.map(piece => toAccountArtifact(piece, true));
    const stats = resolveTargetEffectiveStats();
    const referenceName = targetRoleName.value ?? '';
    const basis = buildRollBasis(targetActor.value?.build);
    const saved = artifactCombinations.save(
      account.account,
      items,
      stats,
      referenceName,
      '',
      undefined,
      undefined,
      basis,
    );
    toast.show(
      saved.duplicate
        ? '账号组合库中已存在相同的 5 件圣遗物组合'
        : '已将生成的 5 件圣遗物存为圣遗物组合',
      { tone: 'info' },
    );
  } catch (cause) {
    actionError.value = cause instanceof Error ? cause.message : '保存圣遗物组合失败。';
  }
}

function handleRequestImportToInventory(result: ArtifactGenerateResult) {
  if (!result.pieces.length) return;
  pendingImportResult.value = result;
}

function confirmImportToInventory() {
  const result = pendingImportResult.value;
  if (!result || importingToInventory.value) return;
  importingToInventory.value = true;
  actionError.value = '';
  try {
    const next = cloneAccount(toRaw(account.account));
    const usedIds = new Set([
      ...next.characters.map(entry => entry.id),
      ...next.artifacts.map(entry => entry.id),
    ]);
    for (const piece of result.pieces) {
      const created = toAccountArtifact(piece, false);
      while (usedIds.has(created.id)) {
        const nextId = crypto.randomUUID();
        created.id = nextId;
        if (created.real) created.real.id = nextId;
      }
      usedIds.add(created.id);
      next.artifacts.push(created);
    }
    account.commitEdit(next);
    const count = result.pieces.length;
    pendingImportResult.value = null;
    toast.show(`已将 ${count} 件生成的圣遗物加入圣遗物库`, { tone: 'info' });
  } catch (cause) {
    actionError.value = cause instanceof Error ? cause.message : '加入圣遗物库失败。';
  } finally {
    importingToInventory.value = false;
  }
}
</script>

<template>
  <section class="artifact-projection panel library-page" aria-label="圣遗物推演">
    <LibraryCornerOrnaments />

    <header class="library-page-toolbar projection-toolbar">
      <div class="toolbar-lead">
        <ChoiceGroup
          joined
          small
          tone="anemo"
          label="推演来源"
          :model-value="analysisSource"
          :options="sourceOptions"
          @update:model-value="setAnalysisSource($event as AnalysisSourceKind)"
        />
        <span v-if="isViewingSaved" class="library-page-status">已存伤害快照</span>
      </div>
      <div class="library-page-actions">
        <button
          v-if="!isTimelineSource && isViewingSaved && liveSnapshot"
          type="button"
          class="ui-action soft"
          data-accent="anemo"
          data-size="md"
          title="退出已保存伤害快照，恢复联动伤害计算器的实时配装与结果"
          @click="syncWithCalculator"
        >返回实时计算器</button>
        <button
          v-if="!isTimelineSource"
          type="button"
          class="ui-action soft"
          data-accent="hydro"
          data-size="md"
          aria-haspopup="dialog"
          title="从当前账号已保存的伤害快照中选择目标进行圣遗物推演"
          @click="savedPickerOpen = true"
        >打开已保存伤害</button>
        <button
          v-if="isTimelineSource"
          type="button"
          class="ui-action"
          data-accent="anemo"
          data-size="md"
          @click="emit('navigate-timeline')"
        >前往时间轴</button>
        <button
          v-else
          type="button"
          class="ui-action"
          data-accent="anemo"
          data-size="md"
          @click="emit('navigate-calculator')"
        >前往伤害计算</button>
      </div>
    </header>

    <p v-if="!isTimelineSource && loadingSaved && !activeDocument" class="library-page-status" role="status">正在读取…</p>

    <template v-else-if="isTimelineSource">
      <AnalysisContextBar
        v-if="axisStore"
        source="timeline"
        :artifacts="artifacts"
        :role-name="activeRoleName"
        :team-name="activeTeamName"
        :working="activeWorking"
        :selected-label="activeSelectedLabel"
        :standalone-element-label="standaloneElementLabel"
        :critical-value="activeCriticalDisplayValue"
        :expected-value="activeExpectedDisplayValue"
        :damage-visual="activeDamageVisual"
        :timeline-scope="timelineScope"
        :timeline-scope-counts="timelineScopeCounts"
        :timeline-summary="timelineSummary"
        :time-range="activeTimeRange"
        :timeline-max-ms="timelineDurationBoundsMs"
        @update:timeline-scope="setTimelineScope"
        @update:time-range="updateTimelineRange"
      />
      <LibraryEmptyState
        v-if="!hasAnalyzableTarget"
        :title="axisStore ? '当前选区暂无可推演的伤害' : '请先在时间轴中排轴或打开轴项目'"
        action="前往时间轴"
        @action="emit('navigate-timeline')"
      >
        <button
          type="button"
          class="ui-action soft"
          data-accent="hydro"
          data-size="md"
          @click="emit('navigate-calculator')"
        >前往伤害计算</button>
      </LibraryEmptyState>
    </template>

    <LibraryEmptyState
      v-else-if="!hasAnalyzableTarget"
      :title="activeDocument ? '请先选择伤害目标' : '暂无可推演的伤害'"
      action="前往伤害计算"
      @action="emit('navigate-calculator')"
    >
      <button
        type="button"
        class="ui-action soft"
        data-accent="hydro"
        data-size="md"
        @click="emit('navigate-timeline')"
      >前往时间轴</button>
    </LibraryEmptyState>

    <AnalysisContextBar
      v-else
      source="calculator"
      :artifacts="artifacts"
      :role-name="activeRoleName"
      :team-name="activeTeamName"
      :working="activeWorking"
      :selected-label="activeSelectedLabel"
      :standalone-element-label="standaloneElementLabel"
      :critical-value="activeCriticalDisplayValue"
      :expected-value="activeExpectedDisplayValue"
      :damage-visual="activeDamageVisual"
    />

    <template v-if="hasAnalyzableTarget">
      <div class="projection-nav-bar">
        <ChoiceGroup
          joined
          small
          tone="anemo"
          label="圣遗物推演模块"
          :model-value="activeTab"
          :options="tabOptions"
          @update:model-value="activeTab = $event as ProjectionTabId"
        />

        <div v-if="canTeamProject" class="actor-picker-row">
          <span class="actor-picker-label">推演范围</span>
          <ChoiceGroup
            joined
            small
            tone="anemo"
            label="推演范围"
            :model-value="projectionScope"
            :options="scopeOptions"
            @update:model-value="projectionScope = $event as ProjectionScopeMode"
          />
          <template v-if="!isTeamMode || activeTab === 'generator'">
            <span class="actor-picker-label">推演角色</span>
            <ChoiceGroup
              joined
              small
              tone="hydro"
              label="推演角色"
              :model-value="selectedTimelineActorId"
              :options="timelineActorOptions"
              @update:model-value="selectedTimelineActorId = String($event)"
            />
          </template>
        </div>
      </div>

      <ProjectionEvolutionPanel
        v-show="activeTab === 'evolution'"
        :sets="fiveStarSets"
        :default-set-id="defaultSetId"
        :base-damage="baselineExpectedDamage"
        :running="evolutionRunning"
        :progress="evolutionRunning ? projection.progress.value : null"
        :can-run="canRunProjection"
        :result="projection.evolutionResult.value"
        :is-team-mode="isTeamMode"
        :team-actors="teamActorSpecs"
        :team-result="projection.teamEvolutionResult.value"
        @run="handleRunEvolution"
        @run-team="handleRunTeamEvolution"
        @cancel="projection.cancel"
        @clear="projection.clear(isTeamMode ? 'team-evolution' : 'evolution')"
      />

      <ProjectionRoiPanel
        v-show="activeTab === 'roi'"
        :sets="fiveStarSets"
        :default-set-id="defaultSetId"
        :base-damage="baselineExpectedDamage"
        :running="roiRunning"
        :progress="roiRunning ? projection.progress.value : null"
        :can-run="canRunProjection"
        :result="projection.roiResult.value"
        :is-team-mode="isTeamMode"
        :team-actors="teamActorSpecs"
        :team-result="projection.teamRoiResult.value"
        @run="handleRunRoi"
        @run-team="handleRunTeamRoi"
        @cancel="projection.cancel"
        @clear="projection.clear(isTeamMode ? 'team-roi' : 'roi')"
      />

      <ProjectionRerollPanel
        v-show="activeTab === 'reroll'"
        :sets="fiveStarSets"
        :default-set-id="defaultSetId"
        :base-damage="baselineExpectedDamage"
        :running="rerollRunning"
        :progress="rerollRunning ? projection.progress.value : null"
        :can-run="canRunProjection"
        :equipped-artifacts="equippedArtifacts"
        :inventory-artifacts="account.account.artifacts"
        :dust-single-result="projection.dustSingleResult.value"
        :dust-rank-result="projection.dustRankResult.value"
        :elixir-result="projection.elixirResult.value"
        :upgrade-result="projection.upgradeResult.value"
        :is-team-mode="isTeamMode"
        :team-actors="teamActorSpecs"
        :team-dust-rank-result="projection.teamDustRankResult.value"
        :team-elixir-result="projection.teamElixirResult.value"
        @run-dust-single="handleRunDustSingle"
        @run-dust-rank="handleRunDustRank"
        @run-elixir="handleRunElixir"
        @run-upgrade="handleRunUpgrade"
        @run-team-dust-rank="handleRunTeamDustRank"
        @run-team-elixir="handleRunTeamElixir"
        @cancel="projection.cancel"
      />

      <ProjectionGeneratorPanel
        v-show="activeTab === 'generator'"
        :sets="fiveStarSets"
        :default-set-id="defaultSetId"
        :base-damage="baselineExpectedDamage"
        :running="generatorRunning"
        :progress="generatorRunning ? projection.progress.value : null"
        :can-run="canRunProjection"
        :can-apply-to-calculator="canApplyToCalculator"
        :result="projection.generateResult.value"
        @run="handleRunGenerator"
        @cancel="projection.cancel"
        @clear="projection.clear('generate')"
        @apply-to-calculator="handleApplyToCalculator"
        @save-combination="handleSaveCombination"
        @import-to-inventory="handleRequestImportToInventory"
      />
    </template>

    <SavedDamageList
      v-if="savedPickerOpen"
      :account-id="account.account.id"
      @close="savedPickerOpen = false"
      @open="openSavedDamage"
      @deleted="onSavedDeleted"
    />

    <ConfirmationDialog
      v-if="pendingImportResult"
      title="加入圣遗物库"
      confirm-label="确认加入"
      :danger="false"
      :busy="importingToInventory"
      @cancel="pendingImportResult = null"
      @confirm="confirmImportToInventory"
    >
      <p>确认将生成的 {{ pendingImportResult.pieces.length }} 件五星圣遗物加入当前账号圣遗物库？</p>
    </ConfirmationDialog>
  </section>
</template>

<style scoped>
.artifact-projection {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
  min-width: 0;
}

.toolbar-lead {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.projection-nav-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 14px;
  min-width: 0;
}

.actor-picker-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.actor-picker-label {
  color: var(--muted);
  font-size: var(--font-body);
  font-weight: 700;
  white-space: nowrap;
}
</style>
