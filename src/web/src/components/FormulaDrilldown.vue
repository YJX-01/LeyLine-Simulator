<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import {
  formatCompactValue,
  formatExactValue,
  isDrillable,
  type FormulaKind,
  type FormulaNode,
  type FormulaTone,
} from '../domain/shared/formula-tree';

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

function toneClass(tone?: FormulaTone): string {
  return `tone-${tone ?? 'neutral'}`;
}

function isFractionNode(node: FormulaNode): boolean {
  return Boolean(node.numerator?.length || node.denominator?.length);
}

function exprGroups(node: FormulaNode): Array<{ role: 'numerator' | 'denominator' | 'flat'; items: FormulaNode[] }> {
  if (isFractionNode(node)) {
    return [
      { role: 'numerator', items: node.numerator ?? [] },
      { role: 'denominator', items: node.denominator ?? [] },
    ];
  }
  return [{ role: 'flat', items: node.children ?? [] }];
}

function rawJoinOperator(item: FormulaNode, parentKind: FormulaKind): string {
  return item.operator ?? (parentKind === 'sum' || parentKind === 'weighted-sum' ? '+' : '×');
}

function exprOperator(item: FormulaNode, parentKind: FormulaKind): string {
  const rawOp = rawJoinOperator(item, parentKind);
  if (rawOp === '+' && item.value != null && item.value < 0) return '−';
  return rawOp;
}

function resolvedMagnitude(item: FormulaNode, index: number, parentKind: FormulaKind): number | null {
  if (item.value == null) return null;
  if (index > 0) {
    const rawOp = rawJoinOperator(item, parentKind);
    if (rawOp === '+' && item.value < 0) return Math.abs(item.value);
  }
  return item.value;
}

function cardDisplayValue(item: FormulaNode, index: number, parentKind: FormulaKind): string {
  return formatCompactValue(resolvedMagnitude(item, index, parentKind), item.format);
}

function cardExactValue(item: FormulaNode, index: number, parentKind: FormulaKind): string {
  return formatExactValue(resolvedMagnitude(item, index, parentKind), item.format);
}

function exactTooltip(node: FormulaNode, index = 0, parentKind: FormulaKind = 'sum'): string | undefined {
  const value = index > 0 ? resolvedMagnitude(node, index, parentKind) : node.value;
  if (value == null || !Number.isFinite(value)) return undefined;
  const exact = formatExactValue(value, node.format);
  const compact = formatCompactValue(value, node.format);
  return exact !== compact ? `精确值：${exact}` : undefined;
}

function cardInlineMeta(item: FormulaNode): string | undefined {
  const parts: string[] = [];
  if (item.source && item.source !== item.label) parts.push(item.source);
  if (item.badge && item.badge !== '常规区间') parts.push(item.badge);
  return parts.length ? parts.join('，') : undefined;
}
</script>

