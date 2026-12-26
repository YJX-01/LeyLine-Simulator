<script setup lang="ts">
import '../../../shared/styles/domain-library.css';
import NumberStepper from '../../../shared/ui/NumberStepper.vue';

withDefaults(
  defineProps<{
    page: number;
    pages: number;
    always?: boolean;
    position?: string;
    full?: boolean;
  }>(),
  { position: '' },
);
const emit = defineEmits<{ 'update:page': [page: number] }>();
</script>

<template>
  <nav v-if="always || pages > 1" class="library-pagination" :aria-label="`${position}列表分页`">
    <button
      v-if="full || position !== '顶部'"
      class="ui-action soft"
      data-size="md"
      :disabled="page <= 1"
      @click="emit('update:page', page - 1)"
    >
      上一页
    </button>
    <NumberStepper
      v-if="full || position !== '底部'"
      :model-value="page"
      :maximum="pages"
      :label="`${position}页码`"
      @update:model-value="emit('update:page', $event)"
    />
    <span v-if="full || position !== '底部'" role="status">/ {{ pages }}页</span>
    <button
      v-if="full || position !== '顶部'"
      class="ui-action soft"
      data-size="md"
      :disabled="page >= pages"
      @click="emit('update:page', page + 1)"
    >
      下一页
    </button>
  </nav>
</template>
