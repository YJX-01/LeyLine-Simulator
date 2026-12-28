<script setup lang="ts">
import { computed } from 'vue';
import type { Build } from '@leyline/schema';
import { formatGameStat } from '../../entities/account/model/account';
import type { AnalysisSourceKind } from '../../entities/project/analysis/types';
import type { OptimizationCandidateView } from './types';
import { formatExpected } from '../../entities/combat';
import ArtifactSetSummary from '../../entities/account/artifacts/ArtifactSetSummary.vue';
import EquipmentStrip from '../../entities/account/artifacts/EquipmentStrip.vue';
import StatLabel from '../../shared/game/StatLabel.vue';
import UiBadge from '../../shared/ui/UiBadge.vue';
import UiButton from '../../shared/ui/UiButton.vue';
import UiCard from '../../shared/ui/UiCard.vue';
import {
  deltaToneClass,
  exactDamageTooltip,
  exactDeltaTooltip,
  exactStatTooltip,
  formatCandidateSetSummary,
  formatSignedDelta,
  formatSignedPercent,
  orderedEntries,
  panelStatOrder,
} from './optimizer-view-model';

const props = withDefaults(defineProps<{
  candidate: OptimizationCandidateView;
  setNameMap: ReadonlyMap<string, string>;
  artifactMain?: Build['artifactMain'];
  favoriteLevels?: Readonly<Record<string, number>>;
  source?: AnalysisSourceKind;
}>(), {
  artifactMain: undefined,
  favoriteLevels: undefined,
  source: 'calculator',
});

const emit = defineEmits<{
  compare: [candidate: OptimizationCandidateView];
  apply: [candidate: OptimizationCandidateView];
  'save-combination': [candidate: OptimizationCandidateView, actorId?: string];
  'save-loadout': [candidate: OptimizationCandidateView, actorId?: string];
}>();

const isTeamCandidate = computed(() => Boolean(props.candidate.actors && props.candidate.actors.length > 1));
const singleActorName = computed(() =>
  props.source === 'timeline' && props.candidate.actors?.length === 1
    ? props.candidate.actors[0].actorName
    : undefined,
);
const damageLabel = computed(() => (props.source === 'timeline' ? '目标期望总伤' : '期望伤害'));
const applyLabel = computed(() => (props.source === 'timeline' ? '应用到时间轴' : '应用到计算器'));
</script>

