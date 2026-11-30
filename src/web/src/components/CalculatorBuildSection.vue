<script setup lang="ts">
import { computed, ref } from 'vue';
import type { AttributePanel, Build, StatKey } from '@leyline/schema';
import type { AccountArtifact, AccountCharacter, AccountSlot } from '../domain/account/account';
import type { CalculatorBuff } from '../domain/calculator/buffs';
import type { EffectiveRollBasis } from '../domain/account/effective-roll-basis';
import ArtifactEquipmentGrid from './ArtifactEquipmentGrid.vue';
import CharacterStatPanel from './CharacterStatPanel.vue';
import DisclosureHeading from './DisclosureHeading.vue';
import EffectiveRollSummary from './EffectiveRollSummary.vue';

const props = defineProps<{
  character?: AccountCharacter;
  expanded: boolean;
  showCandidatePicker: boolean;
  hasBaseline: boolean;
  working: boolean;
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
  'review-content': [];
  'export-metadata': [];
  'import-metadata': [event: Event];
}>();

const metadataFile = ref<HTMLInputElement>();
const artifactItems = computed(() => props.entries.flatMap(entry => entry.item ?? []));
</script>

<template>
  <section v-if="character?.build" class="library-section calculator-build" aria-label="角色配置">
    <header class="result-heading">
      <DisclosureHeading title="角色配置" controls="calculator-build-body" :expanded="expanded" @toggle="emit('toggle-expanded')" />
      <button v-if="showCandidatePicker" class="ui-action soft" data-size="md" @click="emit('open-candidate')">试配队员</button>
    </header>
    <div id="calculator-build-body" v-show="expanded" class="calculator-build-body">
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
      <details v-if="!hasBaseline" class="result-support">
        <summary>角色定义</summary>
        <div class="library-page-actions">
          <button class="ui-action soft" data-accent="hydro" :disabled="working" @click="emit('review-content')">检查当前内容</button>
          <button class="ui-action soft" data-accent="hydro" @click="emit('export-metadata')">导出角色定义副本</button>
          <button class="ui-action soft" data-accent="hydro" @click="metadataFile?.click()">导入角色定义</button>
        </div>
        <input ref="metadataFile" hidden type="file" accept=".json,application/json" aria-label="导入计算器角色定义" @change="emit('import-metadata', $event)">
      </details>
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
.result-support > summary { cursor:pointer; color:var(--ink); font-weight:700; line-height:var(--control-height-md); }
@container calculator (max-width:800px) {
  .calculator-build .mobile-rolls { display:block; }
}
</style>
