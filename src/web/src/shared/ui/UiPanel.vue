<script setup lang="ts">
/**
 * Section/panel shell with an optional header (`#header` overrides title/extra/actions layout).
 * Wraps body content in `.ui-panel-body.ui-stack` only when `divided` is true.
 */
withDefaults(defineProps<{
  title?: string;
  as?: 'section' | 'div';
  surface?: 'raised' | 'base';
  divided?: boolean;
}>(), {
  as: 'section',
  surface: 'raised',
});
</script>

<template>
  <component
    :is="as"
    class="ui-panel"
    :data-surface="surface"
    :data-divided="divided ? 'true' : undefined"
  >
    <header
      v-if="$slots.header || title || $slots['title-extra'] || $slots.actions"
      class="ui-panel-head ui-split"
    >
      <slot v-if="$slots.header" name="header" />
      <template v-else>
        <div class="ui-panel-title-group">
          <h2 v-if="title">{{ title }}</h2>
          <slot name="title-extra" />
        </div>
        <div v-if="$slots.actions" class="ui-panel-controls">
          <slot name="actions" />
        </div>
      </template>
    </header>
    <div v-if="divided" class="ui-panel-body ui-stack">
      <slot />
    </div>
    <slot v-else />
  </component>
</template>
