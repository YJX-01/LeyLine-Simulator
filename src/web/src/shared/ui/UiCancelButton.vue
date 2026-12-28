<script setup lang="ts">
/** Standard destructive-soft cancel action button wrapping `UiButton` with default label `取消`. */
import UiButton from './UiButton.vue';

withDefaults(defineProps<{
  label?: string;
  disabled?: boolean;
  size?: 'lg' | 'md';
}>(), {
  label: '取消',
  size: 'lg',
});

const emit = defineEmits<{
  click: [event: MouseEvent];
}>();
</script>

<template>
  <UiButton
    tone="danger"
    variant="soft"
    :size="size"
    :disabled="disabled"
    @click="emit('click', $event)"
  >{{ label }}</UiButton>
</template>
