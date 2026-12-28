<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { StatKey } from '@leyline/schema';
import type { ComparisonSide, ComparisonOption } from '../model/artifacts';
import LoadoutComparison from './LoadoutComparison.vue';
import UiButton from '../../../shared/ui/UiButton.vue';

const props = defineProps<{
  current: ComparisonSide;
  options: ComparisonOption[];
  stats: StatKey[];
  referenceName?: string;
  kind: '配置' | '组合';
}>();
const selectedId = ref('');
const selected = computed(() => props.options.find(option => option.id === selectedId.value));
watch(
  () => props.options,
  options => {
    if (!options.some(option => option.id === selectedId.value)) selectedId.value = '';
  },
);
</script>

<template>
  <section class="ui-stack comparison-panel" :aria-label="`${kind}对比`">
    <div class="ui-cluster comparison-panel-toolbar" data-gap="lg">
      <h3>{{ kind }}对比</h3>
      <label>
        对比对象
        <select v-model="selectedId" class="ui-control" :aria-label="`选择对比${kind}`">
          <option value="">{{ options.length ? `选择另一份${kind}` : `暂无其他${kind}` }}</option>
          <option v-for="option in options" :key="option.id" :value="option.id">{{ option.title }}</option>
        </select>
      </label>
      <UiButton v-if="selected" tone="primary" variant="soft" size="md" @click="selectedId = ''">结束对比</UiButton>
    </div>
    <LoadoutComparison v-if="selected" inline :sides="[current, selected]" :stats="stats" :reference-name="referenceName" />
  </section>
</template>
