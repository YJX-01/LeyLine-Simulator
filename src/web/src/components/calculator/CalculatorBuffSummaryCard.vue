<script setup lang="ts">
import type { CalculatorBuff, CardTone } from '../../domain/calculator';
import GameIcon from '../ui/GameIcon.vue';
import SlotPlaceholder from '../ui/SlotPlaceholder.vue';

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
        <span class="buff-count-badge">{{ buffIcons.length }} 项</span>
      </span>
      <span class="buff-icons" aria-hidden="true">
        <span
          v-for="buff in buffIcons"
          :key="buff.id"
          class="buff-icon"
          :data-tone="buff.tone && buff.tone !== 'neutral' ? buff.tone : undefined"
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
      <span v-if="!hideTooltip" :id="tooltipId" role="tooltip">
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
        <span class="buff-count-badge">{{ buffIcons.length }} 项</span>
      </span>
      <span class="buff-icons" aria-hidden="true">
        <span
          v-for="buff in buffIcons"
          :key="buff.id"
          class="buff-icon"
          :data-tone="buff.tone && buff.tone !== 'neutral' ? buff.tone : undefined"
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
      <span v-if="!hideTooltip" :id="tooltipId" role="tooltip">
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

<style scoped>
[data-tone="anemo"] {
  --tone-light: var(--element-anemo-light);
  --tone-primary: var(--element-anemo-primary);
  --tone-deep: var(--element-anemo-deep);
}
[data-tone="geo"] {
  --tone-light: var(--element-geo-light);
  --tone-primary: var(--element-geo-primary);
  --tone-deep: var(--element-geo-deep);
}
[data-tone="electro"] {
  --tone-light: var(--element-electro-light);
  --tone-primary: var(--element-electro-primary);
  --tone-deep: var(--element-electro-deep);
}
[data-tone="dendro"] {
  --tone-light: var(--element-dendro-light);
  --tone-primary: var(--element-dendro-primary);
  --tone-deep: var(--element-dendro-deep);
}
[data-tone="hydro"] {
  --tone-light: var(--element-hydro-light);
  --tone-primary: var(--element-hydro-primary);
  --tone-deep: var(--element-hydro-deep);
}
[data-tone="pyro"] {
  --tone-light: var(--element-pyro-light);
  --tone-primary: var(--element-pyro-primary);
  --tone-deep: var(--element-pyro-deep);
}
[data-tone="cryo"] {
  --tone-light: var(--element-cryo-light);
  --tone-primary: var(--element-cryo-primary);
  --tone-deep: var(--element-cryo-deep);
}

.selection-tile {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  min-width: 0;
  width: 100%;
}

.filled-slot:disabled { opacity: 1; }

.buff-slot {
  position: relative;
}

.buff-slot.filled-slot {
  display: grid;
  grid-template-rows: auto minmax(0, 1fr);
  align-content: stretch;
  align-items: center;
  gap: 8px;
  padding: 12px;
  text-align: left;
  overflow: hidden;
}

.buff-slot.readonly-slot {
  overflow: visible;
  justify-content: center;
}

.buff-slot.readonly-slot.filled-slot {
  justify-content: stretch;
}

.buff-slot.compact-card.filled-slot {
  padding: 10px 12px;
  gap: 6px;
}

.buff-slot.compact-card[data-empty="true"] {
  padding: 10px 12px;
  min-height: 76px;
}

.buff-slot-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}

.buff-slot-head strong {
  font-size: var(--font-control);
  font-weight: 700;
  color: var(--ink);
  white-space: nowrap;
}

.buff-slot.compact-card .buff-slot-head strong {
  font-size: 13px;
}

.buff-count-badge {
  display: inline-flex;
  align-items: center;
  min-height: 22px;
  padding: 0 8px;
  border-radius: var(--control-radius);
  background: var(--element-anemo-light);
  color: var(--element-anemo-deep);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--element-anemo-primary) 35%, transparent);
  font-size: var(--font-body);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.buff-slot.compact-card .buff-count-badge {
  min-height: 20px;
  padding: 0 6px;
  font-size: var(--font-timeline-compact);
}

