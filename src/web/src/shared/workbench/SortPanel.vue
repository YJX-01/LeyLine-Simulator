<script setup lang="ts">
/**
 * Sort field and direction panel composing `ChoiceGroup` and `FilterActions`.
 * `fixedOrder` hides direction toggles for metrics with one meaningful order;
 * `directionLabels` overrides the default high-to-low / low-to-high labels.
 */
import ChoiceGroup from './ChoiceGroup.vue';
import FilterActions from './FilterActions.vue';
defineProps<{
  modelValue:string;
  direction:'asc'|'desc';
  options:{value:string;label:string}[];
  fixedOrder?:boolean;
  directionLabels?:{asc:string;desc:string};
}>();
const emit=defineEmits<{'update:modelValue':[value:string];'update:direction':[value:'asc'|'desc'];reset:[];confirm:[]}>();
</script>
<template>
  <div class="sort-panel">
    <section>
      <h3>排序依据</h3>
      <ChoiceGroup :model-value="modelValue" :options="options" label="排序依据" @update:model-value="emit('update:modelValue',String($event))" />
    </section>
    <section v-if="!fixedOrder">
      <h3>顺序</h3>
      <ChoiceGroup joined :model-value="direction" label="排序方向"
        :options="[{value:'desc',label:directionLabels?.desc ?? '从高到低'},{value:'asc',label:directionLabels?.asc ?? '从低到高'}]"
        @update:model-value="emit('update:direction',$event==='asc'?'asc':'desc')" />
    </section>
    <FilterActions reset-label="重置排序" @reset="emit('reset')" @confirm="emit('confirm')" />
  </div>
</template>
