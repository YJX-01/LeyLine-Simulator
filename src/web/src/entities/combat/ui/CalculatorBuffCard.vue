<script setup lang="ts">
import { calculatorFieldKey, resolveCalculatorFactMax } from '@leyline/engine';
import { computed } from 'vue';
import {
  buffDisplayName,
  buffOriginTone,
  buffScopeInfo,
  buffValueTone,
  isBuffCardLocked,
  isRatioBuffFact,
  type BuffCardTier,
  type CalculatorBuffCard,
} from '..';
import { buffEnumLabel } from '../../../shared/lib/workbench-labels';
import CalculatorChoiceCard from './CalculatorChoiceCard.vue';
import GameIcon from '../../../shared/game/GameIcon.vue';
import UiNumberStepper from '../../../shared/ui/UiNumberStepper.vue';
import UiButton from '../../../shared/ui/UiButton.vue';
import UiField from '../../../shared/ui/UiField.vue';

export type CalculatorBuffCardField = CalculatorBuffCard['fields'][number];

const props = withDefaults(defineProps<{
  mode?: 'calculator' | 'reverse';
  card: CalculatorBuffCard;
  panelId: string;
  unlocked?: boolean;
  note?: string;
  readonly?: boolean;
  lockState?: 'unknown' | 'on' | 'off';
  activeTierId?: string;
  fields?: readonly CalculatorBuffCardField[];
  fieldValue: (field: CalculatorBuffCardField) => string | number | boolean;
}>(), {
  mode: 'calculator',
  unlocked: false,
  readonly: false,
});

const isReverse = computed(() => props.mode === 'reverse');
const displayFields = computed(() => props.fields ?? props.card.fields);
const effectiveTierId = computed(() => (isReverse.value ? props.activeTierId : props.card.activeTierId));
const showDetailControls = computed(() => (isReverse.value ? props.lockState === 'on' : props.card.checked));
const hasDetailControls = computed(() => Boolean(
  props.card.tiers?.length || displayFields.value.length || (!isReverse.value && props.card.autoReadouts?.length),
));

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
  const rawMax = resolveCalculatorFactMax(props.card.primary, field);
  if (isRatioBuffFact(field.key, field.type, field.displayLabel, rawMax)) {
    if (rawMax !== undefined) return Number((rawMax * 100).toFixed(2));
    return field.key === 'hpRatio' || field.key === 'targetHpRatio' ? 100 : undefined;
  }
  return rawMax;
}

function fieldInputId(field: CalculatorBuffCardField) {
  return `${props.panelId}-field-${props.card.key}-${calculatorFieldKey(field)}`;
}

function cardScope() {
  return buffScopeInfo(props.card.primary.recipientScope ?? 'owner');
}

function cardValueTone(relevant: boolean) {
  const activeItem = !isReverse.value && props.card.activeTierId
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
  <div
    class="buff-entry"
    :data-card-action="!isReverse && !readonly ? 'select' : undefined"
    :data-state="isReverse ? lockState : undefined"
    :class="{
      chosen: !isReverse && card.checked,
      muted: !card.relevant,
      'is-readonly': !isReverse && readonly,
      'is-reverse': isReverse,
    }"
  >
    <component :is="readonly || isReverse ? 'div' : 'label'" class="card-action-trigger">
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
        <template v-if="!isReverse" #trailing>
          <button
            v-if="isBuffCardLocked(card)"
            type="button"
            class="buff-lock-icon"
            :class="{ 'is-unlocked': unlocked }"
            :data-tone="unlocked ? 'info' : 'warning'"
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
    <div v-if="isReverse || (showDetailControls && hasDetailControls)" class="buff-controls">
      <slot v-if="isReverse" name="controls-leading" />
      <template v-if="showDetailControls">
        <div v-if="card.tiers?.length" class="buff-tiers" role="group" aria-label="生效档位">
          <UiButton
            v-for="tier in card.tiers"
            :key="tier.id"
            size="md"
            :variant="effectiveTierId === tier.id ? 'solid' : 'outline'"
            :tone="effectiveTierId === tier.id ? (isReverse ? 'primary' : 'info') : 'neutral'"
            class="buff-tier-btn"
            :disabled="readonly"
            :pressed="effectiveTierId === tier.id"
            @click="!readonly && emit('select-tier', tier)"
          >{{ tier.label }}</UiButton>
        </div>
        <div v-if="!isReverse && card.autoReadouts?.length" class="buff-auto-readouts">
          <div v-for="item in card.autoReadouts" :key="item.label" class="buff-auto-readout">
            <span class="auto-label">{{ item.label }}</span>
            <strong class="auto-val">{{ item.value }}</strong>
          </div>
        </div>
        <div v-if="displayFields.length" class="buff-fields">
          <template v-for="field in displayFields" :key="calculatorFieldKey(field)">
            <UiField v-if="isCountField(field)" :for-id="fieldInputId(field)" :label="field.displayLabel" :label-title="field.displayTooltip" class="buff-field">
              <UiNumberStepper
                :input-id="fieldInputId(field)"
                :label="field.displayLabel"
                :model-value="Number(fieldValue(field)) || 0"
                :minimum="0"
                :maximum="fieldMax(field)"
                :disabled="readonly"
                @update:model-value="!readonly && emit('set-count-field', field, $event)"
              />
            </UiField>
            <UiField v-else :for-id="fieldInputId(field)" :label="field.displayLabel" :label-title="field.displayTooltip" class="buff-field">
              <select v-if="field.type.kind !== 'quantity'" :id="fieldInputId(field)" :disabled="readonly" :value="String(fieldValue(field))" @change="!readonly && emit('set-field', field, $event)">
                <template v-if="field.type.kind === 'boolean'"><option value="true">是</option><option value="false">否</option></template>
                <template v-else><option v-for="value in field.type.values" :key="value" :value="value">{{ buffEnumLabel(value) }}</option></template>
              </select>
              <input
                v-else
                :id="fieldInputId(field)"
                type="number"
                min="0"
                :max="fieldMax(field)"
                step="any"
                :disabled="readonly"
                :value="fieldValue(field)"
                @input="!readonly && !isReverse && ($event.target as HTMLInputElement).value && emit('set-field', field, $event)"
                @change="!readonly && emit('set-field', field, $event)"
              >
            </UiField>
          </template>
        </div>
      </template>
    </div>
  </div>
</template>
