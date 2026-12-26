<script setup lang="ts">
import { computed, defineAsyncComponent, ref } from 'vue';
import type { DamageCalculatorDocument } from '@leyline/schema';
import '../../styles/domain-analysis.css';
import { defaultTransformativeElement } from '../../domain/calculator';
import type { ReverseCritFilter } from '../../domain/analysis/types';
import { useDamageReverse } from './use-damage-reverse';
import { useErrorToast } from '../../composables/ui/use-error-toast';
import CharacterConfigurationCard from '../../components/account/characters/CharacterConfigurationCard.vue';
import TeamCard from '../../components/account/characters/TeamCard.vue';
import ReverseBuffPicker from './ReverseBuffPicker.vue';
import ReverseConstraintsPanel from './ReverseConstraintsPanel.vue';
import ReverseMatchResults from './ReverseMatchResults.vue';
import CalculatorDamageCard from '../../components/calculator/CalculatorDamageCard.vue';
import CalculatorDamagePicker from '../../components/calculator/CalculatorDamagePicker.vue';
import CalculatorEnemySettings from '../../components/calculator/CalculatorEnemySettings.vue';
import CalculatorHitConditions from '../../components/calculator/CalculatorHitConditions.vue';
import CharacterCatalogBrowser from '../../components/library/CharacterCatalogBrowser.vue';
import WorkspacePageLayout from '../../components/layout/WorkspacePageLayout.vue';
import ChoiceGroup from '../../components/ui/ChoiceGroup.vue';
import DisclosureHeading from '../../components/ui/DisclosureHeading.vue';
import GameIcon from '../../components/ui/GameIcon.vue';
import SlotPlaceholder from '../../components/ui/SlotPlaceholder.vue';
import WorkbenchDialog from '../../components/ui/WorkbenchDialog.vue';

const TeamLibraryPanel = defineAsyncComponent(() => import('../../components/account/characters/TeamLibraryPanel.vue'));
const CharacterSelectionDialog = defineAsyncComponent(
  () => import('../../components/account/characters/CharacterSelectionDialog.vue'),
);
const CharacterDetailDialog = defineAsyncComponent(
  () => import('../../components/account/characters/CharacterDetailDialog.vue'),
);

const props = defineProps<{ accountId?: string }>();
const emit = defineEmits<{ 'open-in-calculator': [document: DamageCalculatorDocument] }>();

const state = useDamageReverse(props.accountId);
const basicsExpanded = ref(true);
const constraintsExpanded = ref(false);
const resultsExpanded = ref(true);
const alternativesExpanded = ref(false);
const openMatchIds = ref(new Set<string>());

useErrorToast(state.error);
useErrorToast(state.workerError);

const critOptions: { value: ReverseCritFilter; label: string }[] = [
  { value: 'any', label: '不限' },
  { value: 'critical', label: '暴击' },
  { value: 'noncritical', label: '未暴击' },
];

const hasCharacter = computed(() => Boolean(state.character.value?.build));
const hasLockedHitCard = computed(() => Boolean(state.locked.lockedHitChoice.value || state.locked.lockedStandalone.value));
const hasLockedSubConditions = computed(() => Boolean(
  state.locked.lockedHit.value && (
    state.locked.lockedStandalone.value?.family === 'swirl'
    || state.locked.lockedStandalone.value?.family === 'stellar-swirl'
    || state.locked.selectableRadianceSpec.value
    || state.locked.hitInputs.value.length > 0
    || state.locked.extraEventFields.value.length > 0
  ),
));
const swirlPreviewElement = computed(() =>
  state.locked.lockedStandalone.value?.family === 'swirl'
    ? state.locked.lockedStandalone.value.element
    : defaultTransformativeElement(state.project.value?.candidate.actors ?? [], 'swirl'),
);
const characterSelectedId = computed(() => {
  if (state.sources.teamProject.value) return state.actorId.value;
  const prefix = `${state.sources.characterSource.value}:`;
  return state.sources.source.value.startsWith(prefix)
    ? state.sources.source.value.slice(prefix.length)
    : undefined;
});
const detachedEditor = computed(() => {
  const editor = state.sources.editor.value;
  if (!editor?.snapshot) return undefined;
  return {
    account: editor.snapshot,
    effectiveStats: state.sources.effectiveStats(state.character.value?.name ?? ''),
    linked: editor.linked,
    apply: state.sources.saveSnapshotDraft,
  };
});
const detachedCatalog = computed(() => {
  const session = state.sources.catalogSession.value;
  if (!session) return undefined;
  return {
    account: session.snapshot,
    effectiveStats: state.sources.effectiveStats(session.character.name),
    linked: session.linked,
    apply: state.sources.saveCatalogSnapshotDraft,
  };
});

