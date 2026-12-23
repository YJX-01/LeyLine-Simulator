<script setup lang="ts">
import { computed, provide, ref } from 'vue';
import { formatAnalysisProgressPhase } from '../../composables/analysis/use-analysis-worker';
import type { AccountArtifact } from '../../domain/account/account';
import { formatExpected } from '../../domain/calculator';
import type {
  DustInventoryRankResult,
  DustRankTaskPayload,
  DustRerollResult,
  DustSingleTaskPayload,
  ElixirAnalysisResult,
  ElixirTaskPayload,
  ProjectionProgressPayload,
  ProjectionRerollSubtab,
  TeamDustRankTaskPayload,
  TeamElixirTaskPayload,
  UpgradeDecisionResult,
  UpgradeDecisionTaskPayload,
} from '../../domain/projection/types';
import { formatExactInteger } from '../charts/echarts-theme';
import ChoiceGroup from '../ui/ChoiceGroup.vue';
import type { SetEntry, TeamActorOptionInput } from './projection-charts';
import { PROJECTION_REROLL_CONTEXT_KEY, REROLL_SUBTAB_OPTIONS } from './projection-options';
import ProjectionDustPanel from './ProjectionDustPanel.vue';
import ProjectionElixirPanel from './ProjectionElixirPanel.vue';
import ProjectionProgressBanner from './ProjectionProgressBanner.vue';
import ProjectionUpgradePanel from './ProjectionUpgradePanel.vue';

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

const activeSubtab = ref<ProjectionRerollSubtab>('dust');
const progressPhaseLabel = computed(() => formatAnalysisProgressPhase(props.progress?.phase, { fallback: '推演计算中' }));

provide(PROJECTION_REROLL_CONTEXT_KEY, {
  sets: computed(() => props.sets),
  defaultSetId: computed(() => props.defaultSetId),
  running: computed(() => props.running),
  canRun: computed(() => props.canRun),
  equippedArtifacts: computed(() => props.equippedArtifacts),
  inventoryArtifacts: computed(() => props.inventoryArtifacts),
  isTeamMode: computed(() => Boolean(props.isTeamMode)),
  teamActors: computed(() => props.teamActors ?? []),
});
</script>

<template>
  <section class="ui-panel-section projection-panel" aria-label="重塑与强化">
    <header class="ui-panel-head">
      <div class="ui-panel-title-group">
        <h2>重塑与强化</h2>
        <span v-if="baseDamage !== null" class="ui-meta-pill" :title="`当前基准精确值：${formatExactInteger(baseDamage)}`">
          当前基准 {{ formatExpected(baseDamage) }}
        </span>
      </div>
      <ChoiceGroup
        joined
        small
        tone="anemo"
        label="重塑与强化子页"
        :model-value="activeSubtab"
        :options="REROLL_SUBTAB_OPTIONS"
        @update:model-value="activeSubtab = $event as ProjectionRerollSubtab"
      />
    </header>

    <ProjectionProgressBanner v-if="running" :progress="progress" :phase-label="progressPhaseLabel" variant="banner" label="推演计算进度" />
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
  </section>
</template>
