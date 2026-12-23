<script setup lang="ts">
defineProps<{ name: string }>();
</script>

<template>
  <button type="button" class="preferred-pin" :aria-label="`设${name}此配置为首选`" title="设为首选">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 3 6 6-3 1-4 5v3l-3-2-6 6 5-7-3-3 3-1 5-5z" /></svg>
  </button>
</template>
