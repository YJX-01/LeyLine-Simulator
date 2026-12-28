<script setup lang="ts">
/**
 * Form field wrapper pairing an optional label, control slot, unit/suffix box, and hint text.
 * Uses `<label :for="forId">` only when `forId` is supplied so non-input slots keep valid semantics.
 * Adds the `.ui-field-control-box` wrapper only when `unit` or `#suffix` is present.
 */
defineProps<{
  label?: string;
  labelTitle?: string;
  forId?: string;
  hint?: string;
  inline?: boolean;
  unit?: string;
}>();
</script>

<template>
  <div class="ui-field" :data-inline="inline ? 'true' : undefined">
    <component
      :is="forId ? 'label' : 'span'"
      v-if="label || $slots.label"
      class="ui-field-label"
      :for="forId"
      :title="labelTitle"
    ><slot name="label">{{ label }}</slot></component>
    <div v-if="unit || $slots.suffix" class="ui-field-control-box">
      <slot />
      <b v-if="unit" class="ui-field-unit">{{ unit }}</b>
      <slot name="suffix" />
    </div>
    <slot v-else />
    <span v-if="hint" class="ui-field-hint">{{ hint }}</span>
  </div>
</template>
