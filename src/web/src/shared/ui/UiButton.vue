<script setup lang="ts">
/**
 * Action button primitive driven by `tone`, `variant`, and `size` data attributes.
 * Defaults `data-tone` to `'primary'` only for `solid` and `soft` variants;
 * `outline` and `ghost` stay neutral unless `tone` is passed explicitly.
 */
import type { UiButtonVariant, UiSize, UiTone } from './ui-types';

withDefaults(defineProps<{
  tone?: UiTone;
  variant?: UiButtonVariant;
  size?: UiSize;
  compactWidth?: boolean;
  pressed?: boolean;
  type?: 'button' | 'submit' | 'reset';
  disabled?: boolean;
}>(), {
  variant: 'solid',
  size: 'lg',
  type: 'button',
  pressed: undefined,
});
</script>

<template>
  <button
    :type="type"
    class="ui-btn"
    :data-tone="tone ?? (variant === 'solid' || variant === 'soft' ? 'primary' : undefined)"
    :data-variant="variant"
    :data-size="size"
    :data-width="compactWidth ? 'short' : undefined"
    :aria-pressed="pressed"
    :disabled="disabled"
  ><slot /></button>
</template>
