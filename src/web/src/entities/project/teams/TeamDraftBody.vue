<script setup lang="ts">
import { nextTick, ref } from 'vue';
import ContextMenu from '../../../shared/overlays/ContextMenu.vue';
import { useContextMenu } from '../../../shared/overlays/use-context-menu';
import EditorNameField from '../../../shared/workbench/EditorNameField.vue';
import { teamNameLimit } from '../../account/model/team-members';
import TeamMemberSlots, { type TeamMemberSlotItem } from './TeamMemberSlots.vue';

export interface TeamSlotMenuOption {
  id: string;
  label: string;
  danger?: boolean;
  disabled?: boolean;
  tone?: 'primary';
}

defineProps<{
  name: string;
  automaticName: boolean;
  canGenerateName: boolean;
  slots: readonly (TeamMemberSlotItem | undefined)[];
  canSubmit: boolean;
  ariaLabel?: string;
  menuOptions: TeamSlotMenuOption[];
}>();

const emit = defineEmits<{
  'update:name': [value: string];
  'generate-name': [];
  submit: [];
  open: [index: number];
  replace: [index: number];
  add: [index: number];
  'menu-action': [action: string, index: number];
}>();

const form = ref<HTMLFormElement>();
const menu = useContextMenu<number>({ restoreFocus: false });

function focusSlot(index: number) {
  void nextTick(() => requestAnimationFrame(() => {
    const target = form.value?.querySelector<HTMLButtonElement>(
      `.team-slot[data-slot="${index + 1}"] :is(.team-add-slot, .replace-portrait)`,
    );
    // Nested native dialogs finish restoring focus before the edited slot takes it back.
    if (target && target.closest('dialog') === Array.from(document.querySelectorAll('dialog[open]')).at(-1)) {
      target.focus({ preventScroll: true });
    }
  }));
}

function openMenu(event: MouseEvent | KeyboardEvent, index: number) {
  const trigger = (event.target as HTMLElement).closest('button')
    ?? (event.currentTarget as HTMLElement).querySelector<HTMLButtonElement>('.configuration-open');
  if (!trigger) return;
  if (event instanceof MouseEvent) {
    event.preventDefault();
    trigger.focus({ preventScroll: true });
    menu.openAtEvent(event, index);
    return;
  }
  trigger.focus({ preventScroll: true });
  menu.openAtKeyboard(event, index);
}

function menuKey(event: KeyboardEvent, index: number) {
  if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) openMenu(event, index);
}

async function handleMenuAction(action: string) {
  const index = menu.consume();
  if (index === undefined) return;
  await nextTick();
  emit('menu-action', action, index);
}

defineExpose({ focusSlot });
</script>

<template>
  <form ref="form" class="ui-stack" data-gap="xl" @submit.prevent="canSubmit && emit('submit')">
    <EditorNameField
      :model-value="name"
      label="队伍名称"
      placeholder="输入队伍名称"
      :max-length="teamNameLimit"
      required
      :automatic="automaticName"
      :can-generate="canGenerateName"
      @update:model-value="emit('update:name', $event)"
      @generate="emit('generate-name')"
    />
    <TeamMemberSlots
      :slots="slots"
      :aria-label="ariaLabel"
      @open="emit('open', $event)"
      @replace="emit('replace', $event)"
      @add="emit('add', $event)"
      @contextmenu="openMenu"
      @open-keydown="menuKey"
    />
  </form>

  <ContextMenu
    v-if="menu.menu.value"
    :x="menu.menu.value.x"
    :y="menu.menu.value.y"
    label="队员操作"
    :options="menuOptions"
    @close="menu.closeMenu()"
    @select="handleMenuAction"
  />
</template>
