<script setup lang="ts">
import { computed, ref } from 'vue';
import type { StatKey } from '@leyline/schema';
import {
  accountSlots,
  type AccountArtifact,
  type AccountCharacter,
  type AccountSlot,
  type LocalAccount,
} from '../model/account';
import { matchingInventoryArtifact, planShowcaseInventory } from '../model/artifacts';
import { useInventoryHistoryMerge } from '../library/use-inventory-mutations';
import ConfirmationDialog from '../../../shared/overlays/ConfirmationDialog.vue';
import ContextMenu from '../../../shared/overlays/ContextMenu.vue';
import UiButton from '../../../shared/ui/UiButton.vue';
import ArtifactPickerDialog from '../artifacts/ArtifactPickerDialog.vue';
import ArtifactDetail from '../artifacts/ArtifactDetailDialog.vue';

export interface CharacterEquipmentEntry {
  slot: AccountSlot;
  item?: AccountArtifact;
}

const props = defineProps<{
  account: LocalAccount;
  editingAccount: LocalAccount;
  character?: AccountCharacter;
  savedCharacter?: AccountCharacter;
  equipmentView: 'local' | 'showcase';
  equipmentEntries: readonly CharacterEquipmentEntry[];
  rawEquipmentEntries: readonly CharacterEquipmentEntry[];
  effectiveStats: readonly StatKey[];
  catalogCharacter?: boolean;
  detached?: boolean;
  guardInspect: (action: () => void) => void;
  equipItem: (item: AccountArtifact) => boolean;
}>();

const emit = defineEmits<{
  unequip: [slot: AccountSlot];
  'sync-imported': [];
  'restore-after-inspect': [];
  error: [message: string];
}>();

const commitMergedInventory = useInventoryHistoryMerge();
const equipmentSlot = ref<AccountSlot>('flower');
const equipmentPickerOpen = ref(false);
const equipmentMenu = ref<{ slot: AccountSlot; x: number; y: number }>();
const inspectingSlot = ref<AccountSlot>();
const importingSlot = ref<AccountSlot>();
let importPieceBaseline = '';

function rawEquipmentItem(slot: AccountSlot) {
  return props.rawEquipmentEntries[accountSlots.indexOf(slot)].item;
}

function equipmentItem(slot: AccountSlot) {
  return props.equipmentEntries[accountSlots.indexOf(slot)].item;
}

const inspectedInventoryId = computed(() => {
  const slot = inspectingSlot.value;
  const entry = props.character;
  if (!slot || !entry) return undefined;
  if (props.equipmentView === 'showcase' && entry.showcase) {
    const item = equipmentItem(slot);
    return item && matchingInventoryArtifact(
      props.account,
      item,
      entry.showcase.build.artifactMain,
      entry.equipment[slot],
    )?.id;
  }
  if (props.detached) {
    const rawItem = rawEquipmentItem(slot);
    if (rawItem?.inventoryId === null) {
      return matchingInventoryArtifact(
        props.account,
        rawItem,
        entry.build?.artifactMain,
        props.savedCharacter?.equipment[slot],
      )?.id;
    }
  }
  return undefined;
});

function openContext(slot: AccountSlot, event: MouseEvent | KeyboardEvent) {
  const trigger = event.currentTarget as HTMLElement;
  const bounds = trigger.getBoundingClientRect();
  trigger.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true });
  equipmentMenu.value = {
    slot,
    x: 'clientX' in event ? event.clientX : bounds.left + 12,
    y: 'clientY' in event ? event.clientY : bounds.top + 12,
  };
}

function openInspect(slot: AccountSlot) {
  if (props.catalogCharacter || props.detached || props.equipmentView === 'showcase') {
    inspectingSlot.value = slot;
    return;
  }
  props.guardInspect(() => {
    inspectingSlot.value = slot;
  });
}

function closeInspectedArtifact() {
  const editable = !props.catalogCharacter && !props.detached && props.equipmentView === 'local';
  inspectingSlot.value = undefined;
  if (editable) emit('restore-after-inspect');
}

function openPicker(slot: AccountSlot) {
  equipmentSlot.value = slot;
  equipmentPickerOpen.value = true;
}

function unequipCurrentSlot() {
  emit('unequip', equipmentSlot.value);
  equipmentPickerOpen.value = false;
}

function handleEquip(item: AccountArtifact) {
  if (props.equipItem(item)) equipmentPickerOpen.value = false;
}

function requestShowcasePiece(slot: AccountSlot) {
  importPieceBaseline = JSON.stringify(props.account);
  importingSlot.value = slot;
}

function importShowcasePiece() {
  try {
    if (!props.character || !importingSlot.value) return;
    if (JSON.stringify(props.account) !== importPieceBaseline) throw new Error('库存已变化，请重新确认。');
    const plan = planShowcaseInventory(props.account, [props.character], [importingSlot.value]);
    commitMergedInventory(plan.next);
    emit('sync-imported');
    importingSlot.value = undefined;
  } catch (cause) {
    emit('error', cause instanceof Error ? cause.message : '未入库，请重试。');
    importingSlot.value = undefined;
  }
}

function equipmentAction(action: string) {
  const slot = equipmentMenu.value?.slot;
  equipmentMenu.value = undefined;
  if (!slot) return;
  if (action === 'details') openInspect(slot);
  else if (action === 'replace') openPicker(slot);
  else if (action === 'remove') emit('unequip', slot);
  else if (action === 'import') requestShowcasePiece(slot);
}

function closePicker() {
  equipmentPickerOpen.value = false;
}

defineExpose({ openContext, openInspect, openPicker, closePicker });
</script>

<template>
  <ContextMenu
    v-if="equipmentMenu"
    :x="equipmentMenu.x"
    :y="equipmentMenu.y"
    label="角色圣遗物操作"
    :options="[
      { id: 'details', label: '查看详情' },
      ...(equipmentView === 'showcase'
        ? [{ id: 'import', label: '入库', tone: 'primary' as const }]
        : [{ id: 'replace', label: '替换' }, { id: 'remove', label: '卸下', danger: true }]),
    ]"
    @close="equipmentMenu = undefined"
    @select="equipmentAction"
  />

  <ArtifactDetail
    v-if="inspectingSlot && equipmentItem(inspectingSlot)"
    :item="equipmentItem(inspectingSlot)!"
    :reference-item-id="inspectedInventoryId"
    :account="catalogCharacter || detached ? editingAccount : undefined"
    :readonly="equipmentView === 'showcase' || rawEquipmentItem(inspectingSlot)?.inventoryId === null"
    @close="closeInspectedArtifact"
  >
    <template v-if="equipmentView === 'showcase'" #actions>
      <UiButton variant="soft" size="md" tone="primary" @click="requestShowcasePiece(inspectingSlot)">入库</UiButton>
    </template>
  </ArtifactDetail>

  <ConfirmationDialog
    v-if="importingSlot"
    title="入库圣遗物？"
    :danger="false"
    confirm-label="入库"
    @cancel="importingSlot = undefined"
    @confirm="importShowcasePiece"
  >
    <p>相同内容合并，优先采用展柜强化次数；当前穿戴不变。</p>
  </ConfirmationDialog>

  <ArtifactPickerDialog
    v-if="equipmentPickerOpen && character && equipmentView === 'local'"
    :slot="equipmentSlot"
    :account="editingAccount"
    :current="equipmentItem(equipmentSlot)"
    :effective-stats="[...effectiveStats]"
    @close="equipmentPickerOpen = false"
    @remove="unequipCurrentSlot"
    @select="handleEquip"
  />
</template>
