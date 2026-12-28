<script setup lang="ts">
/**
 * Compact badge primitive implementing the 3-way color protocol (`element` > `category` > `tone`).
 * Emits only the winning `data-*` color attribute so CSS rules never mix competing palettes.
 * Renders a semantic `<kbd>` element when `variant="kbd"`.
 */
import type { UiBadgeVariant, UiCategory, UiElement, UiTone } from './ui-types';

withDefaults(defineProps<{
  tone?: UiTone;
  element?: UiElement;
  category?: UiCategory;
  variant?: UiBadgeVariant;
  size?: 'sm' | 'md';
}>(), {
  variant: 'soft',
  size: 'md',
});
</script>

<template>
  <component
    :is="variant === 'kbd' ? 'kbd' : 'span'"
    class="ui-badge"
    :data-element="element"
    :data-category="element ? undefined : category"
    :data-tone="element || category ? undefined : tone"
    :data-variant="variant"
    :data-size="size"
  ><slot /></component>
</template>
