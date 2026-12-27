<script setup lang="ts">
import {
  formatCompactValue,
  formatExactValue,
  isDrillable,
  type FormulaKind,
  type FormulaNode,
  type FormulaTone,
} from '../lib/formula-tree';
import '../styles/domain-calculator.css';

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

const formulaToneMap: Record<FormulaTone, string> = {
  base: 'anemo',
  bonus: 'pyro',
  crit: 'geo',
  defense: 'hydro',
  resistance: 'cryo',
  reaction: 'electro',
  elevation: 'dendro',
  stat: 'hydro',
  white: 'cryo',
  percent: 'geo',
  flat: 'pyro',
  artifact: 'electro',
  mastery: 'electro',
  authority: 'geo',
  buff: 'dendro',
  neutral: 'neutral',
};

function toneClass(tone?: FormulaTone): string {
  return `tone-${tone ?? 'neutral'}`;
}

function toneAttr(tone?: FormulaTone): string {
  return formulaToneMap[tone ?? 'neutral'] ?? 'neutral';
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
    :class="[toneClass(tone), { 'is-root': depth === 0, 'is-compact': compact }]"
    :data-tone="toneAttr(tone)"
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
      <button
        v-if="depth === 0 && hasExpandedPath"
        type="button"
        class="layer-collapse"
        @click="emit('collapse-all')"
      >
        收起拆解
      </button>
      <button
        v-else-if="depth > 0"
        type="button"
        class="layer-collapse"
        aria-label="收起该层"
        @click="emit('collapse-from', depth)"
      >
        收起
      </button>
    </header>

    <div
      v-if="node.states && node.states.length > 1"
      class="state-switcher"
      role="group"
      aria-label="概率分支切换"
    >
      <button
        v-for="(state, stateIndex) in node.states"
        :key="state.id"
        type="button"
        class="state-pill"
        :class="{ 'is-active': stateIndex === activeStateIndex }"
        :data-tone="stateIndex === activeStateIndex ? 'electro' : undefined"
        :aria-pressed="stateIndex === activeStateIndex"
        :title="state.value != null && formatExactValue(state.value, node.format) !== formatCompactValue(state.value, node.format) ? `精确值：${formatExactValue(state.value, node.format)}` : undefined"
        @click="emit('select-state', stateIndex)"
      >
        <span>{{ state.label }}</span>
        <strong :data-exact-value="formatExactValue(state.value, node.format)">{{ formatCompactValue(state.value, node.format) }}</strong>
      </button>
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
              :class="[
                toneClass(item.tone ?? tone),
                { 'is-active': selectedChildId === item.id },
              ]"
              data-drillable="true"
              :data-tone="toneAttr(item.tone ?? tone)"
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
              :class="toneClass(item.tone ?? tone)"
              :data-tone="toneAttr(item.tone ?? tone)"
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
