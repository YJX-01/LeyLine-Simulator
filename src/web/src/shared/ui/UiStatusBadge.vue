<script setup lang="ts">
/**
 * Domain status pill exposing completion `state` alongside optional semantic `tone` styling.
 * Separates concise visible `label`, hover `description`, and full `accessibleName`.
 */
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
