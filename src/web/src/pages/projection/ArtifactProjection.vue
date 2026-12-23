<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, ref, shallowRef, watch } from 'vue';
import { inferFixedSetConstraint, type OptimizerSetConstraint } from '@leyline/engine';
import type { StatKey } from '@leyline/schema';
import AnalysisContextBar from '../../components/analysis/AnalysisContextBar.vue';
import WorkspacePageLayout from '../../components/layout/WorkspacePageLayout.vue';
import LibraryEmptyState from '../../components/library/LibraryEmptyState.vue';
import {
  PROJECTION_SCOPE_OPTIONS,
  PROJECTION_SOURCE_OPTIONS,
  PROJECTION_TAB_OPTIONS,
  SINGLE_PROJECTION_SUBKINDS,
  collectBuildFiveStarArtifacts,
  hasCompleteFiveSlots,
  loadFiveStarProjectionSets,
  mergeUniqueArtifacts,
  resolveDefaultProjectionSetId,
  toGeneratedAccountArtifact,
} from '../../components/projection/projection-options';
import type { SetEntry } from '../../components/projection/projection-charts';
import ProjectionEvolutionPanel from '../../components/projection/ProjectionEvolutionPanel.vue';
import ProjectionGeneratorPanel from '../../components/projection/ProjectionGeneratorPanel.vue';
import ProjectionRerollPanel from '../../components/projection/ProjectionRerollPanel.vue';
import ProjectionRoiPanel from '../../components/projection/ProjectionRoiPanel.vue';
import ChoiceGroup from '../../components/ui/ChoiceGroup.vue';
import ConfirmationDialog from '../../components/ui/ConfirmationDialog.vue';
import { useArtifactProjection } from '../../composables/analysis/use-artifact-projection';
import { useArtifactWriteback } from '../../composables/analysis/use-artifact-writeback';
import { useDamageAnalysisPage } from '../../composables/analysis/use-damage-analysis-page';
import { useErrorToast } from '../../composables/ui/use-error-toast';
import type { AccountArtifact } from '../../domain/account/account';
import { defaultEffectiveStats } from '../../domain/account/character-loadout-name';
import { resolveActiveAccountCharacter } from '../../domain/analysis/target-derivation';
import type { AnalysisSourceKind } from '../../domain/analysis/types';
import type {
  ArtifactGenerateResult,
  ProjectionScopeMode,
  ProjectionTabId,
} from '../../domain/projection/types';
import type { useAxisEditorStore } from '../../stores/axis/axis-editor';
import type { useAxisWorkspaceStore } from '../../stores/axis/axis-workspace';
import { useCharacterLoadoutsStore } from '../../stores/library/character-loadouts';
import '../../styles/domain-projection.css';

const SavedDamageList = defineAsyncComponent(() => import('../../components/calculator/SavedDamageList.vue'));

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

const {
  account, analysisSource, isTimelineSource, timelineScope, timelineScopeCounts, timelineSummary,
  effectiveTimelineProject, activeTimeRange, timelineDurationBoundsMs, hasAnalyzableTarget,
  activeTimelineOptimizeTarget, savedPickerOpen, loadedSaved, loadingSaved, loadError,
  liveSnapshot, isViewingSaved, activeDocument, activeSelectedLabel, activeRoleName, activeTeamName,
  standaloneElementLabel, activeWorking, activeCriticalDisplayValue, activeExpectedDisplayValue,
  activeDamageVisual, baselineExpectedDamage, artifacts, baseActor,
  setAnalysisSource, setTimelineScope, updateTimelineRange, syncWithCalculator, openSavedDamage, onSavedDeleted,
} = useDamageAnalysisPage(props.accountId, {
  initialMode: 'optimizer',
  getAxisStore: () => props.axisStore,
  getAxisEditorStore: () => props.axisEditorStore,
  onRequestAxis: () => emit('request-axis'),
});

const characterLoadouts = useCharacterLoadoutsStore();
const writeback = useArtifactWriteback();
const projection = useArtifactProjection();

const activeTab = ref<ProjectionTabId>('evolution');
const projectionScope = ref<ProjectionScopeMode>('single');
const selectedTimelineActorId = ref('');
const actionError = ref('');
const importingToInventory = ref(false);
const pendingImportResult = shallowRef<ArtifactGenerateResult | null>(null);
const fiveStarSets = shallowRef<SetEntry[]>([]);

useErrorToast(loadError);
useErrorToast(projection.error);
useErrorToast(actionError);

onMounted(async () => {
  try {
    fiveStarSets.value = await loadFiveStarProjectionSets();
  } catch (cause) {
    actionError.value = cause instanceof Error ? cause.message : '圣遗物套装列表读取失败。';
  }
});

const contextBarProps = computed(() => ({
  artifacts: artifacts.value,
  roleName: activeRoleName.value,
  teamName: activeTeamName.value,
  working: activeWorking.value,
  selectedLabel: activeSelectedLabel.value,
  standaloneElementLabel: standaloneElementLabel.value,
  criticalValue: activeCriticalDisplayValue.value,
  expectedValue: activeExpectedDisplayValue.value,
  damageVisual: activeDamageVisual.value,
}));

