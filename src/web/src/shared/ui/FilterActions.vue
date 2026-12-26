<script setup lang="ts">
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
    <button class="ui-action soft" data-accent="anemo" @click="emit('reset')">{{ resetLabel }}</button>
    <button class="ui-action" data-accent="anemo" @click="emit('confirm')">完成</button>
  </div>
</template>