<template>
  <div class="formula-cascade" :class="{ 'is-compact': compact }" @keydown="handleKeydown">
    <section
      v-for="layer in layers"
      :key="`${layer.depth}:${layer.node.id}`"
      class="cascade-layer"
      :class="[toneClass(layer.tone), { 'is-root': layer.depth === 0 }]"
      :data-depth="layer.depth"
      :data-node-id="layer.node.id"
    >
      <header v-if="layer.depth > 0 || showHeader" class="layer-header">
        <div class="layer-title-group">
          <span class="layer-title">{{ layer.node.label }}</span>
          <span class="layer-eq" aria-hidden="true">=</span>
          <strong
            class="layer-value"
            :title="exactTooltip(layer.node)"
            :data-exact-value="formatExactValue(layer.node.value, layer.node.format)"
          >{{ formatCompactValue(layer.node.value, layer.node.format) }}</strong>
          <span v-if="layer.node.badge" class="layer-inline-note">（{{ layer.node.badge }}）</span>
        </div>
        <button
          v-if="layer.depth === 0 && resolvedPath.length > 0"
          type="button"
          class="layer-collapse"
          @click="collapseAll"
        >
          收起拆解
        </button>
        <button
          v-else-if="layer.depth > 0"
          type="button"
          class="layer-collapse"
          aria-label="收起该层"
          @click="collapseFrom(layer.depth)"
        >
          收起
        </button>
      </header>

      <div
        v-if="layer.node.states && layer.node.states.length > 1"
        class="state-switcher"
        role="group"
        aria-label="概率分支切换"
      >
        <button
          v-for="(state, stateIndex) in layer.node.states"
          :key="state.id"
          type="button"
          class="state-pill"
          :class="{ 'is-active': stateIndex === activeStateIndex }"
          :aria-pressed="stateIndex === activeStateIndex"
          :title="state.value != null && formatExactValue(state.value, layer.node.format) !== formatCompactValue(state.value, layer.node.format) ? `精确值：${formatExactValue(state.value, layer.node.format)}` : undefined"
          @click="activeStateIndex = stateIndex"
        >
          <span>{{ state.label }}</span>
          <strong :data-exact-value="formatExactValue(state.value, layer.node.format)">{{ formatCompactValue(state.value, layer.node.format) }}</strong>
        </button>
      </div>

      <div :class="isFractionNode(layer.node) ? 'formula-fraction' : undefined">
        <template v-for="group in exprGroups(layer.node)" :key="group.role">
          <div v-if="group.role === 'denominator'" class="fraction-bar" aria-hidden="true" />
          <div
            class="formula-expr"
            :class="{
              'is-numerator': group.role === 'numerator',
              'is-denominator': group.role === 'denominator',
            }"
          >
            <template v-for="(item, itemIndex) in group.items" :key="item.id">
              <span
                v-if="itemIndex > 0"
                class="formula-op"
                aria-hidden="true"
              >{{ exprOperator(item, layer.node.kind) }}</span>
              <span
                v-if="item.openParen"
                class="formula-paren"
                aria-hidden="true"
              >(</span>

              <button
                v-if="isDrillable(item)"
                type="button"
                class="formula-card is-drillable"
                :class="[
                  toneClass(item.tone ?? layer.tone),
                  { 'is-active': resolvedPath[layer.depth]?.id === item.id },
                ]"
                :aria-expanded="resolvedPath[layer.depth]?.id === item.id"
                :title="exactTooltip(item, itemIndex, layer.node.kind)"
                @click="handleSelect(item, layer.depth)"
              >
                <span class="card-top">
                  <span v-if="item.weight != null" class="weight-tag">× {{ formatCompactValue(item.weight, 'number') }}</span>
                  <span class="card-label">{{ item.label }}</span>
                  <svg class="card-chevron" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
                    <path d="m4 6 4 4 4-4" />
                  </svg>
                </span>
                <span class="card-value-row">
                  <strong
                    class="card-value"
                    :data-exact-value="cardExactValue(item, itemIndex, layer.node.kind)"
                  >{{ cardDisplayValue(item, itemIndex, layer.node.kind) }}</strong>
                  <span v-if="cardInlineMeta(item)" class="card-inline-note">（{{ cardInlineMeta(item) }}）</span>
                </span>
              </button>

              <div
                v-else
                class="formula-card is-leaf"
                :class="toneClass(item.tone ?? layer.tone)"
                :title="exactTooltip(item, itemIndex, layer.node.kind)"
              >
                <span class="card-top">
                  <span v-if="item.weight != null" class="weight-tag">× {{ formatCompactValue(item.weight, 'number') }}</span>
                  <span class="card-label">{{ item.label }}</span>
                </span>
                <span class="card-value-row">
                  <strong
                    class="card-value"
                    :data-exact-value="cardExactValue(item, itemIndex, layer.node.kind)"
                  >{{ cardDisplayValue(item, itemIndex, layer.node.kind) }}</strong>
                  <span v-if="cardInlineMeta(item)" class="card-inline-note">（{{ cardInlineMeta(item) }}）</span>
                </span>
              </div>

              <span
                v-if="item.closeParen"
                class="formula-paren"
                aria-hidden="true"
              >)</span>
            </template>
          </div>
        </template>
      </div>
    </section>
  </div>
</template>

<style scoped>
.formula-cascade {
  display: grid;
  gap: 8px;
  font-size: var(--font-body);
  color: var(--ink);
  --tone-primary: var(--line);
  --tone-light: var(--surface-subtle);
  --tone-deep: var(--ink);
}

.formula-cascade.is-compact {
  gap: 6px;
}

