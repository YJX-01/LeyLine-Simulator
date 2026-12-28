<script setup lang="ts">
import { nextTick, ref } from 'vue';
import ContextMenu from '../../../shared/overlays/ContextMenu.vue';
import EditorNameField from '../../../shared/workbench/EditorNameField.vue';
import TeamMemberSlots, { type TeamMemberSlotItem } from '../../../entities/project/teams/TeamMemberSlots.vue';
import { teamNameLimit } from '../../../entities/account/stores/saved-teams';
import { useContextMenu } from '../../../shared/overlays/use-context-menu';
import { useErrorToast } from '../../../shared/overlays/use-error-toast';

const props = defineProps<{
  name: string;
  automaticName: boolean;
  canGenerateName: boolean;
  error?: string;
  slots: (TeamMemberSlotItem | undefined)[];
  canSubmit: boolean;
}>();

const emit = defineEmits<{
  'update:name': [value: string];
  'generate-name': [];
  submit: [];
  open: [index: number];
  replace: [index: number];
  add: [index: number];
  remove: [index: number];
}>();

const form = ref<HTMLFormElement>();
const menu = useContextMenu<number>({ restoreFocus: false });
useErrorToast(() => props.error);

function focusSlot(index: number) {
  void nextTick(() => requestAnimationFrame(() => {
    const target = form.value?.querySelector<HTMLButtonElement>(`.team-slot[data-slot="${index + 1}"] :is(.team-add-slot, .replace-portrait)`);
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
  if (action === 'edit') emit('open', index);
  else if (action === 'replace') emit('replace', index);
  else if (action === 'remove') emit('remove', index);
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
      aria-label="当前队伍队员槽"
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
    :options="[
      { id: 'edit', label: '调整临时配装', tone: 'primary' },
      { id: 'replace', label: '替换队员' },
      { id: 'remove', label: '移除队员', danger: true },
    ]"
    @close="menu.closeMenu()"
    @select="handleMenuAction"
  />
</template>
