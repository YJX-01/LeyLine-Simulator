<script setup lang="ts">
import type { CalculatorBuff, CardTone } from '..';
import GameIcon from '../../../shared/game/GameIcon.vue';
import SlotPlaceholder from '../../../shared/game/SlotPlaceholder.vue';
import UiBadge from '../../../shared/ui/UiBadge.vue';
import type { UiCategory } from '../../../shared/ui/ui-types';

export interface CalculatorBuffIconSummary {
  id: string;
  icon: CalculatorBuff['icon'];
  tone?: CardTone;
  label: string;
  rows: readonly (readonly [string, string])[];
}

withDefaults(defineProps<{
  buffIcons: readonly CalculatorBuffIconSummary[];
  heading?: string;
  emptyLabel?: string;
  tooltipId?: string;
  ariaLabel?: string;
  disabled?: boolean;
  interactive?: boolean;
  compact?: boolean;
  hideTooltip?: boolean;
  actionKind?: 'select' | 'detail';
}>(), {
  heading: '已选增益',
  emptyLabel: '选择增益',
  tooltipId: 'calculator-buff-summary',
  ariaLabel: '选择增益',
  disabled: false,
  interactive: true,
  compact: false,
  hideTooltip: false,
  actionKind: 'select',
});

const emit = defineEmits<{
  click: [];
}>();

const toneCategoryMap: Record<Exclude<CardTone, 'neutral'>, UiCategory> = {
  anemo: 'cat-1',
  hydro: 'cat-2',
  pyro: 'cat-3',
  electro: 'cat-4',
  geo: 'cat-5',
  dendro: 'cat-6',
  cryo: 'cat-7',
};

const categoryAttr = (tone?: CardTone): UiCategory | undefined =>
  tone && tone !== 'neutral' ? toneCategoryMap[tone] : undefined;
</script>

<template>
  <button
    v-if="interactive"
    type="button"
    class="selection-tile buff-slot equipment-slot-card"
    data-density="compact"
    :data-empty="!buffIcons.length"
    :class="{ 'filled-slot': buffIcons.length, 'compact-card': compact }"
    :data-card-action="actionKind"
    :aria-label="ariaLabel"
    aria-haspopup="dialog"
    :aria-describedby="!hideTooltip && buffIcons.length ? tooltipId : undefined"
    :disabled="disabled"
    @click="emit('click')"
  >
    <template v-if="buffIcons.length">
      <span class="buff-slot-head">
        <strong>{{ heading }}</strong>
        <UiBadge category="cat-1" class="buff-count-badge">{{ buffIcons.length }} 项</UiBadge>
      </span>
      <span class="buff-icons" aria-hidden="true">
        <span
          v-for="buff in buffIcons"
          :key="buff.id"
          class="buff-icon"
          :data-category="categoryAttr(buff.tone)"
          :title="hideTooltip ? undefined : [buff.label, ...buff.rows.map(row => row.join(' '))].join('\n')"
        >
          <GameIcon
            :kind="buff.icon.kind"
            :id="buff.icon.id"
            :monochrome="buff.icon.kind === 'constellations' || buff.icon.kind === 'buffs'"
            :size="compact ? (buff.icon.kind === 'elements' ? 18 : 24) : (buff.icon.kind === 'elements' ? 22 : 30)"
          >
            <template #fallback><GameIcon kind="stats" id="elementalMastery" :size="compact ? 20 : 24" /></template>
          </GameIcon>
        </span>
      </span>
      <span v-if="!hideTooltip" :id="tooltipId" role="tooltip" data-tone="warning">
        <span class="buff-tooltip-corners" aria-hidden="true">
          <i v-for="corner in ['top-left', 'top-right', 'bottom-right', 'bottom-left']" :key="corner" :class="corner" />
        </span>
        <span v-for="buff in buffIcons" :key="buff.id" class="buff-tip">
          {{ buff.label }}
          <span v-for="[name, value] in buff.rows" :key="name" class="buff-readout"><span>{{ name }}</span> <b>{{ value }}</b></span>
        </span>
      </span>
    </template>
    <SlotPlaceholder v-else :label="emptyLabel" />
  </button>

  <div
    v-else
    class="selection-tile buff-slot equipment-slot-card readonly-slot"
    data-density="compact"
    :data-empty="!buffIcons.length"
    :class="{ 'filled-slot': buffIcons.length, 'compact-card': compact }"
    :tabindex="hideTooltip ? undefined : 0"
    :aria-label="`${heading} ${buffIcons.length} 项`"
    :aria-describedby="!hideTooltip && buffIcons.length ? tooltipId : undefined"
  >
    <template v-if="buffIcons.length">
      <span class="buff-slot-head">
        <strong>{{ heading }}</strong>
        <UiBadge category="cat-1" class="buff-count-badge">{{ buffIcons.length }} 项</UiBadge>
      </span>
      <span class="buff-icons" aria-hidden="true">
        <span
          v-for="buff in buffIcons"
          :key="buff.id"
          class="buff-icon"
          :data-category="categoryAttr(buff.tone)"
          :title="hideTooltip ? undefined : [buff.label, ...buff.rows.map(row => row.join(' '))].join('\n')"
        >
          <GameIcon
            :kind="buff.icon.kind"
            :id="buff.icon.id"
            :monochrome="buff.icon.kind === 'constellations' || buff.icon.kind === 'buffs'"
            :size="compact ? (buff.icon.kind === 'elements' ? 18 : 24) : (buff.icon.kind === 'elements' ? 22 : 30)"
          >
            <template #fallback><GameIcon kind="stats" id="elementalMastery" :size="compact ? 20 : 24" /></template>
          </GameIcon>
        </span>
      </span>
      <span v-if="!hideTooltip" :id="tooltipId" role="tooltip" data-tone="warning">
        <span class="buff-tooltip-corners" aria-hidden="true">
          <i v-for="corner in ['top-left', 'top-right', 'bottom-right', 'bottom-left']" :key="corner" :class="corner" />
        </span>
        <span v-for="buff in buffIcons" :key="buff.id" class="buff-tip">
          {{ buff.label }}
          <span v-for="[name, value] in buff.rows" :key="name" class="buff-readout"><span>{{ name }}</span> <b>{{ value }}</b></span>
        </span>
      </span>
    </template>
    <span v-else class="buff-empty-note">{{ emptyLabel }}</span>
  </div>
</template>
