<script setup lang="ts">
import { computed, useId } from 'vue';
import type { AttributePanel, Build, StatKey } from '@leyline/schema';
import type { AccountArtifact, AccountCharacter, AccountSlot } from '../../domain/account/account';
import type { CalculatorBuff } from '../../domain/calculator/buffs';
import type { EffectiveRollBasis } from '../../domain/account/effective-roll-basis';
import ArtifactEquipmentGrid from '../account/artifacts/ArtifactEquipmentGrid.vue';
import CharacterStatPanel from '../account/characters/CharacterStatPanel.vue';
import DisclosureHeading from '../ui/DisclosureHeading.vue';
import EffectiveRollSummary from '../account/artifacts/EffectiveRollSummary.vue';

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
  bodyId?: string;
}>();

const emit = defineEmits<{
  'toggle-expanded': [];
  'open-candidate': [];
  'inspect-artifact': [slot: AccountSlot];
}>();

const fallbackBodyId = useId();
const resolvedBodyId = computed(() => props.bodyId ?? fallbackBodyId);
const artifactItems = computed(() => props.entries.flatMap(entry => entry.item ?? []));
</script>

<template>
  <section v-if="character?.build" class="library-section calculator-build" aria-label="角色配置">
    <header class="result-heading">
      <DisclosureHeading title="角色配置" :controls="resolvedBodyId" :expanded="expanded" @toggle="emit('toggle-expanded')" />
      <button v-if="showCandidatePicker" class="ui-action soft" data-size="md" @click="emit('open-candidate')">试配队员</button>
    </header>
    <div :id="resolvedBodyId" v-show="expanded" class="calculator-build-body">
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

<style scoped>
.calculator-build,.calculator-build-body { display:grid; grid-template-columns:minmax(0,1fr); min-width:0; gap:12px; }
.result-heading { display:flex; align-items:center; flex-wrap:wrap; gap:8px; justify-content:space-between; }
.result-heading > :deep(.disclosure-heading):only-child { flex:1; }
.calculator-build h3 { margin:0; font-size:var(--font-control); }
.calculator-build .mobile-rolls { display:none; }
.calculator-build .character-stats { margin:0; }
@container calculator (max-width:800px) {
  .calculator-build .mobile-rolls { display:block; }
}
</style>
