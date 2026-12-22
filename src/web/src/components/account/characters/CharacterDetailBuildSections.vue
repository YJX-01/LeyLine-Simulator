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
} from '../../../domain/account/account';
import { accountConfigurations, hasLocalConfiguration } from '../../../domain/account/account-configurations';
import { characterLoadoutLabel } from '../../../domain/account/character-loadout-name';
import { buildRollBasis, type EffectiveRollBasis } from '../../../domain/account/effective-roll-basis';
import { useCharacterLoadoutsStore } from '../../../stores/library/character-loadouts';
import DisclosureHeading from '../../ui/DisclosureHeading.vue';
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
    <DisclosureHeading class="inline-section-heading" title="角色面板" label="面板" :controls="panelId" :expanded="panelOpen" @toggle="panelOpen = !panelOpen" />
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
      <div class="combination-detail-actions">
        <button v-if="equipmentView === 'local'" class="ui-action soft" data-size="md" data-accent="hydro" @click="emit('open-combination-picker')">应用组合</button>
        <button class="ui-action soft" data-size="md" :data-accent="equipmentView === 'showcase' ? 'electro' : 'anemo'" @click="emit('save-combination')">保存组合</button>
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

  <section class="effective-stat-picker" role="group" aria-label="有效词条">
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

<style scoped>
.combination-detail-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
}
.detail-panel,.detail-artifacts { margin-top:14px; }
.inline-section-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin: 8px 0 12px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--line);
  text-align: left;
}
.detail-artifacts .inline-section-heading { flex-wrap:wrap; }
.inline-section-heading h3 { margin:0; font-size:var(--font-control); }
.detail-panel :deep(.character-stats) {
  margin: 0;
  padding: 12px;
  border: 1px solid var(--line);
  border-radius: 10px;
}
.detail-panel :deep(.character-stats h3) { display:none; }
.effective-stat-picker {
  margin-top: 20px;
  padding-top: 16px;
  border-top: 1px solid var(--line);
}
.effective-stat-picker h3 { margin:0 0 10px; font-size:var(--font-control); }
.effective-stat-picker > div {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
</style>
