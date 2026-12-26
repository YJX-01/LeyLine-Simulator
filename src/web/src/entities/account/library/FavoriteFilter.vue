<script setup lang="ts">
import '../../../shared/styles/domain-library.css';
import FavoriteMark from './FavoriteMark.vue';

const props = withDefaults(defineProps<{ modelValue: string[]; label?: string }>(), { label: '收藏等级' });
const emit = defineEmits<{ 'update:modelValue': [value: string[]] }>();

function toggle(level: number) {
  const value = String(level);
  const next = props.modelValue.includes(value)
    ? props.modelValue.filter(item => item !== value)
    : [...props.modelValue, value];
  emit('update:modelValue', next);
}
</script>

<template>
  <div class="favorite-filter" role="group" :aria-label="label">
    <button type="button" :aria-pressed="!modelValue.length" @click="emit('update:modelValue', [])">全部</button>
    <button
      v-for="level in [0, 1, 2, 3]"
      :key="level"
      type="button"
      :aria-label="level ? `${level}级收藏` : '未收藏'"
      :title="level ? `${level}级收藏` : '未收藏'"
      :aria-pressed="modelValue.includes(String(level))"
      @click="toggle(level)"
    >
      <FavoriteMark :level="level" />
    </button>
  </div>
</template>
