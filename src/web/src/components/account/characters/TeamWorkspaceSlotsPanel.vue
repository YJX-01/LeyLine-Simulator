<script setup lang="ts">
import { nextTick, ref } from 'vue';
import ContextMenu from '../../ui/ContextMenu.vue';
import EditorNameField from '../../ui/EditorNameField.vue';
import TeamMemberSlots, { type TeamMemberSlotItem } from './TeamMemberSlots.vue';
import { teamNameLimit } from '../../../stores/library/saved-teams';
import { useErrorToast } from '../../../composables/ui/use-error-toast';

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
const menu = ref<{ index: number; x: number; y: number }>();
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
  event.preventDefault();
  trigger.focus({ preventScroll: true });
  const bounds = trigger.getBoundingClientRect();
  menu.value = {
    index,
    x: 'clientX' in event ? event.clientX : bounds.left + 12,
    y: 'clientY' in event ? event.clientY : bounds.top + 12,
  };
}

function menuKey(event: KeyboardEvent, index: number) {
  if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) openMenu(event, index);
}

async function handleMenuAction(action: string) {
  const index = menu.value?.index;
  menu.value = undefined;
  if (index === undefined) return;
  await nextTick();
  if (action === 'edit') emit('open', index);
  else if (action === 'replace') emit('replace', index);
  else if (action === 'remove') emit('remove', index);
}

defineExpose({ focusSlot });
</script>

<template>
  <form ref="form" class="team-form" @submit.prevent="canSubmit && emit('submit')">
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
    v-if="menu"
    :x="menu.x"
    :y="menu.y"
    label="队员操作"
    :options="[
      { id: 'edit', label: '调整临时配装', accent: 'anemo' },
      { id: 'replace', label: '替换队员' },
      { id: 'remove', label: '移除队员', danger: true },
    ]"
    @close="menu = undefined"
    @select="handleMenuAction"
  />
</template>

<style scoped>
.team-form {
  display: grid;
  gap: 16px;
  min-width: 0;
}
</style>
