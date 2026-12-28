<script setup lang="ts">
import { computed, useId } from 'vue';
import type { AttributePanel, Build, StatKey } from '@leyline/schema';
import type { AccountArtifact, AccountCharacter, AccountSlot } from '../../account/model/account';
import type { CalculatorBuff } from '../../combat';
import type { EffectiveRollBasis } from '../../account/model/artifacts';
import ArtifactEquipmentGrid from '../../account/artifacts/ArtifactEquipmentGrid.vue';
import CharacterStatPanel from '../../account/characters/CharacterStatPanel.vue';
import UiDisclosureHeading from '../../../shared/ui/UiDisclosureHeading.vue';
import EffectiveRollSummary from '../../account/artifacts/EffectiveRollSummary.vue';
import UiButton from '../../../shared/ui/UiButton.vue';

const props = defineProps<{
  character?: AccountCharacter;
  expanded: boolean;
  showCandidatePicker: boolean;
  candidatePanel?: AttributePanel;
  equipmentPanel?: AttributePanel;
  candidateBuild?: Build;
  hitOwnerBuild?: Build;
  buffs: readonly CalculatorBuff[];
  buildsByActorId: ReadonlyMap<string, Build>;
  basis: EffectiveRollBasis;
  entries: { slot: AccountSlot; item?: AccountArtifact }[];
  effectiveStats: readonly StatKey[];
}>();

const emit = defineEmits<{
  'toggle-expanded': [];
  'open-candidate': [];
  'inspect-artifact': [slot: AccountSlot];
}>();

const bodyId = useId();
const artifactItems = computed(() => props.entries.flatMap(entry => entry.item ?? []));
</script>

<template>
  <section v-if="character?.build" class="library-section calculator-build" aria-label="角色配置">
    <header class="ui-panel-head result-heading">
      <UiDisclosureHeading title="角色配置" :controls="bodyId" :expanded="expanded" @toggle="emit('toggle-expanded')" />
      <UiButton v-if="showCandidatePicker" tone="primary" variant="soft" size="md" @click="emit('open-candidate')">试配队员</UiButton>
    </header>
    <div :id="bodyId" v-show="expanded" class="calculator-build-body">
      <CharacterStatPanel
        v-if="candidatePanel"
        title="实时角色面板"
        :element="character.build.character.identity.element ?? 'physical'"
        :stats="candidatePanel.stats"
        :panel="candidatePanel"
        :build="candidatePanel === equipmentPanel ? candidateBuild : hitOwnerBuild"
        :buffs="candidatePanel === equipmentPanel ? undefined : buffs"
        :builds-by-actor-id="buildsByActorId"
      />
      <div class="mobile-rolls">
        <EffectiveRollSummary inline stacked :basis="basis" :items="artifactItems" :selected-stats="effectiveStats" />
      </div>
      <h3>圣遗物</h3>
      <ArtifactEquipmentGrid
        :entries="entries"
        readonly
        :effective-stats="effectiveStats"
        :wearers="[{ name: character.name, id: character.build.character.id }]"
        @inspect="slot => emit('inspect-artifact', slot)"
      />
    </div>
  </section>
</template>
