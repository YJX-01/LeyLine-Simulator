<script setup lang="ts">
/**
 * Monochrome masked weapon silhouette placeholder using the shared attack buff glyph.
 * Switches accessible labeling and plus-icon overlay between missing-data and `add` states.
 */
withDefaults(defineProps<{
  add?: boolean;
  size?: number;
}>(), {
  size: 88,
});

const source = `${import.meta.env.BASE_URL}buffs/crystal-link-generalattack.webp`;
</script>

<template>
  <span
    class="weapon-placeholder"
    :class="{ add }"
    :style="{ '--weapon-placeholder-size': `${size}px` }"
    role="img"
    :aria-label="add ? '添加武器' : '武器资料缺失'"
  >
    <span
      class="weapon-placeholder-icon"
      :style="{
        maskImage: `url(${source})`,
        WebkitMaskImage: `url(${source})`,
      }"
    />
    <svg v-if="add" viewBox="0 0 32 32" aria-hidden="true">
      <path d="M16 5v22M5 16h22" />
    </svg>
  </span>
</template>
