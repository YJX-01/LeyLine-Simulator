<script setup lang="ts">
import {
  buffDisplayName,
  buffOriginTone,
  buffScopeInfo,
  buffValueTone,
  calculatorFieldKey,
  isBuffCardLocked,
  resolveCalculatorFactMax,
  type BuffCardTier,
  type CalculatorBuffCard,
} from '../../domain/calculator';
import { buffEnumLabel } from '../../domain/shared/workbench-labels';
import CalculatorChoiceCard from './CalculatorChoiceCard.vue';
import GameIcon from '../ui/GameIcon.vue';
import NumberStepper from '../ui/NumberStepper.vue';

export type CalculatorBuffCardField = CalculatorBuffCard['fields'][number];

const props = withDefaults(defineProps<{
  card: CalculatorBuffCard;
  panelId: string;
  unlocked: boolean;
  note?: string;
  readonly?: boolean;
  fieldValue: (field: CalculatorBuffCardField) => string | number | boolean;
}>(), {
  readonly: false,
});

const emit = defineEmits<{
  'lock-click': [];
  toggle: [checked: boolean];
  'select-tier': [tier: BuffCardTier];
  'set-field': [field: CalculatorBuffCardField, event: Event];
  'set-count-field': [field: CalculatorBuffCardField, value: number];
}>();

function isCountField(field: CalculatorBuffCardField) {
  return field.type.kind === 'quantity' && field.type.unit === 'count';
}

function fieldMax(field: CalculatorBuffCardField): number | undefined {
  if (field.key === 'hpRatio') return 100;
  return resolveCalculatorFactMax(props.card.primary, field);
}

function fieldInputId(field: CalculatorBuffCardField) {
  return `${props.panelId}-field-${props.card.key}-${calculatorFieldKey(field)}`;
}

function cardScope() {
  return buffScopeInfo(props.card.primary.recipientScope ?? 'owner');
}

function cardValueTone(relevant: boolean) {
  const activeItem = props.card.activeTierId
    ? props.card.items.find(item => item.id === props.card.activeTierId)
    : undefined;
  if (activeItem) return buffValueTone(activeItem, relevant);
  const modifiers = props.card.items.flatMap(item => item.modifiers);
  const effectParts = props.card.items.flatMap(item => item.effectParts ?? []);
  return buffValueTone({ target: props.card.primary.target, modifiers, effectParts }, relevant);
}

function checkboxLabel(): string {
  return [props.card.primary.source, buffDisplayName(props.card.primary), props.card.valueText].filter(Boolean).join(' / ');
}
</script>

