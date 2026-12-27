<script setup lang="ts">
import type { UiPadding, UiSurface, UiTone } from './ui-types';

withDefaults(defineProps<{
  surface?: UiSurface;
  padding?: UiPadding;
  tone?: UiTone;
  interactive?: boolean;
  selected?: boolean;
  as?: 'div' | 'article' | 'button' | 'li';
}>(), {
  surface: 'base',
  padding: 'md',
  as: 'div',
});
</script>

<template>
  <component
    :is="as"
    :type="as === 'button' ? 'button' : undefined"
    class="ui-card"
    :data-surface="surface"
    :data-padding="padding"
    :data-tone="tone"
    :data-interactive="interactive ? 'true' : undefined"
    :data-selected="selected ? 'true' : undefined"
  ><slot /></component>
</template>
