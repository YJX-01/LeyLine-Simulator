<script setup lang="ts">
import type { UiTone } from './ui-types';

defineProps<{
  label: string;
  state: 'complete' | 'pending' | 'missing';
  description: string;
  accessibleName: string;
  tone?: UiTone;
}>();
</script>

<template>
  <span
    class="status-badge"
    :data-state="state"
    :data-tone="tone"
    :title="description"
    :aria-label="accessibleName"
  >{{ label }}</span>
</template>
