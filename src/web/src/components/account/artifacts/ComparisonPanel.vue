<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { StatKey } from '@leyline/schema';
import '../../../styles/domain-account.css';
import type { ComparisonSide, ComparisonOption } from '../../../domain/account/loadout-comparison';
import LoadoutComparison from './LoadoutComparison.vue';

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
  <section class="ui-section-stack comparison-panel" :aria-label="`${kind}对比`">
    <div class="ui-control-row comparison-panel-toolbar">
      <h3>{{ kind }}对比</h3>
      <label>
        对比对象
        <select v-model="selectedId" class="ui-control" :aria-label="`选择对比${kind}`">
          <option value="">{{ options.length ? `选择另一份${kind}` : `暂无其他${kind}` }}</option>
          <option v-for="option in options" :key="option.id" :value="option.id">{{ option.title }}</option>
        </select>
      </label>
      <button v-if="selected" class="ui-action soft" data-size="md" @click="selectedId = ''">结束对比</button>
    </div>
    <LoadoutComparison v-if="selected" inline :sides="[current, selected]" :stats="stats" :reference-name="referenceName" />
  </section>
</template>
