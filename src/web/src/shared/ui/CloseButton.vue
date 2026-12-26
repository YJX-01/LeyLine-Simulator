<script setup lang="ts">
defineProps<{ label: string }>();
</script>
<template>
  <button type="button" class="ui-close" :aria-label="label" :title="label"><span class="ui-close-mark" aria-hidden="true" /></button>
</template>