<template>
  <UiCard
    as="li"
    surface="base"
    padding="md"
    :tone="candidate.rank === 1 ? 'primary' : undefined"
    :selected="candidate.rank === 1"
    class="candidate-card"
    :class="{ 'is-top1': candidate.rank === 1 }"
    data-testid="optimizer-candidate-card"
  >
    <header class="ui-split candidate-header">
      <div class="ui-cluster candidate-identity">
        <UiBadge
          variant="outline"
          :tone="candidate.rank === 1 ? 'primary' : 'neutral'"
        >第 {{ candidate.rank }} 名</UiBadge>
        <template v-if="isTeamCandidate">
          <div class="candidate-set-meta">
            <strong class="candidate-set-name">整队联合方案（{{ candidate.actors!.length }} 名队员无冲突）</strong>
          </div>
        </template>
        <template v-else>
          <ArtifactSetSummary :artifacts="candidate.pieces" :size="48" />
          <div class="candidate-set-meta">
            <strong class="candidate-set-name">
              <template v-if="singleActorName">{{ singleActorName }} </template>
              {{ formatCandidateSetSummary(candidate.setCounts, setNameMap) }}
            </strong>
          </div>
        </template>
      </div>

      <div class="ui-cluster candidate-damage-group">
        <div class="damage-readout">
          <span class="ui-kpi-meta readout-label">{{ damageLabel }}</span>
          <strong
            class="ui-tabular candidate-damage"
            :title="exactDamageTooltip(candidate.expectedDamage)"
          >{{ formatExpected(candidate.expectedDamage) }}</strong>
        </div>
        <div v-if="candidate.delta !== null && candidate.deltaPercent !== null" class="damage-readout">
          <span class="ui-kpi-meta readout-label">较当前基准</span>
          <strong
            class="ui-tabular candidate-delta"
            :class="deltaToneClass(candidate.delta)"
            :title="exactDeltaTooltip(candidate)"
          >{{ formatSignedDelta(candidate.delta) }}（{{ formatSignedPercent(candidate.deltaPercent) }}）</strong>
        </div>
      </div>
    </header>

    <div v-if="isTeamCandidate" class="ui-stack" data-gap="md">
      <UiCard
        v-for="actorChoice in candidate.actors"
        :key="actorChoice.actorId"
        role="region"
        surface="raised"
        padding="sm"
        :aria-label="`${actorChoice.actorName} 圣遗物方案`"
      >
        <div class="ui-cluster">
          <strong class="team-actor-name">{{ actorChoice.actorName }}</strong>
          <ArtifactSetSummary :artifacts="actorChoice.pieces" :size="36" />
          <span class="team-actor-set">{{ formatCandidateSetSummary(actorChoice.setCounts, setNameMap) }}</span>
          <div class="ui-cluster team-actor-actions" data-gap="sm">
            <UiButton
              variant="soft"
              tone="primary"
              size="md"
              :title="`将 ${actorChoice.actorName} 的 5 件圣遗物存为组合`"
              @click="emit('save-combination', candidate, actorChoice.actorId)"
            >存为组合</UiButton>
            <UiButton
              variant="soft"
              tone="special"
              size="md"
              :title="`将 ${actorChoice.actorName} 的方案存为角色配置`"
              @click="emit('save-loadout', candidate, actorChoice.actorId)"
            >存为配置</UiButton>
          </div>
        </div>

        <dl class="candidate-panel-stats" :aria-label="`${actorChoice.actorName} 静态面板摘要`">
          <div
            v-for="statItem in panelStatOrder"
            :key="statItem.key"
            class="panel-stat-cell"
            :title="exactStatTooltip(statItem.stat, actorChoice.panel[statItem.key])"
          >
            <dt>
              <StatLabel :stat="statItem.stat" icon-only :size="16" />
              <span>{{ statItem.label }}</span>
            </dt>
            <dd class="ui-tabular">{{ formatGameStat(statItem.stat, actorChoice.panel[statItem.key], false) }}</dd>
          </div>
        </dl>

        <EquipmentStrip
          :entries="orderedEntries(actorChoice.pieces)"
          :main-table="artifactMain"
          :favorite-levels="favoriteLevels"
          hide-wearers
          :aria-label="`${actorChoice.actorName} 五件圣遗物详情`"
        />
      </UiCard>
    </div>

    <template v-else>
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
          <dd class="ui-tabular">{{ formatGameStat(statItem.stat, candidate.panel[statItem.key], false) }}</dd>
        </div>
      </dl>

      <EquipmentStrip
        :entries="orderedEntries(candidate.pieces)"
        :main-table="artifactMain"
        :favorite-levels="favoriteLevels"
        hide-wearers
        aria-label="五件圣遗物详情"
      />
    </template>

    <footer class="ui-cluster candidate-actions" data-justify="end">
      <UiButton
        variant="soft"
        tone="info"
        size="md"
        @click="emit('compare', candidate)"
      >归因对比</UiButton>
      <UiButton
        tone="primary"
        size="md"
        @click="emit('apply', candidate)"
      >{{ applyLabel }}</UiButton>
      <UiButton
        v-if="!isTeamCandidate"
        variant="soft"
        tone="primary"
        size="md"
        @click="emit('save-combination', candidate)"
      >存为圣遗物组合</UiButton>
      <UiButton
        variant="soft"
        tone="special"
        size="md"
        @click="emit('save-loadout', candidate)"
      >{{ isTeamCandidate ? '整队存为角色配置' : '存为角色配置' }}</UiButton>
    </footer>
  </UiCard>
</template>
