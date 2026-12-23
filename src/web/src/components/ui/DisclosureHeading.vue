<script setup lang="ts">
defineProps<{
  title: string;
  titleId?: string;
  label?: string;
  expanded: boolean;
  controls: string;
}>();

const emit = defineEmits<{ toggle: [] }>();
</script>

<template>
  <div class="disclosure-heading">
    <h3 :id="titleId">{{ title }}</h3>
    <button
      type="button"
      class="disclosure-arrow"
      :aria-label="`${expanded ? '收起' : '展开'}${label ?? title}`"
      :aria-expanded="expanded"
      :aria-controls="controls"
      @click="emit('toggle')"
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="m6 9 6 6 6-6" />
      </svg>
    </button>
  </div>
</template>
