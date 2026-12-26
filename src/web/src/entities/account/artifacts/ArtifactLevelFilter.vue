<script setup lang="ts">
import '../../../shared/styles/domain-account.css';
import MultiSelectPicker from '../../../shared/ui/MultiSelectPicker.vue';

const props = defineProps<{ modelValue: string[] }>();
const emit = defineEmits<{ 'update:modelValue': [value: string[]] }>();
const options = Array.from({ length: 21 }, (_, index) => ({ id: String(index), name: `+${index}` }));

function toggle(value: string) {
  const next = props.modelValue.includes(value)
    ? props.modelValue.filter(item => item !== value)
    : [...props.modelValue, value];
  emit('update:modelValue', next);
}
</script>

<template>
  <div class="artifact-level-filter">
    <button type="button" :aria-pressed="!modelValue.length" @click="emit('update:modelValue', [])">全部</button>
    <div class="artifact-level-presets" role="group" aria-label="常用强化等级">
      <button
        v-for="level in ['16', '20']"
        :key="level"
        type="button"
        :aria-pressed="modelValue.includes(level)"
        @click="toggle(level)"
      >
        +{{ level }}
      </button>
    </div>
    <MultiSelectPicker
      class="all-levels"
      :model-value="modelValue"
      label="筛选强化等级"
      placeholder="更多等级"
      :options="options"
      @update:model-value="emit('update:modelValue', $event)"
    />
  </div>
</template>
