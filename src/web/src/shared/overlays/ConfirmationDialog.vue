<script setup lang="ts">
/**
 * Compact confirmation dialog built on `OverlayDialog`.
 * Maps Escape/backdrop/close-button dismissal to `cancel`; defaults `danger` to `true`.
 */
import OverlayDialog from './OverlayDialog.vue';
import UiCancelButton from '../ui/UiCancelButton.vue';
import UiButton from '../ui/UiButton.vue';

withDefaults(defineProps<{
  title: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  busy?: boolean;
}>(), {
  confirmLabel: '确认',
  cancelLabel: '取消',
  danger: true,
});

const emit = defineEmits<{
  confirm: [];
  cancel: [];
}>();
</script>

<template>
  <OverlayDialog compact :title="title" @close="emit('cancel')">
    <slot />
    <template #footer>
      <div class="confirmation-actions">
        <UiCancelButton :label="cancelLabel" :disabled="busy" @click="emit('cancel')" />
        <UiButton
          :tone="danger ? 'danger' : 'primary'"
          :disabled="busy"
          @click="emit('confirm')"
        >{{ confirmLabel }}</UiButton>
      </div>
    </template>
  </OverlayDialog>
</template>
