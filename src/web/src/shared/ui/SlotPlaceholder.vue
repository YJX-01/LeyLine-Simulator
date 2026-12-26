<script setup lang="ts">
defineProps<{ label?: string }>();
</script>
<template>
  <span class="slot-placeholder">
    <slot />
    <span v-if="label" class="slot-caption"><span aria-hidden="true">＋</span>{{ label }}</span>
  </span>
</template>
