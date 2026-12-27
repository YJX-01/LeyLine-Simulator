<script setup lang="ts">
import type { UiBannerVariant, UiTone } from './ui-types';

withDefaults(defineProps<{
  tone?: UiTone;
  variant?: UiBannerVariant;
  as?: 'div' | 'p' | 'section';
}>(), {
  variant: 'status',
  as: 'div',
});
</script>

<template>
  <component :is="as" class="ui-banner" :data-tone="tone" :data-variant="variant">
    <div v-if="$slots.actions" class="ui-banner-body ui-cluster">
      <slot />
    </div>
    <slot v-else />
    <div v-if="$slots.actions" class="ui-banner-actions ui-cluster">
      <slot name="actions" />
    </div>
  </component>
</template>