function toggleMatch(id: string) {
  const next = new Set(openMatchIds.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  openMatchIds.value = next;
}

function runSearch() {
  resultsExpanded.value = true;
  alternativesExpanded.value = false;
  openMatchIds.value = new Set();
  void state.startReverse();
}
</script>

<template>
  <WorkspacePageLayout variant="workbench" container-name="reverse" class="an-reverse" label="伤害反推">
    <template #toolbar>
      <div class="workspace-page-toolbar-lead">
        <button
          v-if="state.liveCalculatorSnapshot.value"
          type="button"
          class="ui-action soft"
          data-accent="hydro"
          :disabled="state.running.value"
          @click="state.loadFromCalculator"
        >从计算器载入</button>
      </div>
      <div class="library-page-actions">
        <button
          v-if="state.result.value && !state.running.value"
          type="button"
          class="ui-action soft"
          data-accent="hydro"
          @click="state.clearResult"
        >清空结果</button>
        <button
          type="button"
          class="ui-action soft"
          :disabled="state.running.value"
          @click="state.resetAll"
        >重置</button>
      </div>
    </template>

    <section
      class="library-section workspace-page-stack workspace-page-stack--md"
      aria-labelledby="reverse-basics-title"
    >
      <header class="workspace-page-section-head">
        <DisclosureHeading
          title="基础信息"
          title-id="reverse-basics-title"
          controls="reverse-basics-body"
          :expanded="basicsExpanded"
          @toggle="basicsExpanded = !basicsExpanded"
        />
      </header>
      <div id="reverse-basics-body" v-show="basicsExpanded" class="workspace-page-stack workspace-page-stack--md">
        <div class="slot-pair" aria-label="队伍、角色、伤害与增益选择">
          <TeamCard
            v-if="state.sources.selectedTeam.value && state.sources.teamProject.value"
            class="reverse-team equipment-slot-card"
            data-density="compact"
            action="replace"
            :name="state.sources.selectedTeam.value.name"
            :members="state.sources.teamProject.value.candidate.actors"
            :title="state.sources.selectedTeam.value.name"
            :style="{ '--member-count': state.sources.teamProject.value.candidate.actors.length || 1 }"
            aria-label="选择队伍"
            aria-haspopup="dialog"
            :disabled="state.running.value"
            @click="state.picker.value = 'team'"
          />
          <button
            v-else
            type="button"
            class="selection-tile primary-slot equipment-slot-card"
            data-density="compact"
            data-empty="true"
            data-card-action="select"
            aria-haspopup="dialog"
            :disabled="state.running.value"
            @click="state.picker.value = 'team'"
          >
            <SlotPlaceholder label="选择队伍" />
          </button>

          <CharacterConfigurationCard
            v-if="state.character.value?.build"
            class="slot-configuration equipment-slot-card"
            data-density="compact"
            compact
            truncate-name
            :character-name="state.character.value.name"
            :configuration-name="state.configurationName.value"
            :build="state.character.value.build"
            :entries="state.entries.value"
            :basis="state.basis.value"
            :effective-stats="state.sources.effectiveStats(state.character.value.name)"
            :open-label="`查看${state.character.value.name}详情`"
            :replace-label="state.running.value ? undefined : `更换${state.character.value.name}`"
            @open="state.sources.openCharacterDetails"
            @replace="state.sources.openCharacters"
          />
          <button
            v-else
            type="button"
            class="selection-tile primary-slot equipment-slot-card"
            data-density="compact"
            data-empty="true"
            data-card-action="select"
            aria-haspopup="dialog"
            :disabled="state.running.value"
            @click="state.sources.openCharacters"
          >
            <SlotPlaceholder label="选择角色" />
          </button>

          <button
            type="button"
            class="selection-tile damage-slot"
            data-density="compact"
            :data-empty="!hasLockedHitCard"
            :data-card-action="hasLockedHitCard ? undefined : 'select'"
            :class="{ 'equipment-slot-card': !hasLockedHitCard }"
            aria-label="选择伤害"
            aria-haspopup="dialog"
            :disabled="!hasCharacter || state.running.value"
            @click="state.picker.value = 'damage'"
          >
            <CalculatorDamageCard
              v-if="hasLockedHitCard"
              class="equipment-slot-card"
              data-density="compact"
              :hit="state.locked.lockedHitChoice.value"
              :family="state.locked.lockedStandalone.value?.family"
              :element="state.locked.lockedStandalone.value?.element"
              :coefficient="state.locked.lockedStandalone.value?.coefficient"
              :rules="state.project.value?.reactionRules"
              single-contributor
            />
            <SlotPlaceholder v-else label="选择伤害（不限）" />
          </button>

          <button
            type="button"
            class="selection-tile buff-summary-slot equipment-slot-card"
            data-density="compact"
            data-card-action="select"
            aria-label="配置增益约束"
            aria-haspopup="dialog"
            :disabled="!hasCharacter || state.running.value"
            @click="state.picker.value = 'buff'"
          >
            <div v-if="hasCharacter" class="buff-constraint-summary">
              <div class="workspace-page-row workspace-page-row--tight">
                <span class="workspace-page-chip" data-tone="anemo">生效 {{ state.buffSummary.value.lockedOn }}</span>
                <span class="workspace-page-chip" data-tone="hydro">未知 {{ state.buffSummary.value.unknown }}</span>
                <span class="workspace-page-chip" data-tone="pyro">排除 {{ state.buffSummary.value.lockedOff }}</span>
              </div>
              <div v-if="state.buffSummary.value.lockedOnIcons.length" class="workspace-page-row workspace-page-row--tight">
                <span
                  v-for="item in state.buffSummary.value.lockedOnIcons.slice(0, 10)"
                  :key="item.id"
                  class="buff-mini-icon"
                  :title="item.label"
                >
                  <GameIcon
                    :kind="item.icon.kind"
                    :id="item.icon.id"
                    :monochrome="item.icon.kind === 'constellations' || item.icon.kind === 'buffs'"
                    :size="24"
                  >
                    <template #fallback><GameIcon kind="stats" id="elementalMastery" :size="20" /></template>
                  </GameIcon>
                </span>
                <span v-if="state.buffSummary.value.lockedOnIcons.length > 10" class="buff-more-count">
                  +{{ state.buffSummary.value.lockedOnIcons.length - 10 }}
                </span>
              </div>
              <span v-else class="buff-summary-empty">点击设置增益生效或排除</span>
            </div>
            <SlotPlaceholder v-else label="增益约束" />
          </button>
        </div>

        <CalculatorHitConditions
          v-if="hasLockedSubConditions"
          :visible="true"
          :disabled="state.running.value"
          :damage="state.locked.lockedHitDamage.value"
          :infusion-choices="[]"
          :radiance-spec="state.locked.selectableRadianceSpec.value"
          :standalone="state.locked.lockedStandalone.value"
          :stellar-stage="state.locked.lockedStellarStage.value"
          :has-selected-choice="false"
          :reaction-choices="[]"
          :hit-inputs="state.locked.hitInputs.value"
          :extra-event-fields="state.locked.extraEventFields.value"
          :has-coordinated-dealer="false"
          coordinated-dealer-id=""
          :constellation="state.actor.value?.build?.constellation ?? 0"
          :query-facts="state.queryCharacter.value?.metadata.facts"
          party-infusion="none"
          :personal-infusion="false"
          absorbed-element="none"
          v-model:radiance-mode="state.locked.lockedRadianceMode.value"
          reaction-type="none"
          @set-reaction-element="state.locked.setLockedReactionElement"
          @set-stellar-stage="state.locked.setLockedStellarStage"
          @set-input="state.locked.setLockedInput"
          @set-extra-event-field="state.locked.setLockedExtraEventField"
        />

        <div class="target-grid" role="group" aria-label="目标伤害设置">
          <label class="workspace-page-stack workspace-page-stack--tight">
            <span class="workspace-page-label">实测伤害值</span>
            <input
              v-model="state.filters.targetDamageInput"
              type="text"
              inputmode="decimal"
              autocomplete="off"
              class="ui-control target-damage-input"
              placeholder="输入游戏内伤害数字"
              aria-label="实测伤害值"
              :disabled="state.running.value"
              @keydown.enter.prevent="state.canStart.value && runSearch()"
            >
          </label>
          <div class="workspace-page-stack workspace-page-stack--tight">
            <span class="workspace-page-label">暴击状态</span>
            <ChoiceGroup
              joined
              tone="electro"
              label="暴击状态"
              :disabled="state.running.value"
              :model-value="state.filters.critFilter"
              :options="critOptions"
              @update:model-value="state.filters.critFilter = $event as ReverseCritFilter"
            />
          </div>
          <div class="target-action">
            <button
              v-if="state.running.value"
              type="button"
              class="ui-action start-reverse-btn"
              data-accent="pyro"
              @click="state.cancelReverse"
            >停止计算</button>
            <button
              v-else
              type="button"
              class="ui-action start-reverse-btn"
              data-accent="anemo"
              :disabled="!state.canStart.value"
              @click="runSearch"
            >开始反推</button>
          </div>
        </div>
      </div>
    </section>

    <ReverseMatchResults
      v-if="state.running.value || state.result.value"
      :running="state.running.value"
      :progress="state.progress.value"
      :result="state.result.value"
      :target-damage="state.lastTargetDamage.value"
      :expanded="resultsExpanded"
      :alternatives-expanded="alternativesExpanded"
      :open-match-ids="openMatchIds"
      :build="state.actor.value?.build"
      :actors="state.project.value?.candidate.actors"
      @toggle="resultsExpanded = !resultsExpanded"
      @toggle-alternatives="alternativesExpanded = !alternativesExpanded"
      @toggle-match="toggleMatch"
      @open-in-calculator="emit('open-in-calculator', $event)"
    />

    <ReverseConstraintsPanel
      v-if="hasCharacter"
      :expanded="constraintsExpanded"
      :running="state.running.value"
      :has-character="hasCharacter"
      :locked-hit="state.locked.lockedHit.value"
      :include-standalone-reactions="state.filters.includeStandaloneReactions"
      :damage-groups="state.filters.damageGroups"
      :reactions="state.filters.reactions"
      :elements="state.filters.elements"
      :party-infusion="state.filters.partyInfusion"
      :personal-infusion="state.filters.personalInfusion"
      :absorbed-element="state.filters.absorbedElement"
      :enable-binary-search-stacks="state.filters.enableBinarySearchStacks"
      :available-reactions="state.availableReactions.value"
      :available-elements="state.availableElements.value"
      :available-infusion-options="state.availableInfusionOptions.value"
      :search-estimate="state.searchEstimate.value"
      @toggle="constraintsExpanded = !constraintsExpanded"
      @update:include-standalone-reactions="state.filters.includeStandaloneReactions = $event"
      @update:damage-groups="state.filters.damageGroups = $event"
      @update:reactions="state.filters.reactions = $event"
      @update:elements="state.filters.elements = $event"
      @update:party-infusion="state.filters.partyInfusion = $event"
      @update:personal-infusion="state.filters.personalInfusion = $event"
      @update:absorbed-element="state.filters.absorbedElement = $event"
      @update:enable-binary-search-stacks="state.filters.enableBinarySearchStacks = $event"
    />

    <CalculatorEnemySettings
      :enemy="state.enemy.value"
      :element="state.activeHighlightElement.value"
      :disabled="!state.project.value || state.running.value"
      @change="state.onEnemyChange"
    />

    <WorkbenchDialog v-if="state.picker.value === 'team'" title="选择队伍" center-title @close="state.picker.value = undefined">
      <template v-if="state.sources.selectedTeam.value" #header-leading>
        <button type="button" class="ui-action soft" data-size="md" @click="state.sources.chooseTeam()">清除队伍</button>
      </template>
      <WorkspacePageLayout variant="library" bare class="team-library" label="队伍">
        <TeamLibraryPanel
          pick
          :selected-id="state.sources.selectedTeam.value?.id"
          @select="state.sources.chooseTeam"
          @inspect="(characterId, presetId) => {
            state.picker.value = undefined;
            state.sources.editor.value = { characterId, presetId, complete: true };
          }"
        />
      </WorkspacePageLayout>
    </WorkbenchDialog>

    <CharacterSelectionDialog
      v-if="state.picker.value === 'character'"
      :members="state.sources.teamProject.value?.candidate.actors"
      :showcase-only="!state.sources.teamProject.value && state.sources.characterSource.value === 'showcase'"
      :selected-id="characterSelectedId"
      @close="state.picker.value = undefined"
      @select="state.sources.chooseCharacter"
    >
      <template v-if="!state.sources.teamProject.value && state.account.account.characters.length > 0" #header-leading>
        <ChoiceGroup
          joined
          small
          label="角色资料来源"
          :tone="state.sources.characterSource.value === 'showcase' ? 'electro' : 'hydro'"
          :model-value="state.sources.characterSource.value"
          :options="state.sources.sourceChoices.value"
          @update:model-value="state.sources.characterSource.value = $event as 'local' | 'showcase' | 'catalog'"
        />
      </template>
      <template v-if="!state.sources.teamProject.value && state.sources.characterSource.value === 'catalog'" #browser>
        <CharacterCatalogBrowser
          :selected-id="state.queryCharacter.value?.id"
          @select="state.sources.chooseCatalogCharacter"
        />
        <CharacterDetailDialog
          v-if="state.sources.catalogSession.value"
          :key="state.sources.catalogSession.value.characterId"
          :character-id="state.sources.catalogSession.value.characterId"
          :catalog-character="state.sources.catalogSession.value.character"
          :detached="detachedCatalog"
          @back="state.sources.catalogSession.value = undefined"
          @configuration-saved="(characterId, presetId) => state.sources.useSavedCatalogConfiguration(characterId, presetId)"
          @close="state.sources.catalogSession.value = undefined"
        />
      </template>
    </CharacterSelectionDialog>

    <CalculatorDamagePicker
      v-if="state.picker.value === 'damage'"
      :choices="state.hitChoices.value"
      :group-settings="state.queryCharacter.value?.metadata.calculator?.groups"
      :selected="state.locked.lockedHitChoice.value"
      :swirl-element="swirlPreviewElement"
      :selected-reaction="state.locked.lockedStandalone.value?.family"
      :reaction-rules="state.project.value?.reactionRules"
      @close="state.picker.value = undefined"
      @select="state.locked.selectLockedHit"
      @reaction="state.locked.selectLockedReaction"
    >
      <template v-if="hasLockedHitCard" #header-leading>
        <button
          type="button"
          class="ui-action soft"
          data-size="md"
          @click="state.locked.clearLockedHit(); state.picker.value = undefined"
        >不限分段</button>
      </template>
    </CalculatorDamagePicker>

    <ReverseBuffPicker
      v-if="state.picker.value === 'buff' && state.actorId.value"
      :groups="state.buffCardsBundle.value.groups"
      :actor-id="state.actorId.value"
      :constraints="state.filters.buffConstraints"
      @close="state.picker.value = undefined"
      @apply="state.applyBuffConstraints"
    />

    <CharacterDetailDialog
      v-if="state.sources.editor.value"
      :character-id="state.sources.editor.value.characterId"
      :preset-id="state.sources.editor.value.presetId"
      :complete="state.sources.editor.value.complete"
      :detached="detachedEditor"
      @configuration-saved="(characterId, presetId) => state.sources.useSavedConfiguration(characterId, presetId)"
      @close="state.sources.editor.value = undefined"
    />
  </WorkspacePageLayout>
</template>