.buff-icons {
  display: flex;
  align-items: center;
  flex-wrap: nowrap;
  gap: 6px;
  min-width: 0;
  max-height: 100%;
  overflow-x: auto;
  overflow-y: hidden;
}

.buff-slot.compact-card .buff-icons {
  flex-wrap: wrap;
  gap: 5px;
  overflow: visible;
}

.buff-icon {
  display: inline-grid;
  place-items: center;
  flex: none;
  width: 38px;
  height: 38px;
  border-radius: 50%;
  overflow: hidden;
  background: var(--neutral-canvas);
  border: 1px solid color-mix(in srgb, var(--line) 75%, transparent);
}

.buff-slot.compact-card .buff-icon {
  width: 28px;
  height: 28px;
}

.buff-icon[data-tone] {
  background: color-mix(in srgb, var(--tone-light) 65%, var(--neutral-canvas));
  border-color: color-mix(in srgb, var(--tone-primary) 55%, var(--line));
}

.buff-icon :deep(.game-icon) {
  pointer-events: none;
  background: transparent;
  border-radius: 50%;
}

.buff-empty-note {
  color: var(--muted);
  font-size: var(--font-timeline-compact);
  font-weight: 600;
}

.buff-slot [role="tooltip"] {
  display: none;
  position: absolute;
  top: calc(100% + 4px);
  left: 0;
  right: 0;
  z-index: 20;
  padding: 6px 14px;
  border: 1px solid color-mix(in srgb, var(--element-geo-primary) 82%, var(--neutral-line));
  border-radius: 9px;
  background: linear-gradient(180deg, var(--neutral-surface) 0%, color-mix(in srgb, var(--element-geo-light) 36%, var(--neutral-surface)) 100%);
  box-shadow: inset 0 0 0 2px color-mix(in srgb, var(--element-geo-light) 58%, transparent), 0 10px 26px color-mix(in srgb, var(--neutral-ink) 16%, transparent), 0 2px 6px color-mix(in srgb, var(--element-geo-deep) 10%, transparent);
  color: var(--ink);
  font-size: 14px;
  line-height: 1.35;
  font-weight: 500;
  text-align: left;
  pointer-events: none;
}

.buff-slot.compact-card [role="tooltip"] {
  padding: 6px 10px;
  font-size: var(--font-timeline-compact);
  max-height: 220px;
  overflow-y: auto;
}

.buff-slot [role="tooltip"]::before {
  content: '';
  position: absolute;
  inset: 4px;
  z-index: 1;
  border-radius: 5px;
  border: 1px solid color-mix(in srgb, var(--element-geo-primary) 26%, transparent);
  pointer-events: none;
}

.buff-tooltip-corners {
  position: absolute;
  inset: 2px;
  z-index: 1;
  pointer-events: none;
}

.buff-tooltip-corners i {
  position: absolute;
  width: 18px;
  height: 18px;
  background: var(--element-geo-primary);
  mask: url('../../../../../assets/ui/ornaments/celtic-tooltip-corner.svg') center / contain no-repeat;
  opacity: 0.85;
}

.buff-tooltip-corners .top-left { top: 0; left: 0; }
.buff-tooltip-corners .top-right {
  top: 0;
  right: 0;
  transform: rotate(90deg);
}
.buff-tooltip-corners .bottom-right {
  bottom: 0;
  right: 0;
  transform: rotate(180deg);
}
.buff-tooltip-corners .bottom-left {
  bottom: 0;
  left: 0;
  transform: rotate(270deg);
}

.buff-slot:focus-visible [role="tooltip"],
.buff-slot.readonly-slot:hover [role="tooltip"] {
  display: grid;
  gap: 4px;
}

.buff-tip,
.buff-readout {
  position: relative;
  z-index: 2;
  display: block;
  overflow-wrap: anywhere;
}

@media (max-width: 600px) {
  .buff-slot.filled-slot:not(.compact-card) { padding: 6px 8px; gap: 4px; }
  .buff-slot:not(.compact-card) .buff-icon { width: 32px; height: 32px; }
  .buff-slot:not(.compact-card) .buff-icon :deep(.game-icon) { transform: scale(0.86); transform-origin: center; }
}
</style>
