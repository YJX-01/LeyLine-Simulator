<script setup lang="ts">
/**
 * Standard library filter/sort dialog wrapping `OverlayDialog`.
 * Defaults to a `.filter-panel` body with a sticky footer containing reset and confirm actions;
 * set `footer` to `false` when embedding a self-contained panel such as `SortPanel`.
 */
import OverlayDialog from '../../../shared/overlays/OverlayDialog.vue';
import FilterActions from '../../../shared/workbench/FilterActions.vue';

withDefaults(defineProps<{
  title: string;
  panelClass?: string;
  centerTitle?: boolean;
  footer?: boolean;
}>(), {
  footer: true,
});

const emit = defineEmits<{
  close: [];
  reset: [];
}>();
</script>

<template>
  <OverlayDialog :title="title" size="filter" :center-title="centerTitle" @close="emit('close')">
    <div v-if="footer" class="filter-panel" :class="panelClass">
      <slot />
    </div>
    <slot v-else />
    <template v-if="footer" #footer>
      <FilterActions flush @reset="emit('reset')" @confirm="emit('close')" />
    </template>
  </OverlayDialog>
</template>
