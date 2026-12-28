<script setup lang="ts">
import UiNumberStepper from '../../../shared/ui/UiNumberStepper.vue';
import UiButton from '../../../shared/ui/UiButton.vue';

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
    <UiButton
      v-if="full || position !== '顶部'"
      variant="soft"
      size="md"
      :disabled="page <= 1"
      @click="emit('update:page', page - 1)"
    >
      上一页
    </UiButton>
    <UiNumberStepper
      v-if="full || position !== '底部'"
      :model-value="page"
      :maximum="pages"
      :label="`${position}页码`"
      @update:model-value="emit('update:page', $event)"
    />
    <span v-if="full || position !== '底部'" role="status">/ {{ pages }}页</span>
    <UiButton
      v-if="full || position !== '顶部'"
      variant="soft"
      size="md"
      :disabled="page >= pages"
      @click="emit('update:page', page + 1)"
    >
      下一页
    </UiButton>
  </nav>
</template>
