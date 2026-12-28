<script setup lang="ts">
import { computed, ref, useId } from 'vue';
import type { Build, StatKey } from '@leyline/schema';
import type { GameCatalog } from '@leyline/game-data';
import {
  accountSlots,
  type AccountArtifact,
  type AccountCharacter,
  type AccountSlot,
  type LocalAccount,
} from '../model/account';
import { accountConfigurations, hasLocalConfiguration, characterLoadoutLabel } from '../model/loadouts';
import { buildRollBasis, type EffectiveRollBasis } from '../model/artifacts';
import { useCharacterLoadoutsStore } from '../stores/character-loadouts';
import UiDisclosureHeading from '../../../shared/ui/UiDisclosureHeading.vue';
import UiButton from '../../../shared/ui/UiButton.vue';
import ArtifactEquipmentGrid from '../artifacts/ArtifactEquipmentGrid.vue';
import ComparisonPanel from '../artifacts/ComparisonPanel.vue';
import EffectiveRollSummary from '../artifacts/EffectiveRollSummary.vue';
import CharacterStats from './CharacterStats.vue';
import type { CharacterEquipmentEntry } from './CharacterDetailEquipmentDialogs.vue';

const props = defineProps<{
  account: LocalAccount;
  editingAccount: LocalAccount;
  character: AccountCharacter;
  draftBuild?: Build;
  catalog?: GameCatalog;
  equipmentView: 'local' | 'showcase';
  equipmentEntries: readonly CharacterEquipmentEntry[];
  equippedItems: readonly AccountArtifact[];
  effectiveBasis: EffectiveRollBasis;
  effectiveStats: readonly StatKey[];
  draftLabel: string;
  editingPresetId: string;
  catalogCharacter?: boolean;
}>();

const emit = defineEmits<{
  'open-combination-picker': [];
  'save-combination': [];
  'equipment-menu': [slot: AccountSlot, event: MouseEvent | KeyboardEvent];
  'equipment-inspect': [slot: AccountSlot];
  'equipment-change': [slot: AccountSlot];
  'toggle-effective-stat': [stat: StatKey];
}>();

const loadouts = useCharacterLoadoutsStore();
const panelOpen = ref(false);
const panelId = useId();

const comparisonOptions = computed(() =>
  accountConfigurations(props.account, loadouts.loadouts, props.character.id)
    .filter(item => (props.equipmentView === 'showcase' || item.presetId !== props.editingPresetId) && hasLocalConfiguration(item.character))
    .map(item => ({
      id: item.id,
      title: (item.presetId ? '备选：' : '首选：') + characterLoadoutLabel(item.character, item.source, props.effectiveStats, props.catalog?.sets ?? []),
      basis: buildRollBasis(item.character.build),
      items: accountSlots.flatMap(slot => {
        const piece = item.source.artifacts.find(candidate => candidate.id === item.character.equipment[slot]);
        return piece ? [piece] : [];
      }),
    })),
);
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

  <ComparisonPanel
    v-if="!catalogCharacter || comparisonOptions.length"
    :key="editingPresetId"
    kind="配置"
    :current="{ title: (equipmentView === 'showcase' ? '展柜：' : '当前配置：') + draftLabel, basis: effectiveBasis, items: [...equippedItems] }"
    :options="comparisonOptions"
    :stats="[...effectiveStats]"
    :reference-name="character.name"
  />
</template>