.tone-base { --tone-primary: var(--element-anemo-primary); --tone-light: var(--element-anemo-light); --tone-deep: var(--element-anemo-deep, var(--ink)); }
.tone-bonus { --tone-primary: var(--element-pyro-primary); --tone-light: var(--element-pyro-light); --tone-deep: var(--element-pyro-deep, var(--ink)); }
.tone-crit { --tone-primary: var(--element-geo-primary); --tone-light: var(--element-geo-light); --tone-deep: var(--element-geo-deep, var(--ink)); }
.tone-defense { --tone-primary: var(--element-hydro-primary); --tone-light: var(--element-hydro-light); --tone-deep: var(--element-hydro-deep, var(--ink)); }
.tone-resistance { --tone-primary: var(--element-cryo-primary); --tone-light: var(--element-cryo-light); --tone-deep: var(--element-cryo-deep, var(--ink)); }
.tone-reaction { --tone-primary: var(--element-electro-primary); --tone-light: var(--element-electro-light); --tone-deep: var(--element-electro-deep, var(--ink)); }
.tone-elevation { --tone-primary: var(--element-dendro-primary); --tone-light: var(--element-dendro-light); --tone-deep: var(--element-dendro-deep, var(--ink)); }
.tone-stat { --tone-primary: #5D76B8; --tone-light: #EAEFF9; --tone-deep: #344B87; }
.tone-white { --tone-primary: #4E8A8E; --tone-light: #E4F2F2; --tone-deep: #295D61; }
.tone-percent { --tone-primary: #C8844E; --tone-light: #FBF0E4; --tone-deep: #8C5123; }
.tone-flat { --tone-primary: #BE6E86; --tone-light: #F9EBF0; --tone-deep: #863D55; }
.tone-artifact { --tone-primary: #A66BA8; --tone-light: #F5EBF6; --tone-deep: #6E3A70; }
.tone-mastery { --tone-primary: #6D7AC7; --tone-light: #ECEEFA; --tone-deep: #414D91; }
.tone-authority { --tone-primary: #B5893D; --tone-light: #F8F0DC; --tone-deep: #745218; }
.tone-buff { --tone-primary: #63966F; --tone-light: #E8F3EB; --tone-deep: #356341; }
.tone-neutral { --tone-primary: #7B8B84; --tone-light: #EEF2EE; --tone-deep: #4A5A54; }

.cascade-layer {
  display: grid;
  gap: 8px;
  min-width: 0;
  margin-inline-start: 0;
  padding: 10px 12px;
  border: 1.5px solid color-mix(in srgb, var(--tone-primary) 58%, var(--line));
  border-inline-start: 4px solid var(--tone-primary);
  border-radius: var(--control-radius);
  background: color-mix(in srgb, var(--tone-light) 36%, var(--surface));
}

.cascade-layer.is-root {
  padding: 12px;
  border: 1px solid var(--line);
  border-inline-start: 1px solid var(--line);
  background: var(--surface);
}

.formula-cascade.is-compact .cascade-layer.is-root {
  padding: 4px 0;
  border: 0;
  background: transparent;
}

.formula-cascade.is-compact .cascade-layer:not(.is-root) {
  padding: 8px 10px;
}

.layer-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 12px;
}

.layer-title-group {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px 8px;
  min-width: 0;
}

.layer-title {
  font-size: var(--font-control);
  font-weight: 700;
  color: var(--ink);
}

.cascade-layer:not(.is-root) .layer-title {
  color: var(--tone-deep);
}

.layer-eq {
  color: var(--muted);
  font-weight: 700;
}

.layer-value {
  font-size: var(--font-dialog);
  color: var(--ink);
}

.cascade-layer:not(.is-root) .layer-value {
  font-size: var(--font-control);
}

.layer-inline-note {
  color: var(--muted);
  font-size: var(--font-control);
  font-weight: 400;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}

.layer-collapse {
  min-height: var(--control-height-sm);
  padding: 2px 10px;
  border: 1px solid var(--line);
  border-radius: calc(var(--control-radius) - 1px);
  background: var(--surface-raised);
  color: var(--muted);
  font-size: var(--font-body);
  font-weight: 600;
  cursor: pointer;
}

.layer-collapse:hover {
  border-color: var(--tone-primary);
  color: var(--ink);
}

.state-switcher {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.state-pill {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: var(--control-height-sm);
  padding: 4px 10px;
  border: 1px solid var(--line);
  border-radius: calc(var(--control-radius) - 1px);
  background: var(--surface-raised);
  color: var(--ink);
  font-size: var(--font-body);
  cursor: pointer;
}

.state-pill.is-active {
  border-color: var(--element-electro-primary);
  background: color-mix(in srgb, var(--element-electro-light) 32%, var(--surface-raised));
  font-weight: 700;
}

.formula-fraction {
  display: inline-grid;
  justify-self: start;
  justify-items: center;
  width: fit-content;
  max-width: 100%;
  gap: 8px;
  min-width: 0;
}

.fraction-bar {
  width: 100%;
  height: 2px;
  border-radius: 1px;
  background: color-mix(in srgb, var(--tone-primary) 65%, var(--ink));
}

.formula-expr {
  display: flex;
  flex-wrap: wrap;
  align-items: stretch;
  gap: 6px 8px;
  min-width: 0;
  max-width: 100%;
}

.formula-expr.is-numerator,
.formula-expr.is-denominator {
  justify-content: center;
}

.formula-op {
  align-self: center;
  color: var(--muted);
  font-size: var(--font-control);
  font-weight: 700;
  padding-inline: 1px;
}

.formula-paren {
  align-self: center;
  color: color-mix(in srgb, var(--tone-deep) 65%, var(--muted));
  font-size: 28px;
  font-weight: 300;
  line-height: 1;
  padding-inline: 2px;
  user-select: none;
}

.formula-card {
  display: grid;
  align-content: start;
  gap: 3px;
  min-width: 0;
  max-width: 100%;
  padding: 8px 10px;
  border-radius: calc(var(--control-radius) - 1px);
  color: var(--ink);
  text-align: left;
  font-size: var(--font-body);
}

.formula-card.is-drillable {
  border: 2px solid color-mix(in srgb, var(--tone-primary) 72%, var(--line));
  background: color-mix(in srgb, var(--tone-light) 34%, var(--surface-raised));
  cursor: pointer;
  transition: border-color 140ms ease, background-color 140ms ease, box-shadow 140ms ease;
}

.formula-card.is-drillable:hover {
  border-color: var(--tone-deep);
  background: color-mix(in srgb, var(--tone-light) 48%, var(--surface-raised));
}

.formula-card.is-drillable.is-active {
  border-color: var(--tone-deep);
  background: color-mix(in srgb, var(--tone-light) 48%, var(--surface-raised));
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--tone-primary) 28%, transparent);
}

.formula-card.is-leaf {
  border: 2px dashed color-mix(in srgb, var(--tone-primary) 55%, var(--muted));
  background: var(--surface-raised);
}

.card-top {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}

.card-label {
  font-weight: 600;
  overflow-wrap: anywhere;
}

.card-chevron {
  width: 15px;
  height: 15px;
  margin-inline-start: auto;
  color: var(--muted);
  flex: none;
  transition: transform 140ms ease;
}

.formula-card.is-active .card-chevron {
  color: var(--ink);
  transform: rotate(180deg);
}

.card-value-row {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 2px 10px;
  min-width: 0;
}

.card-value {
  font-size: var(--font-control);
  color: var(--ink);
}

.card-inline-note {
  color: var(--muted);
  font-size: var(--font-control);
  font-weight: 400;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}

.weight-tag {
  padding: 1px 6px;
  border: 1px solid color-mix(in srgb, var(--tone-primary) 45%, var(--line));
  border-radius: 4px;
  background: var(--surface-raised);
  font-size: var(--font-body);
  font-variant-numeric: tabular-nums;
  font-weight: 700;
}

strong {
  font-variant-numeric: tabular-nums;
}

.layer-collapse:focus-visible,
.state-pill:focus-visible,
.formula-card.is-drillable:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 2px;
}

@media (max-width: 600px) {
  .cascade-layer {
    padding: 8px 10px;
  }
  .cascade-layer.is-root {
    padding: 10px;
  }
  .formula-card {
    padding: 7px 9px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .formula-card.is-drillable,
  .card-chevron {
    transition: none;
  }
}
</style>
