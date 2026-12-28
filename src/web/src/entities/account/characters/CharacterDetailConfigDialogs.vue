<script setup lang="ts">
import { computed, useId } from 'vue';
import { cloneAccount, type AccountCharacter, type LocalAccount } from '../model/account';
import { hasLocalConfiguration, planClearedConfiguration } from '../model/loadouts';
import { useCharacterLoadoutsStore } from '../stores/character-loadouts';
import { useContextMenu } from '../../../shared/overlays/use-context-menu';
import { useErrorToast } from '../../../shared/overlays/use-error-toast';
import ConfirmationDialog from '../../../shared/overlays/ConfirmationDialog.vue';
import ContextMenu from '../../../shared/overlays/ContextMenu.vue';
import OverlayDialog from '../../../shared/overlays/OverlayDialog.vue';
import UiBanner from '../../../shared/ui/UiBanner.vue';
import UiButton from '../../../shared/ui/UiButton.vue';
import UiField from '../../../shared/ui/UiField.vue';
import CharacterConfigurationList from './CharacterConfigurationList.vue';

const props = defineProps<{
  account: LocalAccount;
  draftAccount?: LocalAccount;
  character?: AccountCharacter;
  equipmentView: 'local' | 'showcase';
  editingPresetId: string;
  draftLabel: string;
  detached?: boolean;
  hasPreferred: boolean;
  hasEffectiveStats: boolean;
  detailDirty: boolean;
  detailBusy: boolean;
  configurationPickerOpen: boolean;
  canPrefer: boolean;
  canShowPreferredMenu: boolean;
  clearShowcaseOpen: boolean;
  clearTarget: 'local' | 'showcase';
  saveAsOpen: boolean;
  beforeDeleteConfiguration: (action: () => void) => void;
}>();

const emit = defineEmits<{
  'close-config-picker': [];
  'close-clear': [];
  'close-save-as': [];
  prefer: [id: string];
  'configuration-deleted': [id: string, presetId: string];
  'select-configuration': [characterId: string, presetId: string];
  'confirm-clear': [];
  'confirm-save-as': [];
}>();

const loadouts = useCharacterLoadoutsStore();
const saveAsNameId = useId();
const preferredMenu = useContextMenu<true>({ restoreFocus: false, keyboardOffset: 0 });
useErrorToast(
  () => (props.saveAsOpen && props.character && !props.hasEffectiveStats ? '请先在详情中选择有效属性。' : ''),
  { tone: 'warning' },
);

function showPreferredMenu(event: MouseEvent | KeyboardEvent) {
  if (!props.canShowPreferredMenu) return;
  if (event instanceof MouseEvent) preferredMenu.openAtEvent(event, true);
  else preferredMenu.openAtKeyboard(event, true);
}

function handlePrefer(id: string) {
  preferredMenu.closeMenu({ restoreFocus: false });
  emit('prefer', id);
}

defineExpose({ showPreferredMenu });

const clearPreview = computed(() => {
  if (!props.clearShowcaseOpen || !props.draftAccount || !props.character) return undefined;
  const next = cloneAccount(props.draftAccount);
  const entry = next.characters.find(item => item.id === props.character!.id)!;
  if (props.clearTarget === 'local') {
    delete entry.build;
    entry.attack = 0;
    entry.weapon = '';
    entry.equipment = {};
  } else {
    delete entry.showcase;
  }
  if (hasLocalConfiguration(entry)) return undefined;
  try {
    return planClearedConfiguration(props.account, next, loadouts.loadouts, entry.id, props.editingPresetId);
  } catch {
    return undefined;
  }
});
</script>

<template>
  <OverlayDialog v-if="configurationPickerOpen && character" :title="`${character.name}的配置`" @close="emit('close-config-picker')">
    <UiBanner v-if="detailDirty" as="p" tone="primary" class="character-detail-feedback">切换前会确认未保存的修改。</UiBanner>
    <CharacterConfigurationList
      :character-id="character.id"
      selectable
      :current-preset-id="equipmentView === 'local' ? editingPresetId : undefined"
      :before-delete="beforeDeleteConfiguration"
      @prefer="handlePrefer($event)"
      @deleted="(id, presetId) => emit('configuration-deleted', id, presetId)"
      @select="(characterId, presetId) => emit('select-configuration', characterId, presetId)"
    />
  </OverlayDialog>

  <ContextMenu
    v-if="preferredMenu.menu.value"
    :x="preferredMenu.menu.value.x"
    :y="preferredMenu.menu.value.y"
    label="配置操作"
    :options="[{ id: 'prefer', label: canPrefer ? '设为首选' : '已是首选', disabled: !canPrefer }]"
    @close="preferredMenu.closeMenu()"
    @select="handlePrefer(editingPresetId)"
  />

  <ConfirmationDialog
    v-if="clearShowcaseOpen"
    :title="clearTarget === 'local' ? '清除本地配装？' : '清除展柜信息？'"
    confirm-label="确认清除"
    @cancel="emit('close-clear')"
    @confirm="emit('confirm-clear')"
  >
    <p>{{ clearTarget === 'local' ? '清除本地培养与穿戴，圣遗物保留在库存。' : '清除该角色的展柜信息。' }}</p>
    <p v-if="clearPreview?.promotedId">保存后由下一套备选接替首选。</p>
    <p v-if="clearPreview?.removedCharacter">已无其他配置及展柜，保存后移除角色。</p>
    <p>保存后生效。</p>
  </ConfirmationDialog>

  <OverlayDialog v-if="saveAsOpen && character" title="另存角色配装方案" @close="emit('close-save-as')">
    <UiField label="方案名称" :for-id="saveAsNameId">
      <input :id="saveAsNameId" :value="`${character.name} | ${draftLabel}`" aria-label="配装方案名称" readonly>
    </UiField>
    <p>按角色、有效平均词条数、套装和武器自动命名。<template v-if="!detached || hasPreferred">首选配置和实际穿戴不变。</template></p>
    <UiButton tone="primary" :disabled="detailBusy || !hasEffectiveStats" @click="emit('confirm-save-as')">确认另存</UiButton>
  </OverlayDialog>
</template>
