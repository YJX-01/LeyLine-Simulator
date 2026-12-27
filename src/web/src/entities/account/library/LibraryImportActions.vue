<script setup lang="ts">
import UiButton from '../../../shared/ui/UiButton.vue';

withDefaults(defineProps<{ mona?: boolean; showcase?: boolean; createLabel?: string }>(), {
  mona: true,
  createLabel: '手动添加',
});
const emit = defineEmits<{ mona: []; showcase: []; create: [] }>();
</script>

<template>
  <UiButton v-if="mona" variant="soft" tone="info" @click="emit('mona')">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3h7l4 4v14H6V3ZM12 9v8m-3-3 3 3 3-3" /></svg>莫娜导入
  </UiButton>
  <UiButton v-if="showcase" variant="soft" tone="special" @click="emit('showcase')">
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="8" />
      <path d="M4 12h16M12 4a17 17 0 0 1 0 16 17 17 0 0 1 0-16Z" />
    </svg>
    展柜导入
  </UiButton>
  <UiButton tone="primary" class="library-primary-action" :aria-label="createLabel" @click="emit('create')">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>手动添加
  </UiButton>
</template>
