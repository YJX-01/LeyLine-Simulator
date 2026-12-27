<script setup lang="ts">
import UiButton from './UiButton.vue';

defineProps<{
  title: string;
  description?: string;
  action?: string;
  createLabel?: string;
  filtered?: boolean;
  filteredTitle?: string;
  clearLabel?: string;
}>();
const emit = defineEmits<{ action: []; create: []; clear: [] }>();
</script>

<template>
  <div class="library-empty">
    <h3>{{ filtered ? filteredTitle : title }}</h3>
    <p v-if="description && !filtered">{{ description }}</p>
    <UiButton v-if="filtered" variant="soft" @click="emit('clear')">
      {{ clearLabel || '清除搜索与筛选' }}
    </UiButton>
    <UiButton v-else-if="createLabel" variant="soft" @click="emit('create')">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>{{ createLabel }}
    </UiButton>
    <UiButton v-else-if="action" variant="soft" @click="emit('action')">{{ action }}</UiButton>
    <slot />
  </div>
</template>
