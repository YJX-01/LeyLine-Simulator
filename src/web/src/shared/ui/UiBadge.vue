<script setup lang="ts">
/**
 * Compact badge primitive implementing the 3-way color protocol (`element` > `category` > `tone`).
 * Emits only the winning `data-*` color attribute so CSS rules never mix competing palettes.
 * Renders a semantic `<kbd>` element when `variant="kbd"`.
 */
import { useSlots, type VNode } from 'vue';
import type { UiBadgeVariant, UiCategory, UiElement, UiTone } from './ui-types';

const props = withDefaults(defineProps<{
  tone?: UiTone;
  element?: UiElement;
  category?: UiCategory;
  variant?: UiBadgeVariant;
  size?: 'sm' | 'md';
}>(), {
  variant: 'soft',
  size: 'md',
});

const KBD_OPTICAL_GLYPHS: Readonly<Record<string, string>> = {
  '[': 'bracket-left',
  ']': 'bracket-right',
  '\\': 'backslash',
  '`': 'backtick',
  '-': 'minus',
  '+': 'plus',
};

const slots = useSlots();

function extractSlotText(nodes: readonly VNode[]): string {
  let out = '';
  for (const node of nodes) {
    if (typeof node.children === 'string') out += node.children;
    else if (Array.isArray(node.children)) out += extractSlotText(node.children as VNode[]);
  }
  return out.trim();
}

function resolveKbdGlyph(): string | undefined {
  if (props.variant !== 'kbd') return undefined;
  const nodes = slots.default?.();
  if (!nodes?.length) return undefined;
  return KBD_OPTICAL_GLYPHS[extractSlotText(nodes)];
}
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
    :data-kbd-glyph="variant === 'kbd' ? resolveKbdGlyph() : undefined"
  ><span v-if="variant === 'kbd'"><slot /></span><slot v-else /></component>
</template>
