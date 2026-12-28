<script setup lang="ts">
/**
 * Renders one expanded layer in a `FormulaDrilldown` cascade.
 *
 * Maps semantic `FormulaTone` values to `data-category` (`UiCategory`), renders either
 * a fraction layout (`numerator`/`denominator`) or flat expression terms, and converts
 * additive negative terms after the first slot into `−` with absolute magnitude.
 * Values display compactly while preserving full precision in `data-exact-value` and
 * hover tooltips. Root damage layers (`depth === 0 && id.startsWith('root:')`) omit
 * inline badge/source notes to keep the top formula clean.
 */
import {
  formatCompactValue,
  formatExactValue,
  isDrillable,
  type FormulaKind,
  type FormulaNode,
  type FormulaTone,
} from '../lib/formula-tree';
import UiButton from '../ui/UiButton.vue';
import type { UiCategory } from '../ui/ui-types';

const props = defineProps<{
  node: FormulaNode;
  depth: number;
  tone: FormulaTone;
  showHeader: boolean;
  compact: boolean;
  hasExpandedPath: boolean;
  selectedChildId?: string;
  activeStateIndex: number;
}>();

const emit = defineEmits<{
  select: [target: FormulaNode, depth: number];
  'collapse-from': [depth: number];
  'collapse-all': [];
  'select-state': [index: number];
}>();

const formulaCategoryMap: Record<Exclude<FormulaTone, 'neutral'>, UiCategory> = {
  base: 'cat-1',
  bonus: 'cat-3',
  crit: 'cat-5',
  defense: 'cat-2',
  resistance: 'cat-7',
  reaction: 'cat-4',
  elevation: 'cat-6',
  stat: 'cat-2',
  white: 'cat-7',
  percent: 'cat-5',
  flat: 'cat-3',
  artifact: 'cat-4',
  mastery: 'cat-4',
  authority: 'cat-5',
  buff: 'cat-6',
};

function categoryAttr(tone?: FormulaTone): UiCategory | undefined {
  const key = tone ?? 'neutral';
  return key === 'neutral' ? undefined : formulaCategoryMap[key];
}

function neutralToneAttr(tone?: FormulaTone): 'neutral' | undefined {
  return (tone ?? 'neutral') === 'neutral' ? 'neutral' : undefined;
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

function isDamageRootLayer(): boolean {
  return props.depth === 0 && props.node.id.startsWith('root:');
}

function cardInlineMeta(item: FormulaNode): string | undefined {
  if (isDamageRootLayer()) return undefined;
  const parts: string[] = [];
  if (item.source && item.source !== item.label) parts.push(item.source);
  if (item.badge) parts.push(item.badge);
  return parts.length ? parts.join('，') : undefined;
}
</script>

<template>
  <section
    class="cascade-layer"
    :class="{ 'is-root': depth === 0, 'is-compact': compact }"
    :data-category="categoryAttr(tone)"
    :data-tone="neutralToneAttr(tone)"
    :data-depth="depth"
    :data-node-id="node.id"
  >
    <header v-if="depth > 0 || showHeader" class="ui-panel-head layer-header">
      <div class="layer-title-group">
        <span class="layer-title">{{ node.label }}</span>
        <span class="layer-eq" aria-hidden="true">=</span>
        <strong
          class="layer-value"
          :title="exactTooltip(node)"
          :data-exact-value="formatExactValue(node.value, node.format)"
        >{{ formatCompactValue(node.value, node.format) }}</strong>
        <span v-if="node.badge && !isDamageRootLayer()" class="layer-inline-note">（{{ node.badge }}）</span>
      </div>
      <UiButton
        v-if="depth === 0 && hasExpandedPath"
        size="sm"
        variant="outline"
        tone="neutral"
        class="layer-collapse"
        @click="emit('collapse-all')"
      >
        收起拆解
      </UiButton>
      <UiButton
        v-else-if="depth > 0"
        size="sm"
        variant="outline"
        tone="neutral"
        class="layer-collapse"
        aria-label="收起该层"
        @click="emit('collapse-from', depth)"
      >
        收起
      </UiButton>
    </header>

    <div
      v-if="node.states && node.states.length > 1"
      class="state-switcher"
      role="group"
      aria-label="概率分支切换"
    >
      <UiButton
        v-for="(state, stateIndex) in node.states"
        :key="state.id"
        size="sm"
        variant="outline"
        :tone="stateIndex === activeStateIndex ? 'special' : 'neutral'"
        class="state-pill"
        :class="{ 'is-active': stateIndex === activeStateIndex }"
        :pressed="stateIndex === activeStateIndex"
        :title="state.value != null && formatExactValue(state.value, node.format) !== formatCompactValue(state.value, node.format) ? `精确值：${formatExactValue(state.value, node.format)}` : undefined"
        @click="emit('select-state', stateIndex)"
      >
        <span>{{ state.label }}</span>
        <strong :data-exact-value="formatExactValue(state.value, node.format)">{{ formatCompactValue(state.value, node.format) }}</strong>
      </UiButton>
    </div>

    <div :class="isFractionNode(node) ? 'formula-fraction' : undefined">
      <template v-for="group in exprGroups(node)" :key="group.role">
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
            >{{ exprOperator(item, node.kind) }}</span>

            <button
              v-if="isDrillable(item)"
              type="button"
              class="formula-card is-drillable"
              :class="{ 'is-active': selectedChildId === item.id }"
              data-drillable="true"
              :data-category="categoryAttr(item.tone ?? tone)"
              :data-tone="neutralToneAttr(item.tone ?? tone)"
              :aria-expanded="selectedChildId === item.id"
              :title="exactTooltip(item, itemIndex, node.kind)"
              @click="emit('select', item, depth)"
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
                  :data-exact-value="cardExactValue(item, itemIndex, node.kind)"
                >{{ cardDisplayValue(item, itemIndex, node.kind) }}</strong>
                <span v-if="cardInlineMeta(item)" class="card-inline-note">（{{ cardInlineMeta(item) }}）</span>
              </span>
            </button>

            <div
              v-else
              class="formula-card is-leaf"
              :data-category="categoryAttr(item.tone ?? tone)"
              :data-tone="neutralToneAttr(item.tone ?? tone)"
              :title="exactTooltip(item, itemIndex, node.kind)"
            >
              <span class="card-top">
                <span v-if="item.weight != null" class="weight-tag">× {{ formatCompactValue(item.weight, 'number') }}</span>
                <span class="card-label">{{ item.label }}</span>
              </span>
              <span class="card-value-row">
                <strong
                  class="card-value"
                  :data-exact-value="cardExactValue(item, itemIndex, node.kind)"
                >{{ cardDisplayValue(item, itemIndex, node.kind) }}</strong>
                <span v-if="cardInlineMeta(item)" class="card-inline-note">（{{ cardInlineMeta(item) }}）</span>
              </span>
            </div>
          </template>
        </div>
      </template>
    </div>
  </section>
</template>
