<script setup lang="ts">
import LibraryPagination from './LibraryPagination.vue';

defineProps<{ count: number; total: number; unit: string; page: number; pages: number }>();
const emit = defineEmits<{ 'update:page': [page: number] }>();
</script>

<template>
  <div class="ui-split library-list-header" data-gap="lg">
    <p class="library-result-count" data-testid="library-result-count" role="status">
      {{ count }} {{ unit }}<span v-if="count !== total"> / 共 {{ total }} {{ unit }}</span>
    </p>
    <LibraryPagination :page="page" :pages="pages" position="顶部" full always @update:page="emit('update:page', $event)" />
  </div>
</template>
