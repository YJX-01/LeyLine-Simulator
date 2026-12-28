<script setup lang="ts">
/**
 * Unified top-level shell for route pages (`library`, `workbench`, `canvas`, `settings`).
 *
 * Standardizes header, toolbar, filters, status, main body (with optional `aside`),
 * and footer slots, plus optional corner ornaments (disabled when `bare` is true).
 * Pair `containerName` with CSS container queries without losing `library-page-layout`.
 * Exposes `root` so pages can measure or manage focus on the outer `<section>`.
 */
import { computed, ref } from 'vue';

const props = withDefaults(defineProps<{
  variant: 'library' | 'workbench' | 'canvas' | 'settings';
  label?: string;
  ornaments?: boolean;
  bare?: boolean;
  compactSurface?: string;
  containerName?: string;
}>(), {
  label: undefined,
  ornaments: true,
  bare: false,
  compactSurface: undefined,
  containerName: undefined,
});

const root = ref<HTMLElement>();
const rootStyle = computed(() =>
  props.containerName
    ? { containerName: `library-page-layout ${props.containerName}` }
    : undefined,
);

defineExpose({ root });
</script>

<template>
  <section
    ref="root"
    class="workspace-page"
    :class="[
      `workspace-page--${variant}`,
      bare ? 'workspace-page--bare' : 'panel library-page',
    ]"
    :data-page-variant="variant"
    :data-compact-surface="compactSurface"
    :aria-label="label"
    :style="rootStyle"
  >
    <span v-if="ornaments && !bare" class="library-corner-ornaments" aria-hidden="true">
      <i v-for="corner in ['top-left', 'top-right', 'bottom-right', 'bottom-left']" :key="corner" :class="corner" />
    </span>

    <header v-if="$slots.header" class="workspace-page-header">
      <slot name="header" />
    </header>

    <header v-if="$slots.toolbar" class="library-page-toolbar workspace-page-toolbar">
      <slot name="toolbar" />
    </header>

    <div v-if="$slots.filters" class="workspace-page-filters">
      <slot name="filters" />
    </div>

    <div v-if="$slots.status" class="workspace-page-status">
      <slot name="status" />
    </div>

    <div v-if="$slots.aside" class="workspace-page-body workspace-page-body--with-aside">
      <div class="workspace-page-main">
        <slot />
      </div>
      <aside class="workspace-page-aside">
        <slot name="aside" />
      </aside>
    </div>
    <slot v-else />

    <footer v-if="$slots.footer" class="workspace-page-footer">
      <slot name="footer" />
    </footer>
  </section>
</template>
