<script setup lang="ts">
import { ref, useId } from 'vue';
import type { Build, StatKey } from '@leyline/schema';
import type {
  AccountArtifact,
  AccountCharacter,
  AccountSlot,
  LocalAccount,
} from '../model/account';
import type { EffectiveRollBasis } from '../model/artifacts';
import UiDisclosureHeading from '../../../shared/ui/UiDisclosureHeading.vue';
import UiButton from '../../../shared/ui/UiButton.vue';
import ArtifactEquipmentGrid from '../artifacts/ArtifactEquipmentGrid.vue';
import EffectiveRollSummary from '../artifacts/EffectiveRollSummary.vue';
import CharacterStats from './CharacterStats.vue';
import type { CharacterEquipmentEntry } from './CharacterDetailEquipmentDialogs.vue';

defineProps<{
  editingAccount: LocalAccount;
  character: AccountCharacter;
  draftBuild?: Build;
  equipmentView: 'local' | 'showcase';
  equipmentEntries: readonly CharacterEquipmentEntry[];
  equippedItems: readonly AccountArtifact[];
  effectiveBasis: EffectiveRollBasis;
  effectiveStats: readonly StatKey[];
}>();

const emit = defineEmits<{
  'open-combination-picker': [];
  'save-combination': [];
  'equipment-menu': [slot: AccountSlot, event: MouseEvent | KeyboardEvent];
  'equipment-inspect': [slot: AccountSlot];
  'equipment-change': [slot: AccountSlot];
  'toggle-effective-stat': [stat: StatKey];
}>();

const panelOpen = ref(false);
const panelId = useId();
</script>

<template>
  <section class="detail-panel">
    <UiDisclosureHeading class="inline-section-heading" title="角色面板" label="面板" :controls="panelId" :expanded="panelOpen" @toggle="panelOpen = !panelOpen" />
    <div :id="panelId">
      <CharacterStats
        v-if="panelOpen"
        :account="editingAccount"
        :character="character"
        :build="equipmentView === 'showcase' ? character.showcase?.build : draftBuild"
        :showcase="equipmentView === 'showcase'"
      />
    </div>
  </section>

  <section class="detail-artifacts">
    <div class="inline-section-heading">
      <h3>圣遗物</h3>
      <div class="ui-cluster" data-gap="md">
        <UiButton v-if="equipmentView === 'local'" variant="soft" size="md" tone="info" @click="emit('open-combination-picker')">应用组合</UiButton>
        <UiButton variant="soft" size="md" :tone="equipmentView === 'showcase' ? 'special' : 'primary'" @click="emit('save-combination')">保存组合</UiButton>
      </div>
    </div>
    <ArtifactEquipmentGrid
      :entries="[...equipmentEntries]"
      :account="editingAccount"
      :readonly="equipmentView === 'showcase'"
      :effective-stats="[...effectiveStats]"
      context-menu
      :wearers="equipmentView === 'showcase' ? [{ name: character.name, id: character.build?.character.id, label: '展柜快照' }] : undefined"
      @menu="(slot, event) => emit('equipment-menu', slot, event)"
      @inspect="emit('equipment-inspect', $event)"
      @change="emit('equipment-change', $event)"
    />
  </section>

  <section class="ui-stack effective-stat-picker" role="group" aria-label="有效词条">
    <h3>有效词条</h3>
    <EffectiveRollSummary :basis="effectiveBasis" :items="[...equippedItems]" :selected-stats="[...effectiveStats]" selectable @toggle="emit('toggle-effective-stat', $event)" />
  </section>
</template>