<template>
  <div class="buff-entry" :data-card-action="readonly ? undefined : 'select'" :class="{ chosen: card.checked, muted: !card.relevant, 'is-readonly': readonly }">
    <component :is="readonly ? 'div' : 'label'" class="card-action-trigger">
      <CalculatorChoiceCard
        :name="card.primary.name"
        :alias="card.primary.alias"
        :code="card.primary.code"
        :origin-tag="card.primary.originTag"
        :origin-tone="card.relevant ? buffOriginTone(card.primary) : 'neutral'"
        :portrait-tone="card.relevant ? buffOriginTone(card.primary) : 'neutral'"
        :source="card.primary.source"
        :scope-tag="cardScope()?.label"
        :scope-tone="card.relevant ? cardScope()?.tone : 'neutral'"
        :note="note"
        :note-tone="card.relevant ? cardValueTone(true) : 'neutral'"
        :value="card.valueText"
        :value-tone="cardValueTone(card.relevant)"
        :muted="!card.relevant"
      >
        <template #icon>
          <GameIcon
            :kind="card.primary.icon.kind"
            :id="card.primary.icon.id"
            :monochrome="card.primary.icon.kind === 'constellations' || card.primary.icon.kind === 'buffs'"
            :size="card.primary.icon.kind === 'elements' ? 28 : 38"
          >
            <template #fallback><GameIcon kind="stats" id="elementalMastery" :size="30" /></template>
          </GameIcon>
        </template>
        <template #trailing>
          <button
            v-if="isBuffCardLocked(card)"
            type="button"
            class="buff-lock-icon"
            :class="{ 'is-unlocked': unlocked }"
            :disabled="readonly"
            :aria-label="readonly ? `${checkboxLabel()}：固有生效` : unlocked ? `${checkboxLabel()}：已解锁，再次点击取消生效` : `${checkboxLabel()}：固有生效，点击解锁`"
            :title="readonly ? '固有生效' : unlocked ? '已解锁，再次点击取消生效' : '固有生效，点击解锁'"
            @click="!readonly && emit('lock-click')"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <rect x="5" y="11" width="14" height="10" rx="2" />
              <path v-if="unlocked" d="M8 11V7a4 4 0 0 1 7.6-1.7" />
              <path v-else d="M8 11V7a4 4 0 0 1 8 0v4" />
            </svg>
          </button>
          <input
            v-else
            type="checkbox"
            class="buff-check-input"
            :aria-label="checkboxLabel()"
            :checked="card.checked"
            :disabled="readonly"
            @change="!readonly && emit('toggle', ($event.target as HTMLInputElement).checked)"
          >
        </template>
      </CalculatorChoiceCard>
    </component>
    <div v-if="card.checked && (card.tiers?.length || card.fields.length || card.autoReadouts?.length)" class="buff-controls">
      <div v-if="card.tiers?.length" class="buff-tiers" role="group" aria-label="生效档位">
        <button
          v-for="tier in card.tiers"
          :key="tier.id"
          type="button"
          class="buff-tier-btn"
          :disabled="readonly"
          :aria-pressed="card.activeTierId === tier.id"
          @click="!readonly && emit('select-tier', tier)"
        >{{ tier.label }}</button>
      </div>
      <div v-if="card.autoReadouts?.length" class="buff-auto-readouts">
        <div v-for="item in card.autoReadouts" :key="item.label" class="buff-auto-readout">
          <span class="auto-label">{{ item.label }}</span>
          <strong class="auto-val">{{ item.value }}</strong>
        </div>
      </div>
      <div v-if="card.fields.length" class="buff-fields">
        <template v-for="field in card.fields" :key="calculatorFieldKey(field)">
          <div v-if="isCountField(field)" class="buff-field">
            <label :for="fieldInputId(field)">{{ field.displayLabel }}</label>
            <NumberStepper
              :input-id="fieldInputId(field)"
              :label="field.displayLabel"
              :model-value="Number(fieldValue(field)) || 0"
              :minimum="0"
              :maximum="fieldMax(field)"
              :disabled="readonly"
              @update:model-value="!readonly && emit('set-count-field', field, $event)"
            />
          </div>
          <label v-else class="buff-field">
            <span>{{ field.displayLabel }}</span>
            <select v-if="field.type.kind !== 'quantity'" :disabled="readonly" :value="String(fieldValue(field))" @change="!readonly && emit('set-field', field, $event)">
              <template v-if="field.type.kind === 'boolean'"><option value="true">是</option><option value="false">否</option></template>
              <template v-else><option v-for="value in field.type.values" :key="value" :value="value">{{ buffEnumLabel(value) }}</option></template>
            </select>
            <input
              v-else
              type="number"
              min="0"
              :max="fieldMax(field)"
              step="any"
              :disabled="readonly"
              :value="fieldValue(field)"
              @input="!readonly && ($event.target as HTMLInputElement).value && emit('set-field', field, $event)"
              @change="!readonly && emit('set-field', field, $event)"
            >
          </label>
        </template>
      </div>
    </div>
  </div>
</template>

