<script setup lang="ts">
import { computed, ref } from 'vue';
import type { DamageCalculatorDocument } from '@leyline/schema';
import { defaultTransformativeElement } from '../../entities/combat';
import type { ReverseCritFilter } from '@leyline/engine';
import { useDamageReverse } from './use-damage-reverse';
import { useErrorToast } from '../../shared/overlays/use-error-toast';
import { linkedBuffCards } from './reverse-damage';
import ReverseConstraintsPanel from './ReverseConstraintsPanel.vue';
import ReverseMatchResults from './ReverseMatchResults.vue';
import CalculatorActorRow from '../../entities/project/ui/CalculatorActorRow.vue';
import CalculatorBuffPicker from '../../entities/combat/ui/CalculatorBuffPicker.vue';
import CalculatorDamagePicker from '../../entities/combat/ui/CalculatorDamagePicker.vue';
import CalculatorEnemySettings from '../../entities/combat/ui/CalculatorEnemySettings.vue';
import CalculatorHitBuffRow from '../../entities/combat/ui/CalculatorHitBuffRow.vue';
import CalculatorHitConditions from '../../entities/combat/ui/CalculatorHitConditions.vue';
import CalculatorSourceDialogs from '../../entities/project/ui/CalculatorSourceDialogs.vue';
import WorkspacePageLayout from '../../shared/workbench/WorkspacePageLayout.vue';
import ChoiceGroup from '../../shared/workbench/ChoiceGroup.vue';
import UiDisclosureHeading from '../../shared/ui/UiDisclosureHeading.vue';
import GameIcon from '../../shared/game/GameIcon.vue';
import SlotPlaceholder from '../../shared/game/SlotPlaceholder.vue';
import UiBadge from '../../shared/ui/UiBadge.vue';
import UiButton from '../../shared/ui/UiButton.vue';
import UiField from '../../shared/ui/UiField.vue';
import UiPanel from '../../shared/ui/UiPanel.vue';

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
      <div v-if="state.liveCalculatorSnapshot.value" class="workspace-page-toolbar-lead">
        <UiButton
          variant="soft"
          tone="info"
          size="md"
          :disabled="state.running.value"
          @click="state.loadFromCalculator"
        >从计算器载入</UiButton>
      </div>
      <div class="library-page-actions">
        <UiButton
          v-if="state.result.value && !state.running.value"
          variant="soft"
          tone="info"
          size="md"
          @click="state.clearResult"
        >清空结果</UiButton>
        <UiButton
          variant="soft"
          tone="primary"
          size="md"
          :disabled="state.running.value"
          @click="state.resetAll"
        >重置</UiButton>
      </div>
    </template>

    <UiPanel aria-labelledby="reverse-basics-title">
      <header class="workspace-page-section-head">
        <UiDisclosureHeading
          title="基础信息"
          title-id="reverse-basics-title"
          controls="reverse-basics-body"
          :expanded="basicsExpanded"
          @toggle="basicsExpanded = !basicsExpanded"
        />
      </header>
      <div id="reverse-basics-body" v-show="basicsExpanded" class="ui-stack" data-gap="md">
        <div class="slot-pair" aria-label="队伍、角色、伤害与增益选择">
          <CalculatorActorRow
            team-class="reverse-team"
            :selected-team="state.sources.selectedTeam.value"
            :team-project="state.sources.teamProject.value"
            :character="state.character.value"
            :configuration-name="state.configurationName.value"
            :entries="state.artifactEntries.value"
            :basis="state.basis.value"
            :effective-stats="state.sources.effectiveStats(state.character.value?.name ?? '')"
            :disabled="state.running.value"
            @pick-team="state.picker.value = 'team'"
            @open-character-details="state.sources.openCharacterDetails"
            @open-characters="state.sources.openCharacters"
          />
          <CalculatorHitBuffRow
            :hit="state.locked.lockedHitChoice.value"
            :family="state.locked.lockedStandalone.value?.family"
            :element="state.locked.lockedStandalone.value?.element"
            :coefficient="state.locked.lockedStandalone.value?.coefficient"
            :rules="state.project.value?.reactionRules"
            single-contributor
            :damage-disabled="!hasCharacter || state.running.value"
            damage-empty-label="选择伤害（不限）"
            damage-aria-label="选择伤害（不限）"
            @pick-damage="state.picker.value = 'damage'"
          >
            <template #buff>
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
                  <div class="ui-cluster" data-gap="sm">
                    <UiBadge tone="primary">生效 {{ state.buffSummary.value.lockedOn }}</UiBadge>
                    <UiBadge tone="info">未知 {{ state.buffSummary.value.unknown }}</UiBadge>
                    <UiBadge tone="danger">排除 {{ state.buffSummary.value.lockedOff }}</UiBadge>
                  </div>
                  <div v-if="state.buffSummary.value.lockedOnIcons.length" class="ui-cluster" data-gap="sm">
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
            </template>
          </CalculatorHitBuffRow>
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
          <UiField label="实测伤害值" for-id="reverse-target-damage">
            <input
              id="reverse-target-damage"
              v-model="state.filters.targetDamageInput"
              type="text"
              inputmode="decimal"
              autocomplete="off"
              class="ui-control ui-tabular target-damage-input"
              placeholder="输入游戏内伤害数字"
              aria-label="实测伤害值"
              :disabled="state.running.value"
              @keydown.enter.prevent="state.canStart.value && runSearch()"
            >
          </UiField>
          <div class="ui-stack" data-gap="sm">
            <span class="workspace-page-label">暴击状态</span>
            <ChoiceGroup
              joined
              tone="special"
              label="暴击状态"
              :disabled="state.running.value"
              :model-value="state.filters.critFilter"
              :options="critOptions"
              @update:model-value="state.filters.critFilter = $event as ReverseCritFilter"
            />
          </div>
          <div class="target-action">
            <UiButton
              v-if="state.running.value"
              tone="danger"
              size="lg"
              class="start-reverse-btn"
              @click="state.cancelReverse"
            >停止计算</UiButton>
            <UiButton
              v-else
              tone="primary"
              size="lg"
              class="start-reverse-btn"
              :disabled="!state.canStart.value"
              @click="runSearch"
            >开始反推</UiButton>
          </div>
        </div>
      </div>
    </UiPanel>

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

    <CalculatorSourceDialogs
      :picker="state.picker.value"
      :has-local-characters="state.account.account.characters.length > 0"
      :selected-team="state.sources.selectedTeam.value"
      :team-project="state.sources.teamProject.value"
      :actor-id="state.actorId.value"
      :character-name="state.character.value?.name"
      :query-character-id="state.queryCharacter.value?.id"
      :source="state.sources.source.value"
      :character-source="state.sources.characterSource.value"
      :source-choices="state.sources.sourceChoices.value"
      :editor="state.sources.editor.value"
      :catalog-session="state.sources.catalogSession.value"
      :effective-stats="state.sources.effectiveStats"
      :save-snapshot-draft="state.sources.saveSnapshotDraft"
      :save-catalog-snapshot-draft="state.sources.saveCatalogSnapshotDraft"
      @close-picker="state.picker.value = undefined"
      @choose-team="state.sources.chooseTeam"
      @inspect-team-member="(characterId, presetId) => {
        state.picker.value = undefined;
        state.sources.editor.value = { characterId, presetId, complete: true };
      }"
      @choose-character="state.sources.chooseCharacter"
      @update:character-source="state.sources.characterSource.value = $event"
      @choose-catalog-character="state.sources.chooseCatalogCharacter"
      @close-catalog-session="state.sources.catalogSession.value = undefined"
      @use-saved-catalog-configuration="state.sources.useSavedCatalogConfiguration"
      @use-saved-configuration="state.sources.useSavedConfiguration"
      @close-editor="state.sources.editor.value = undefined"
    />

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
        <UiButton
          variant="soft"
          tone="primary"
          size="md"
          @click="state.locked.clearLockedHit(); state.picker.value = undefined"
        >不限分段</UiButton>
      </template>
    </CalculatorDamagePicker>

    <CalculatorBuffPicker
      v-if="state.picker.value === 'buff' && state.actorId.value"
      mode="reverse"
      :groups="state.buffCardsBundle.value.groups"
      :actor-id="state.actorId.value"
      :constraints="state.filters.buffConstraints"
      :linked-cards="linkedBuffCards"
      @close="state.picker.value = undefined"
      @apply-constraints="state.applyBuffConstraints"
    />
  </WorkspacePageLayout>
</template>
