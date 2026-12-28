<script setup lang="ts">
/**
 * Scrollable table wrapper enforcing tabular numerals via `.ui-tabular`.
 * Supports compact row density and sticky headers through data attributes.
 */
defineProps<{
  compact?: boolean;
  stickyHeader?: boolean;
  label?: string;
}>();
</script>

<template>
  <div class="ui-table-wrap">
    <table
      class="ui-table ui-tabular"
      :data-compact="compact ? 'true' : undefined"
      :data-sticky="stickyHeader ? 'true' : undefined"
      :aria-label="label"
    >
      <slot />
    </table>
  </div>
</template>
