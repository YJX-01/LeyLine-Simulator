<script setup lang="ts">
import UiButton from './UiButton.vue';

withDefaults(defineProps<{
  resetLabel?: string;
  flush?: boolean;
}>(), {
  resetLabel: '重置筛选',
});

const emit = defineEmits<{
  reset: [];
  confirm: [];
}>();
</script>

<template>
  <div class="filter-actions" :class="{ flush }">
    <UiButton tone="primary" variant="soft" @click="emit('reset')">{{ resetLabel }}</UiButton>
    <UiButton tone="primary" @click="emit('confirm')">完成</UiButton>
  </div>
</template>
