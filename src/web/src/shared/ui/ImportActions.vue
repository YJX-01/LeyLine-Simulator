<script setup lang="ts">
import CancelButton from './CancelButton.vue';
import UiButton from './UiButton.vue';
import type { UiTone } from './ui-types';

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
    <CancelButton :disabled="busy" @click="emit('cancel')" />
    <UiButton
      v-if="showConfirm"
      :tone="tone"
      :disabled="!ready || busy"
      :aria-label="label"
      @click="emit('confirm')"
    >{{ label }}</UiButton>
  </div>
</template>
