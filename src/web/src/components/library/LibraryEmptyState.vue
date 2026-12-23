<script setup lang="ts">
import '../../styles/domain-library.css';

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
    <button v-if="filtered" type="button" class="ui-action soft" @click="emit('clear')">
      {{ clearLabel || '清除搜索与筛选' }}
    </button>
    <button v-else-if="createLabel" type="button" class="ui-action soft" @click="emit('create')">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>{{ createLabel }}
    </button>
    <button v-else-if="action" type="button" class="ui-action soft" @click="emit('action')">{{ action }}</button>
    <slot />
  </div>
</template>
