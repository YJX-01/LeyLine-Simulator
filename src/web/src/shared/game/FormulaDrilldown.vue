<script setup lang="ts">
/**
 * Root controller for cascading formula breakdown layers.
 *
 * Flattens the active drilldown path into sequential `FormulaDrilldownNode` layers
 * (supports controlled `selectedIds` or internal fallback state). Swaps root `children`
 * when `node.states` probability branches are switched, resets branch selection when
 * `node.id` changes, and cycles adjacent layer `tone` values so neighboring bands stay
 * visually distinct. Pressing `Escape` pops one layer and stops propagation so enclosing
 * dialogs remain open.
 */
import { computed, ref, watch } from 'vue';
import {
  isDrillable,
  type FormulaNode,
  type FormulaTone,
} from '../lib/formula-tree';
import FormulaDrilldownNode from './FormulaDrilldownNode.vue';

const props = withDefaults(defineProps<{
  node: FormulaNode;
  selectedIds?: readonly string[];
  showHeader?: boolean;
  compact?: boolean;
}>(), {
  selectedIds: undefined,
  showHeader: false,
  compact: false,
});

const emit = defineEmits<{
  'update:selectedIds': [ids: string[]];
}>();

const activeStateIndex = ref(0);
const localSelectedIds = ref<string[]>([]);

function findNodeById(root: FormulaNode, id: string): FormulaNode | undefined {
  if (root.id === id) return root;
  for (const group of [root.children, root.numerator, root.denominator]) {
    if (!group) continue;
    for (const child of group) {
      const hit = findNodeById(child, id);
      if (hit) return hit;
    }
  }
  for (const state of root.states ?? []) {
    for (const item of state.ranking) {
      const hit = findNodeById(item, id);
      if (hit) return hit;
    }
  }
  return undefined;
}

const displayRoot = computed<FormulaNode>(() => {
  const states = props.node.states;
  if (!states?.length) return props.node;
  const index = Math.min(activeStateIndex.value, states.length - 1);
  const state = states[index];
  return {
    ...props.node,
    value: state.value,
    children: state.ranking,
  };
});

watch(
  () => props.node.id,
  () => {
    activeStateIndex.value = 0;
  },
);

const resolvedPath = computed<FormulaNode[]>(() => {
  const ids = props.selectedIds ?? localSelectedIds.value;
  if (!ids.length) return [];
  const synced: FormulaNode[] = [];
  let searchBase = displayRoot.value;
  for (const id of ids) {
    const found = findNodeById(searchBase, id);
    if (!found) break;
    synced.push(found);
    searchBase = found;
  }
  return synced;
});

function setSelectedIds(ids: string[]) {
  localSelectedIds.value = ids;
  emit('update:selectedIds', ids);
}

const layerCycleTones: readonly FormulaTone[] = [
  'stat',
  'percent',
  'artifact',
  'white',
  'buff',
  'flat',
  'mastery',
  'authority',
];

const layers = computed(() => {
  const result: Array<{ depth: number; node: FormulaNode; tone: FormulaTone }> = [];
  const rootTone: FormulaTone = displayRoot.value.tone ?? 'neutral';
  result.push({ depth: 0, node: displayRoot.value, tone: rootTone });
  for (const [index, node] of resolvedPath.value.entries()) {
    const prevTone = result[result.length - 1].tone;
    const candidate = node.tone && node.tone !== 'neutral' && node.tone !== prevTone
      ? node.tone
      : layerCycleTones.find((tone, offset) => offset >= index % layerCycleTones.length && tone !== prevTone)
        ?? layerCycleTones.find(tone => tone !== prevTone)!;
    result.push({ depth: index + 1, node, tone: candidate });
  }
  return result;
});

function handleSelect(target: FormulaNode, depth: number) {
  if (!isDrillable(target)) return;
  const activeIds = resolvedPath.value.map(node => node.id);
  if (activeIds[depth] === target.id) {
    setSelectedIds(activeIds.slice(0, depth));
    return;
  }
  setSelectedIds([...activeIds.slice(0, depth), target.id]);
}

function collapseFrom(depth: number) {
  const activeIds = resolvedPath.value.map(node => node.id);
  setSelectedIds(activeIds.slice(0, Math.max(0, depth - 1)));
}

function collapseAll() {
  setSelectedIds([]);
}

function handleKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && resolvedPath.value.length > 0) {
    event.preventDefault();
    event.stopPropagation();
    const activeIds = resolvedPath.value.map(node => node.id);
    setSelectedIds(activeIds.slice(0, -1));
  }
}
</script>

<template>
  <div class="formula-cascade" :class="{ 'is-compact': compact }" data-testid="formula-cascade" @keydown="handleKeydown">
    <FormulaDrilldownNode
      v-for="layer in layers"
      :key="`${layer.depth}:${layer.node.id}`"
      :node="layer.node"
      :depth="layer.depth"
      :tone="layer.tone"
      :show-header="showHeader"
      :compact="compact"
      :has-expanded-path="resolvedPath.length > 0"
      :selected-child-id="resolvedPath[layer.depth]?.id"
      :active-state-index="activeStateIndex"
      @select="handleSelect"
      @collapse-from="collapseFrom"
      @collapse-all="collapseAll"
      @select-state="activeStateIndex = $event"
    />
  </div>
</template>
