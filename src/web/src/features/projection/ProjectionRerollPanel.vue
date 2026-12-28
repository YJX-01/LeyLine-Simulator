<script setup lang="ts">
import { computed, provide, ref } from 'vue';
import type {
  DustInventoryRankResult,
  DustRerollResult,
  ElixirAnalysisResult,
  ProjectionProgress,
  UpgradeDecisionResult,
} from '@leyline/engine';
import { formatAnalysisProgressPhase } from '../../entities/project/analysis/use-analysis-worker';
import type { AccountArtifact } from '../../entities/account/model/account';
import ChoiceGroup from '../../shared/workbench/ChoiceGroup.vue';
import {
  PROJECTION_REROLL_CONTEXT_KEY,
  REROLL_SUBTAB_OPTIONS,
  type SetEntry,
  type TeamActorOptionInput,
} from './projection-options';
import ProjectionDustPanel from './ProjectionDustPanel.vue';
import ProjectionElixirPanel from './ProjectionElixirPanel.vue';
import ProjectionPanelFrame from './ProjectionPanelFrame.vue';
import ProjectionUpgradePanel from './ProjectionUpgradePanel.vue';
import type {
  ProjectionRerollSubtab,
  ProjectionTaskFor,
} from './types';

const props = withDefaults(defineProps<{
  sets: readonly SetEntry[];
  defaultSetId: string;
  baseDamage: number | null;
  running: boolean;
  progress: ProjectionProgress | null;
  error?: string;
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
}>(), {
  error: '',
  isTeamMode: false,
  teamActors: () => [],
  teamDustRankResult: null,
  teamElixirResult: null,
});

const emit = defineEmits<{
  'run-dust-single': [options: Omit<ProjectionTaskFor<'dust-single'>, 'subkind' | 'document' | 'target' | 'actorId' | 'candidateSets'>];
  'run-dust-rank': [options: Omit<ProjectionTaskFor<'dust-rank'>, 'subkind' | 'document' | 'target' | 'actorId' | 'candidateSets' | 'inventory'>];
  'run-elixir': [options: Omit<ProjectionTaskFor<'elixir'>, 'subkind' | 'document' | 'target' | 'actorId' | 'candidateSets'>];
  'run-upgrade': [options: Omit<ProjectionTaskFor<'upgrade'>, 'subkind' | 'document' | 'target' | 'actorId' | 'candidateSets'>];
  'run-team-dust-rank': [options: Omit<ProjectionTaskFor<'team-dust-rank'>, 'subkind' | 'document' | 'target' | 'actorId' | 'candidateSets' | 'inventory'>];
  'run-team-elixir': [options: Omit<ProjectionTaskFor<'team-elixir'>, 'subkind' | 'document' | 'target' | 'actorId' | 'candidateSets'>];
  cancel: [];
}>();

const activeSubtab = ref<ProjectionRerollSubtab>('dust');
const progressPhaseLabel = computed(() => formatAnalysisProgressPhase(props.progress?.phase, { fallback: '推演计算中' }));

provide(PROJECTION_REROLL_CONTEXT_KEY, {
  sets: computed(() => props.sets),
  defaultSetId: computed(() => props.defaultSetId),
  running: computed(() => props.running),
  canRun: computed(() => props.canRun),
  equippedArtifacts: computed(() => props.equippedArtifacts),
  inventoryArtifacts: computed(() => props.inventoryArtifacts),
  isTeamMode: computed(() => props.isTeamMode),
  teamActors: computed(() => props.teamActors),
});
</script>

<template>
  <ProjectionPanelFrame
    title="重塑与强化"
    aria-label="重塑与强化"
    :base-damage="baseDamage"
    base-damage-format="expected"
    :running="running"
    :progress="progress"
    :progress-phase-label="progressPhaseLabel"
    progress-label="推演计算进度"
    progress-variant="banner"
    :error="error"
    hide-action-buttons
  >
    <template #actions>
      <ChoiceGroup
        joined
        small
        tone="primary"
        label="重塑与强化子页"
        :model-value="activeSubtab"
        :options="REROLL_SUBTAB_OPTIONS"
        @update:model-value="activeSubtab = $event as ProjectionRerollSubtab"
      />
    </template>

    <ProjectionDustPanel
      v-show="activeSubtab === 'dust'"
      :dust-single-result="dustSingleResult"
      :dust-rank-result="dustRankResult"
      :team-dust-rank-result="teamDustRankResult"
      @run-dust-single="emit('run-dust-single', $event)"
      @run-dust-rank="emit('run-dust-rank', $event)"
      @run-team-dust-rank="emit('run-team-dust-rank', $event)"
      @cancel="emit('cancel')"
    />
    <ProjectionElixirPanel
      v-show="activeSubtab === 'elixir'"
      :elixir-result="elixirResult"
      :team-elixir-result="teamElixirResult"
      @run-elixir="emit('run-elixir', $event)"
      @run-team-elixir="emit('run-team-elixir', $event)"
      @cancel="emit('cancel')"
    />
    <ProjectionUpgradePanel
      v-show="activeSubtab === 'upgrade'"
      :upgrade-result="upgradeResult"
      @run-upgrade="emit('run-upgrade', $event)"
      @cancel="emit('cancel')"
    />
  </ProjectionPanelFrame>
</template>