<style scoped>
.buff-entry {
  display: flex;
  flex-direction: column;
  min-width: 0;
  height: 100%;
  background: var(--surface-raised);
}
.buff-entry.muted {
  background: color-mix(in srgb, var(--neutral-canvas) 72%, var(--surface-raised));
  --card-rest-edge: color-mix(in srgb, var(--line) 75%, transparent);
}
.buff-entry.chosen {
  --card-rest-edge: var(--element-hydro-primary);
}
.buff-entry .card-action-trigger {
  flex: 1 0 auto;
  display: grid;
  align-items: start;
  padding: 12px;
  cursor: pointer;
}
.buff-entry.is-readonly {
  border: 1px solid var(--line);
  border-top: 3px solid var(--card-rest-edge, var(--line));
  border-radius: 10px;
}
.buff-entry.is-readonly .card-action-trigger {
  cursor: default;
}
.buff-entry.is-readonly .buff-check-input:disabled,
.buff-entry.is-readonly .buff-lock-icon:disabled,
.buff-entry.is-readonly .buff-tier-btn:disabled {
  opacity: 1;
  cursor: default;
}
button.buff-lock-icon {
  flex: none;
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  min-height: 20px;
  padding: 0;
  border: 1px solid color-mix(in srgb, var(--element-geo-primary) 42%, var(--line));
  border-radius: 6px;
  background: color-mix(in srgb, var(--element-geo-light) 55%, var(--surface-raised));
  color: var(--element-geo-deep);
  cursor: pointer;
}
.buff-entry.muted button.buff-lock-icon {
  border-color: var(--line);
  background: var(--neutral-canvas);
  color: var(--muted);
}
button.buff-lock-icon.is-unlocked {
  border-color: var(--element-hydro-deep);
  background: var(--element-hydro-light);
  color: var(--element-hydro-deep);
}
button.buff-lock-icon svg {
  width: 13px;
  height: 13px;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.buff-check-input {
  appearance: none;
  -webkit-appearance: none;
  flex: none;
  width: 20px;
  height: 20px;
  min-height: 20px;
  padding: 0;
  border: 1.5px solid var(--muted);
  border-radius: 6px;
  background: var(--surface-raised);
  cursor: pointer;
  display: grid;
  place-items: center;
}
.buff-check-input:checked {
  border-color: var(--element-hydro-deep);
  background: var(--element-hydro-deep);
}
.buff-check-input:checked::after {
  content: '';
  width: 5px;
  height: 9px;
  border: solid #fff;
  border-width: 0 2px 2px 0;
  transform: rotate(42deg) translate(-1px, -1px);
}
.buff-controls {
  display: grid;
  gap: 8px;
  padding: 10px 12px 12px;
  border-top: 1px solid color-mix(in srgb, var(--line) 85%, transparent);
  background: color-mix(in srgb, var(--surface-raised) 82%, transparent);
  border-radius: 0 0 9px 9px;
}
.buff-tiers {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.buff-tier-btn {
  height: var(--control-height-md);
  min-height: var(--control-height-md);
  padding: 0 10px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface-raised);
  color: var(--muted);
  font-size: var(--font-body);
  font-weight: 700;
}
.buff-tier-btn[aria-pressed=true] {
  background: var(--element-hydro-deep);
  border-color: var(--element-hydro-deep);
  color: #fff;
}
.buff-auto-readouts {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.buff-auto-readout {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: var(--control-height-md);
  padding: 2px 10px;
  border: 1px solid color-mix(in srgb, var(--line) 85%, transparent);
  border-radius: var(--control-radius);
  background: var(--neutral-canvas);
  font-size: var(--font-body);
  line-height: 1.3;
}
.buff-auto-readout .auto-label {
  color: var(--muted);
}
.buff-auto-readout .auto-val {
  color: var(--ink);
  font-variant-numeric: tabular-nums;
}
.buff-fields {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 190px), 1fr));
  gap: 8px;
}
.buff-fields .buff-field {
  display: grid;
  align-content: start;
  gap: 4px;
  min-width: 0;
  font-size: var(--font-body);
  color: var(--ink);
}
.buff-fields .buff-field > label {
  display: block;
  font-size: var(--font-body);
  color: var(--ink);
}
.buff-fields :is(input, select) {
  width: 100%;
  min-width: 0;
  height: var(--control-height-md);
  min-height: var(--control-height-md);
  font-size: var(--font-body);
}
.buff-fields :deep(.number-stepper) {
  --control-height: var(--control-height-md);
  --control-font-size: var(--font-body);
  --control-font-weight: 700;
  width: 100%;
}
</style>
