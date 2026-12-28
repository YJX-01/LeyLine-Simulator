<script setup lang="ts">
/** Accessible icon-only close button using `label` for both `aria-label` and hover `title`. */
defineProps<{ label: string }>();
</script>
<template>
  <button type="button" class="ui-close" :aria-label="label" :title="label"><span class="ui-close-mark" aria-hidden="true" /></button>
</template>
