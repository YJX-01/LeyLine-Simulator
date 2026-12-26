<script setup lang="ts">
defineProps<{ label: string; state: 'complete' | 'pending' | 'missing'; description: string; accessibleName: string; tone?: 'hydro' | 'electro' | 'pyro' }>();
</script>
<template>
  <span class="status-badge" :data-state="state" :data-tone="tone" :title="description" :aria-label="accessibleName">{{ label }}</span>
</template>
