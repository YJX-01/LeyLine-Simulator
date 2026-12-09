<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { Build, DamageRequest, DamageResult, Project } from '@leyline/schema';
import type { CalculatorBuff } from '../../domain/calculator/buffs';
import { buildDamageFormulaTree } from '../../domain/calculator/factors';
import FormulaDrilldown from './FormulaDrilldown.vue';

const props = defineProps<{
  real?: DamageResult;
  expected?: DamageResult;
  guaranteedCrit?: boolean;
  damage: DamageRequest;
  buffs: CalculatorBuff[];
  build?: Build;
  actors?: Project['candidate']['actors'];
}>();

const selectedIds = ref<string[]>([]);
const lastRootId = ref('');

const tree = computed(() =>
  props.real
    ? buildDamageFormulaTree({
        real: props.real,
        expected: props.expected,
        damage: props.damage,
        buffs: props.buffs,
        guaranteedCrit: props.guaranteedCrit,
        build: props.build,
        actors: props.actors,
      })
    : null,
);

watch(
  () => tree.value?.id,
  nextId => {
    if (!nextId) return;
    if (lastRootId.value && lastRootId.value !== nextId) {
      selectedIds.value = [];
    }
    lastRootId.value = nextId;
  },
);
</script>

<template>
  <section v-if="tree" aria-label="伤害乘区" class="factor-grid">
    <FormulaDrilldown :node="tree" v-model:selected-ids="selectedIds" show-header />
  </section>
</template>

<style scoped>
.factor-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
}
</style>