const fiveStarSetNameMap = computed(() => new Map(fiveStarSets.value.map(item => [item.id, item.name])));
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
const teamActorSpecs = computed(() =>
  timelineBuiltActors.value.map(actor => ({
    actorId: actor.id,
    actorName: actor.name ?? actor.build?.character.identity.name ?? actor.id,
    defaultSetConstraint: (actor.build ? inferFixedSetConstraint(actor.build) : { mode: 'any' }) as OptimizerSetConstraint,
  })),
);
const defaultTimelineActorId = computed(() => {
  const built = timelineBuiltActors.value;
  if (!built.length) return '';
  return timelineSummary.value?.byActor.find(row => built.some(actor => actor.id === row.actorId))?.actorId ?? built[0].id;
});

watch(canTeamProject, allowed => {
  if (!allowed && projectionScope.value !== 'single') projectionScope.value = 'single';
});
watch(
  [() => effectiveTimelineProject.value?.id, timelineBuiltActors, defaultTimelineActorId],
  () => {
    const built = timelineBuiltActors.value;
    if (!built.length) selectedTimelineActorId.value = '';
    else if (!built.some(actor => actor.id === selectedTimelineActorId.value)) {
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
const defaultSetId = computed(() => resolveDefaultProjectionSetId(targetActor.value?.build, fiveStarSets.value));
const equippedArtifacts = computed<AccountArtifact[]>(() =>
  collectBuildFiveStarArtifacts(targetActor.value?.build, account.account.id, account.account.artifacts, fiveStarSetNameMap.value),
);
const canRunProjection = computed(() =>
  hasAnalyzableTarget.value && Boolean(targetActorId.value) && Boolean(targetActor.value?.build),
);
const canApplyToCalculator = computed(() =>
  Boolean(targetActor.value?.build && (activeDocument.value || (isTimelineSource.value && effectiveTimelineProject.value))),
);

const activeSub = computed(() => projection.running.value ? projection.activeSubkind.value : null);
const evolutionRunning = computed(() => activeSub.value === 'evolution' || activeSub.value === 'team-evolution');
const roiRunning = computed(() => activeSub.value === 'roi' || activeSub.value === 'team-roi');
const generatorRunning = computed(() => activeSub.value === 'generate');
const rerollRunning = computed(() =>
  activeSub.value !== null && !evolutionRunning.value && !roiRunning.value && !generatorRunning.value,
);

watch(targetActorId, () => {
  for (const subkind of SINGLE_PROJECTION_SUBKINDS) projection.clear(subkind);
});
watch(
  [
    analysisSource, () => loadedSaved.value?.id, () => activeDocument.value?.recordId, () => account.account.id,
    timelineScope, () => effectiveTimelineProject.value?.id,
    () => (isTimelineSource.value || isViewingSaved.value ? undefined : liveSnapshot.value?.revision),
    () => activeTimeRange.value?.startMs, () => activeTimeRange.value?.endMs,
    () => (isTimelineSource.value ? props.axisStore?.currentSignature : undefined),
  ],
  () => projection.clear(),
);

function dispatchSingle(subkind: string, options: Record<string, unknown>) {
  if (!canRunProjection.value || !targetActorId.value) return;
  const targetPayload = isTimelineSource.value
    ? (activeTimelineOptimizeTarget.value ? { target: { ...activeTimelineOptimizeTarget.value, actorId: targetActorId.value }, actorId: targetActorId.value } : null)
    : (activeDocument.value ? { document: activeDocument.value, actorId: targetActorId.value } : null);
  if (!targetPayload) return;
  void projection.run({ ...targetPayload, subkind, ...options } as Parameters<typeof projection.run>[0]);
}

function dispatchTeam(subkind: string, options: Record<string, unknown>) {
  if (!isTeamMode.value || !hasAnalyzableTarget.value || !activeTimelineOptimizeTarget.value) return;
  void projection.run({ target: activeTimelineOptimizeTarget.value, subkind, ...options } as Parameters<typeof projection.run>[0]);
}

const teamDustArtifacts = () => timelineBuiltActors.value.flatMap(actor =>
  collectBuildFiveStarArtifacts(actor.build, account.account.id, account.account.artifacts, fiveStarSetNameMap.value),
);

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
  return matched
    ? characterLoadouts.effectiveStats(account.account.id, matched.id, roleLabel ?? matched.name)
    : defaultEffectiveStats(roleLabel ?? '');
}

async function handleApplyToCalculator(result: ArtifactGenerateResult) {
  if (!hasCompleteFiveSlots(result) || !targetActorId.value || !targetActor.value?.build) return;
  const actorId = targetActorId.value;
  const targetBuild = targetActor.value.build;
  actionError.value = '';
  try {
    const status = await writeback.applyPiecesToCalculator({
      targetBuild,
      actorId,
      pieces: result.pieces.map(piece => toGeneratedAccountArtifact(piece, fiveStarSetNameMap.value)),
      isTimelineSource: isTimelineSource.value,
      isViewingSaved: isViewingSaved.value,
      liveSnapshot: liveSnapshot.value,
      activeDocument: activeDocument.value,
      timelineProject: effectiveTimelineProject.value,
      isStillCurrent: () => targetActorId.value === actorId && targetActor.value?.build === targetBuild,
    });
    if (status === 'applied') writeback.toast.show('已将生成的 5 件圣遗物应用到伤害计算器', { tone: 'info' });
    else if (status === 'imported') writeback.toast.show('已将生成配装导入到伤害计算器', { tone: 'info' });
  } catch (cause) {
    actionError.value = cause instanceof Error ? cause.message : '应用到伤害计算器失败。';
  }
}

function handleSaveCombination(result: ArtifactGenerateResult) {
  if (!hasCompleteFiveSlots(result)) return;
  actionError.value = '';
  try {
    const saved = writeback.saveCombination({
      items: result.pieces.map(piece => toGeneratedAccountArtifact(piece, fiveStarSetNameMap.value)),
      effectiveStats: resolveTargetEffectiveStats(),
      referenceName: targetRoleName.value ?? '',
      targetBuild: targetActor.value?.build,
    });
    writeback.toast.show(
      saved.duplicate ? '账号组合库中已存在相同的 5 件圣遗物组合' : '已将生成的 5 件圣遗物存为圣遗物组合',
      { tone: 'info' },
    );
  } catch (cause) {
    actionError.value = cause instanceof Error ? cause.message : '保存圣遗物组合失败。';
  }
}

function confirmImportToInventory() {
  const result = pendingImportResult.value;
  if (!result || importingToInventory.value) return;
  importingToInventory.value = true;
  actionError.value = '';
  try {
    const added = writeback.addArtifactsToInventory({
      items: result.pieces.map(piece => toGeneratedAccountArtifact(piece, fiveStarSetNameMap.value, 'manual')),
    });
    pendingImportResult.value = null;
    if (added > 0) writeback.toast.show(`已将 ${added} 件生成的圣遗物加入圣遗物库`, { tone: 'info' });
  } catch (cause) {
    actionError.value = cause instanceof Error ? cause.message : '加入圣遗物库失败。';
  } finally {
    importingToInventory.value = false;
  }
}
</script>

<template>
  <WorkspacePageLayout variant="workbench" class="artifact-projection" label="圣遗物推演">
    <template #toolbar>
      <div class="workspace-page-toolbar-lead">
        <ChoiceGroup
          joined
          small
          tone="anemo"
          label="推演来源"
          :model-value="analysisSource"
          :options="PROJECTION_SOURCE_OPTIONS"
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
    </template>

    <p v-if="!isTimelineSource && loadingSaved && !activeDocument" class="library-page-status" role="status">正在读取…</p>

    <template v-else-if="isTimelineSource">
      <AnalysisContextBar
        v-if="axisStore"
        source="timeline"
        v-bind="contextBarProps"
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

    <AnalysisContextBar v-else source="calculator" v-bind="contextBarProps" />

    <template v-if="hasAnalyzableTarget">
      <div class="workspace-page-header">
        <ChoiceGroup
          joined
          small
          tone="anemo"
          label="圣遗物推演模块"
          :model-value="activeTab"
          :options="PROJECTION_TAB_OPTIONS"
          @update:model-value="activeTab = $event as ProjectionTabId"
        />

        <div v-if="canTeamProject" class="workspace-page-row">
          <span class="workspace-page-label">推演范围</span>
          <ChoiceGroup
            joined
            small
            tone="anemo"
            label="推演范围"
            :model-value="projectionScope"
            :options="PROJECTION_SCOPE_OPTIONS"
            @update:model-value="projectionScope = $event as ProjectionScopeMode"
          />
          <template v-if="!isTeamMode || activeTab === 'generator'">
            <span class="workspace-page-label">推演角色</span>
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
        @run="dispatchSingle('evolution', { ...$event, inventory: account.account.artifacts })"
        @run-team="dispatchTeam('team-evolution', { ...$event, inventory: account.account.artifacts })"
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
        @run="dispatchSingle('roi', { ...$event, inventory: account.account.artifacts })"
        @run-team="dispatchTeam('team-roi', { ...$event, inventory: account.account.artifacts })"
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
        @run-dust-single="dispatchSingle('dust-single', $event)"
        @run-dust-rank="dispatchSingle('dust-rank', { ...$event, inventory: mergeUniqueArtifacts(account.account.artifacts, equippedArtifacts) })"
        @run-elixir="dispatchSingle('elixir', $event)"
        @run-upgrade="dispatchSingle('upgrade', $event)"
        @run-team-dust-rank="dispatchTeam('team-dust-rank', { ...$event, inventory: mergeUniqueArtifacts(account.account.artifacts, teamDustArtifacts()) })"
        @run-team-elixir="dispatchTeam('team-elixir', $event)"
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
        @run="dispatchSingle('generate', $event)"
        @cancel="projection.cancel"
        @clear="projection.clear('generate')"
        @apply-to-calculator="handleApplyToCalculator"
        @save-combination="handleSaveCombination"
        @import-to-inventory="pendingImportResult = $event.pieces.length ? $event : null"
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
  </WorkspacePageLayout>
</template>
