<script setup lang="ts">
/**
 * Cancel and confirm footer for import flows.
 * `busy` disables both controls; confirm requires `ready` and can be hidden via `showConfirm`.
 */
import UiCancelButton from '../ui/UiCancelButton.vue';
import UiButton from '../ui/UiButton.vue';
import type { UiTone } from '../ui/ui-types';

withDefaults(defineProps<{
  label?: string;
  ready?: boolean;
  showConfirm?: boolean;
  busy?: boolean;
  tone?: UiTone;
}>(), {
  tone: 'primary',
  showConfirm: true,
});

const emit = defineEmits<{
  cancel: [];
  confirm: [];
}>();
</script>

<template>
  <div class="import-actions">
    <UiCancelButton :disabled="busy" @click="emit('cancel')" />
    <UiButton
      v-if="showConfirm"
      :tone="tone"
      :disabled="!ready || busy"
      :aria-label="label"
      @click="emit('confirm')"
    >{{ label }}</UiButton>
  </div>
</template>
