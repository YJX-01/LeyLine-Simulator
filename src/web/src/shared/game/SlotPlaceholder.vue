<script setup lang="ts">
/**
 * Empty equipment/slot card wrapper pairing caller-supplied default-slot artwork
 * with an optional `+ <label>` caption.
 */
defineProps<{ label?: string }>();
</script>
<template>
  <span class="slot-placeholder">
    <slot />
    <span v-if="label" class="slot-caption"><span aria-hidden="true">＋</span>{{ label }}</span>
  </span>
</template>
