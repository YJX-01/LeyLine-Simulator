<script setup lang="ts">
import { computed } from 'vue';
import type { CalculationBundle, ProjectReaction } from '@leyline/schema';
import type { CalculatorHitChoice } from '..';
import CalculatorBuffSummaryCard, { type CalculatorBuffIconSummary } from './CalculatorBuffSummaryCard.vue';
import CalculatorDamageCard from './CalculatorDamageCard.vue';
import SlotPlaceholder from '../../../shared/game/SlotPlaceholder.vue';

const props = withDefaults(defineProps<{
  hit?: CalculatorHitChoice;
  family?: ProjectReaction['family'];
  element?: ProjectReaction['element'];
  coefficient?: number | null;
  rules?: CalculationBundle;
  singleContributor?: boolean;
  damageInteractive?: boolean;
  damageDisabled?: boolean;
  damageEmptyLabel?: string;
  damageAriaLabel?: string;
  damageHitId?: string;
  hideEmptyDamage?: boolean;
  buffIcons?: readonly CalculatorBuffIconSummary[];
  buffHeading?: string;
  buffEmptyLabel?: string;
  buffTooltipId?: string;
  buffAriaLabel?: string;
  buffDisabled?: boolean;
  buffInteractive?: boolean;
  buffCompact?: boolean;
  buffHideTooltip?: boolean;
  buffActionKind?: 'select' | 'detail';
}>(), {
  damageInteractive: true,
  damageDisabled: false,
  damageEmptyLabel: '选择伤害',
  damageAriaLabel: '选择伤害',
  hideEmptyDamage: false,
  buffIcons: () => [],
  buffDisabled: false,
  buffInteractive: true,
  buffCompact: false,
  buffHideTooltip: false,
});

const emit = defineEmits<{
  'pick-damage': [];
  'pick-buff': [];
}>();

const hasDamageCard = computed(() => Boolean(props.hit || props.family));
</script>

<template>
  <button
    v-if="damageInteractive"
    type="button"
    class="selection-tile damage-slot"
    data-density="compact"
    :data-empty="!hasDamageCard"
    :data-card-action="hasDamageCard ? undefined : 'select'"
    :class="{ 'equipment-slot-card': !hasDamageCard }"
    :aria-label="damageAriaLabel"
    aria-haspopup="dialog"
    :data-hit-id="damageHitId"
    :disabled="damageDisabled"
    @click="emit('pick-damage')"
  >
    <CalculatorDamageCard
      v-if="hasDamageCard"
      class="equipment-slot-card"
      data-density="compact"
      :hit="hit"
      :family="family"
      :element="element"
      :coefficient="coefficient"
      :rules="rules"
      :single-contributor="singleContributor"
    />
    <SlotPlaceholder v-else :label="damageEmptyLabel" />
  </button>
  <div
    v-else-if="hasDamageCard || !hideEmptyDamage"
    class="selection-tile damage-slot readonly-damage-slot"
    data-density="compact"
    :data-empty="!hasDamageCard"
  >
    <CalculatorDamageCard
      v-if="hasDamageCard"
      class="equipment-slot-card"
      data-density="compact"
      :hit="hit"
      :family="family"
      :element="element"
      :coefficient="coefficient"
      :rules="rules"
      :single-contributor="singleContributor"
    />
    <SlotPlaceholder v-else :label="damageEmptyLabel" />
  </div>
  <slot name="buff">
    <CalculatorBuffSummaryCard
      :buff-icons="buffIcons"
      :heading="buffHeading"
      :empty-label="buffEmptyLabel"
      :tooltip-id="buffTooltipId"
      :aria-label="buffAriaLabel"
      :disabled="buffDisabled"
      :interactive="buffInteractive"
      :compact="buffCompact"
      :hide-tooltip="buffHideTooltip"
      :action-kind="buffActionKind"
      @click="emit('pick-buff')"
    />
  </slot>
</template>
