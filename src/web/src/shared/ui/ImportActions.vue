<script setup lang="ts">
import CancelButton from './CancelButton.vue';

withDefaults(defineProps<{
  label?: string;
  ready?: boolean;
  showConfirm?: boolean;
  busy?: boolean;
  tone?: 'anemo' | 'hydro' | 'electro';
}>(), {
  tone: 'anemo',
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
    <button
      v-if="showConfirm"
      class="ui-action"
      :data-accent="tone"
      :disabled="!ready || busy"
      :aria-label="label"
      @click="emit('confirm')"
    >{{ label }}</button>
  </div>
</template>
