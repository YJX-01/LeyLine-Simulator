<script setup lang="ts">
/** Accessible icon-only close button using `label` for `aria-label` and `title ?? label` for hover tooltip. */
defineProps<{ label: string; title?: string }>();
</script>
<template>
  <button type="button" class="ui-close" :aria-label="label" :title="title ?? label"><span class="ui-close-mark" aria-hidden="true" /></button>
</template>
