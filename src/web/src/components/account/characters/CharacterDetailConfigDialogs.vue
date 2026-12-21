<script setup lang="ts">
import { computed, ref } from 'vue';
import { cloneAccount, type AccountCharacter, type LocalAccount } from '../../../domain/account/account';
import { hasLocalConfiguration, planClearedConfiguration } from '../../../domain/account/account-configurations';
import { useCharacterLoadoutsStore } from '../../../stores/library/character-loadouts';
import { useErrorToast } from '../../../composables/ui/use-error-toast';
import ConfirmationDialog from '../../ui/ConfirmationDialog.vue';
import ContextMenu from '../../ui/ContextMenu.vue';
import WorkbenchDialog from '../../ui/WorkbenchDialog.vue';
import CharacterConfigurationList from '../../../pages/characters/CharacterConfigurationList.vue';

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
const preferredMenu = ref<{ x: number; y: number }>();
useErrorToast(
  () => (props.saveAsOpen && props.character && !props.hasEffectiveStats ? '请先在详情中选择有效属性。' : ''),
  { tone: 'warning' },
);

function showPreferredMenu(event: MouseEvent | KeyboardEvent) {
  if (!props.canShowPreferredMenu) return;
  if (event instanceof KeyboardEvent && event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
  event.preventDefault();
  const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
  preferredMenu.value = event instanceof MouseEvent ? { x: event.clientX, y: event.clientY } : { x: box.left, y: box.bottom };
}

function handlePrefer(id: string) {
  preferredMenu.value = undefined;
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
  <WorkbenchDialog v-if="configurationPickerOpen && character" :title="`${character.name}的配置`" @close="emit('close-config-picker')">
    <p v-if="detailDirty" class="detail-feedback">切换前会确认未保存的修改。</p>
    <CharacterConfigurationList
      :character-id="character.id"
      selectable
      :current-preset-id="equipmentView === 'local' ? editingPresetId : undefined"
      :before-delete="beforeDeleteConfiguration"
      @prefer="handlePrefer($event)"
      @deleted="(id, presetId) => emit('configuration-deleted', id, presetId)"
      @select="(characterId, presetId) => emit('select-configuration', characterId, presetId)"
    />
  </WorkbenchDialog>

  <ContextMenu
    v-if="preferredMenu"
    :x="preferredMenu.x"
    :y="preferredMenu.y"
    label="配置操作"
    :options="[{ id: 'prefer', label: canPrefer ? '设为首选' : '已是首选', disabled: !canPrefer }]"
    @close="preferredMenu = undefined"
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

  <WorkbenchDialog v-if="saveAsOpen && character" title="另存角色配装方案" @close="emit('close-save-as')">
    <label>方案名称<input :value="`${character.name} | ${draftLabel}`" aria-label="配装方案名称" readonly></label>
    <p>按角色、有效平均词条数、套装和武器自动命名。<template v-if="!detached || hasPreferred">首选配置和实际穿戴不变。</template></p>
    <button class="ui-action" data-accent="anemo" :disabled="detailBusy || !hasEffectiveStats" @click="emit('confirm-save-as')">确认另存</button>
  </WorkbenchDialog>
</template>

<style scoped>
.detail-feedback { margin-bottom:8px; color:var(--element-anemo-deep); font-size:var(--font-body); }
</style>
