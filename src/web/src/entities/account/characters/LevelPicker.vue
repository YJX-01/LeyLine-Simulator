<script setup lang="ts">
/**
 * Native `<details>` level and ascension picker built on `useDetailsDropdown`
 * (`selectedSelector: null` keeps the custom stepper and top presets in view on open).
 *
 * Ascension stages are derived from the boundary levels `[20, 40, 50, 60, 70, 80]`;
 * stepping onto a boundary below `maximum` preserves an already-ascended stage.
 * Levels 95 and 100 are included in `allowed` and `presets` only when `maximum` permits.
 */
import { computed } from 'vue';
import { useDetailsDropdown } from '../../../shared/workbench/use-details-dropdown';
import UiNumberStepper from '../../../shared/ui/UiNumberStepper.vue';

const props = withDefaults(defineProps<{
  level: number;
  ascension: number;
  label: string;
  maximum?: number;
  disabled?: boolean;
}>(), {
  maximum: 90,
});

const emit = defineEmits<{
  change: [level: number, ascension: number];
}>();

const { menuRef, closeDropdown, onToggle, onSummaryClick, onEscape } = useDetailsDropdown({
  disabled: () => props.disabled,
  selectedSelector: null,
});
const boundaries = [20, 40, 50, 60, 70, 80];

const ascended = computed(() =>
  boundaries.indexOf(props.level) >= 0 && props.ascension === boundaries.indexOf(props.level) + 1,
);

const allowed = computed(() =>
  Array.from({ length: Math.min(props.maximum, 90) }, (_, index) => index + 1)
    .concat(props.maximum >= 95 ? [95] : [], props.maximum >= 100 ? [100] : []),
);

const canAscend = computed(() => boundaries.includes(props.level) && props.level < props.maximum);

const presets = computed(() =>
  [100, 95, 90, 80, 70, 60]
    .filter(level => level <= props.maximum)
    .flatMap(level => {
      const stage = Math.min(6, boundaries.filter(boundary => boundary < level).length);
      return [
        ...(boundaries.includes(level) && level < props.maximum
          ? [{ level, stage: stage + 1, label: `${level}突破` }]
          : []),
        { level, stage, label: String(level) },
      ];
    }),
);

function choose(level: number, stage: number) {
  emit('change', level, stage);
  closeDropdown();
}

function custom(level: number) {
  const stage = Math.min(6, boundaries.filter(boundary => boundary < level).length);
  const nextAscension = boundaries.includes(level) && props.ascension === stage + 1 && level < props.maximum
    ? stage + 1
    : stage;
  emit('change', level, nextAscension);
}

function toggleAscension() {
  if (canAscend.value) {
    emit('change', props.level, boundaries.indexOf(props.level) + (ascended.value ? 0 : 1));
  }
}
</script>

<template>
  <details
    ref="menuRef"
    class="level-picker"
    @toggle="onToggle"
    @keydown.esc="onEscape"
  >
    <summary
      class="ui-control picker-trigger"
      :aria-label="label"
      :aria-disabled="disabled"
      @click="onSummaryClick"
    >
      <span class="level-value">{{ level }}{{ ascended ? '突破' : '' }}</span>
      <svg class="level-arrow picker-arrow" viewBox="0 0 16 16" aria-hidden="true">
        <path d="m4 6 4 4 4-4" />
      </svg>
    </summary>
    <div class="level-menu picker-menu">
      <div class="custom-heading">
        <span>自定义等级</span>
        <button
          :aria-label="`${label}突破`"
          :disabled="!canAscend"
          :aria-pressed="ascended"
          @click="toggleAscension"
        >突破</button>
      </div>
      <UiNumberStepper
        :model-value="level"
        :maximum="maximum"
        :values="allowed"
        :label="`自定义${label}`"
        @update:model-value="custom"
      />
      <div class="level-presets">
        <button
          v-for="item in presets"
          :key="item.label"
          :class="{ recommended: item.level === 90 }"
          :aria-label="`${label} ${item.label}`"
          :aria-pressed="level === item.level && ascension === item.stage"
          @click="choose(item.level, item.stage)"
        >{{ item.label }}</button>
      </div>
    </div>
  </details>
</template>
