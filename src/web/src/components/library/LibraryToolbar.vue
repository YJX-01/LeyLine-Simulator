<script setup lang="ts">
import {ref} from 'vue';
defineProps<{modelValue:string;label:string;placeholder:string;filterCount?:number;sorted?:boolean;searchOnly?:boolean;hideSort?:boolean}>();
const emit=defineEmits<{'update:modelValue':[value:string];filter:[];sort:[];reset:[]}>();
const input=ref<HTMLInputElement>();
function reset(){emit('update:modelValue','');emit('reset');}
function clear(){emit('update:modelValue','');input.value?.focus();}
</script>
<template><div class="library-toolbar"><div class="library-search"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10" cy="10" r="6"/><path d="m15 15 5 5"/></svg><input ref="input" autocomplete="off" name="library-search" :value="modelValue" :aria-label="label" :placeholder="placeholder" @input="emit('update:modelValue',($event.target as HTMLInputElement).value)"><button v-if="modelValue" type="button" class="library-search-clear" :aria-label="`清除${label}`" @click="clear"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg></button></div><button v-if="!searchOnly" type="button" class="library-filter ui-muted-button" :class="{applied:filterCount}" @click="emit('filter')">筛选<span v-if="filterCount">{{ filterCount }}</span></button><button v-if="!searchOnly && !hideSort" type="button" class="library-filter ui-muted-button" :class="{applied:sorted}" @click="emit('sort')">排序</button><button v-if="!searchOnly" type="button" class="library-filter library-reset ui-muted-button" :aria-label="hideSort ? '清除搜索和筛选条件' : '清除筛选和排序条件'" :disabled="!modelValue && !filterCount && (!sorted || hideSort)" @click="reset"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 10a8 8 0 1 1 1 7M4 4v6h6" /></svg><span>清除条件</span></button><div v-if="$slots.actions" class="library-actions"><slot name="actions" /></div></div></template>
<style scoped>.library-toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}
.library-search {
  position: relative;
  flex: 1;
  min-width: 170px;
  max-width: 320px;
}
.library-search > svg {
  position: absolute;
  left: 12px;
  top: 12px;
  width: 16px;
  height: 16px;
  color: var(--muted);
}
.library-search input {
  height: 40px;
  padding: 0 38px 0 36px;
  font-size: var(--font-control);
  font-weight: 700;
  background: var(--surface-raised);
}
.library-filter {
  height: 40px;
  min-height: 40px;
  padding: 0 12px;
  font-size: var(--font-control);
  font-weight: 700;
}
.library-filter span {
  margin-left: 6px;
}
.library-filter.applied {
  color: var(--element-anemo-deep);
  background: var(--element-anemo-light);
  border-color: var(--element-anemo-primary);
}
.library-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  margin-left: auto;
}
@media(max-width:1000px) {
  .library-search {
    max-width: none;
  }
  .library-actions {
    flex-wrap: wrap;
  }
}
@media(max-width:550px) {
  .library-actions {
    display: flex;
    width: 100%;
    margin: 0;
  }
  .library-actions :deep(button) {
    flex: 1;
    padding-inline: 6px;
    gap: 5px;
  }
  .library-actions :deep(svg) {
    width: 14px;
    height: 14px;
  }
}
.library-search-clear {
  position: absolute;
  right: 8px;
  top: 8px;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  min-height: 24px;
  padding: 3px;
  border: 0;
  border-radius: 4px;
  color: var(--element-pyro-deep);
  background: transparent;
}
.library-search-clear svg {
  width: 16px;
  height: 16px;
  stroke: currentColor;
  stroke-width: 2;
  fill: none;
}
.library-search-clear:hover {
  background: var(--element-pyro-light);
}
.library-actions :deep(.ui-action) {
  font-size: var(--font-control);
  font-weight: 700;
}
.library-reset {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.library-reset svg {
  width: 16px;
  height: 16px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
}
.library-reset span {
  margin: 0;
}</style>
