<script setup lang="ts">
import { ref, useId } from 'vue';
import { elements, type Element, type Enemy } from '@leyline/schema';
import { realElementLabel } from '../../domain/shared/workbench-labels';
import DisclosureHeading from '../ui/DisclosureHeading.vue';
import GameIcon from '../ui/GameIcon.vue';

const props = withDefaults(defineProps<{
  enemy: Enemy;
  element?: Element | null;
  disabled?: boolean;
  defaultExpanded?: boolean;
}>(), {
  defaultExpanded: true,
});
const emit = defineEmits<{ change: [Enemy] }>();
const idPrefix = useId();
const expanded = ref(props.defaultExpanded);
const resistanceOrder: readonly Element[] = ['anemo', 'geo', 'electro', 'dendro', 'hydro', 'pyro', 'cryo', 'physical'];
const percent = (ratio: number) => Number((ratio * 100).toPrecision(15));
type EnemyField = Element | 'level' | 'defenseReduction' | 'defenseIgnore';
function activeColor(res: Element) {
  return res === 'physical' ? 'var(--element-geo-primary)' : `var(--element-${res}-primary)`;
}
function activeDeep(res: Element) {
  return res === 'physical' ? 'var(--element-geo-deep)' : `var(--element-${res}-deep)`;
}
function edit(key: EnemyField, event: Event) {
  const input = event.target as HTMLInputElement;
  const resistance = elements.find(element => element === key);
  const level = key === 'level';
  if (!Number.isFinite(input.valueAsNumber)) {
    const previous = key === 'level' || key === 'defenseReduction' || key === 'defenseIgnore'
      ? props.enemy[key] : props.enemy.resistances[key];
    input.value = String(level ? previous : percent(previous));
    return;
  }
  const value = Math.min(Number(input.max), Math.max(Number(input.min), level ? Math.round(input.valueAsNumber) : input.valueAsNumber));
  input.value = String(value);
  if (resistance) emit('change', { ...props.enemy, resistances: { ...props.enemy.resistances, [resistance]: value / 100 } });
  else emit('change', { ...props.enemy, [key]: level ? value : value / 100 });
}
</script>
<template>
  <section class="library-section monster" :aria-labelledby="`${idPrefix}-title`">
    <DisclosureHeading title="怪物属性" :title-id="`${idPrefix}-title`" :controls="`${idPrefix}-body`" :expanded="expanded" @toggle="expanded = !expanded" />
    <fieldset :id="`${idPrefix}-body`" v-show="expanded" :disabled="disabled">
      <div class="monster-groups">
        <div class="monster-grid">
          <label class="stat-entry">
            <span class="stat-key">
              <svg class="level-icon" viewBox="0 0 24 24" aria-hidden="true">
                <circle cx="12" cy="12" r="7.5" />
                <path d="M12 2.5v3.5M12 18v3.5M2.5 12h3.5M18 12h3.5" />
                <circle cx="12" cy="12" r="2.2" fill="currentColor" stroke="none" />
              </svg>
              <span class="stat-name">怪物等级</span>
            </span>
            <span class="stat-value">
              <input name="enemy-level" aria-label="怪物等级" type="number" min="1" max="200" step="1" :value="enemy.level" @change="edit('level', $event)">
            </span>
          </label>
          <label class="stat-entry">
            <span class="stat-key">
              <GameIcon kind="stats" id="defense" :size="20" />
              <span class="stat-name">减防</span>
            </span>
            <span class="stat-value">
              <input name="defense-reduction" aria-label="减防（%）" type="number" min="0" max="100" step="any" :value="percent(enemy.defenseReduction)" @change="edit('defenseReduction', $event)">
              <span class="stat-unit" aria-hidden="true">%</span>
            </span>
          </label>
          <label class="stat-entry">
            <span class="stat-key">
              <GameIcon kind="stats" id="defensePercent" :size="20" />
              <span class="stat-name">无视防御</span>
            </span>
            <span class="stat-value">
              <input name="defense-ignore" aria-label="无视防御（%）" type="number" min="0" max="100" step="any" :value="percent(enemy.defenseIgnore)" @change="edit('defenseIgnore', $event)">
              <span class="stat-unit" aria-hidden="true">%</span>
            </span>
          </label>
        </div>
        <div class="monster-grid">
          <label v-for="res in resistanceOrder" :key="res" class="stat-entry"
            :data-active="element === res || undefined"
            :style="element === res ? { '--active-color': activeColor(res), '--active-deep': activeDeep(res) } : undefined">
            <span class="stat-key">
              <GameIcon v-if="res !== 'physical'" kind="elements" :id="res" :size="20" />
              <GameIcon v-else kind="stats" id="physicalDamage" :size="20" />
              <span class="stat-name">{{ realElementLabel(res) }}抗性</span>
            </span>
            <span class="stat-value">
              <input :name="'resistance-' + res" :aria-label="`${realElementLabel(res)}基础抗性（%）`" type="number" min="-1000" max="1000" step="any"
                :value="percent(enemy.resistances[res])" @change="edit(res, $event)">
              <span class="stat-unit" aria-hidden="true">%</span>
            </span>
          </label>
        </div>
      </div>
    </fieldset>
  </section>
</template>
<style scoped>
.monster {
  display: grid;
  gap: 12px;
  min-width: 0;
}
fieldset {
  min-width: 0;
  border: 0;
  padding: 0;
  margin: 0;
}
.monster-groups {
  container-type: inline-size;
  display: grid;
  gap: 6px;
  min-width: 0;
}
.monster-grid {
  display: grid;
  grid-template-columns: repeat(4,minmax(0,1fr));
  gap: 4px 24px;
}
.monster label.stat-entry {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
  padding: 8px 0;
  border-bottom: 1px solid var(--line);
  font-size: var(--font-control);
  font-weight: 400;
  color: var(--ink);
  cursor: text;
}
.stat-key {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.stat-name {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.level-icon {
  width: 20px;
  height: 20px;
  flex-shrink: 0;
  color: var(--muted);
  fill: none;
  stroke: currentColor;
  stroke-width: 1.7;
  stroke-linecap: round;
}
.stat-value {
  display: inline-flex;
  align-items: baseline;
  justify-content: flex-end;
  gap: 1px;
  flex-shrink: 0;
}
.monster label.stat-entry input {
  box-sizing: border-box;
  width: 6ch;
  min-width: 50px;
  max-width: 74px;
  height: var(--control-height-md);
  min-height: var(--control-height-md);
  padding: 0 2px 0 4px;
  border: 1px solid transparent;
  border-radius: 5px;
  background: transparent;
  color: var(--ink);
  text-align: right;
  font-size: 18px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}
.monster label.stat-entry input::-webkit-outer-spin-button,
.monster label.stat-entry input::-webkit-inner-spin-button { -webkit-appearance:none; margin:0; }
.monster label.stat-entry input[type=number] { -moz-appearance:textfield; }
.stat-unit {
  font-size: 16px;
  font-weight: 700;
  color: var(--ink);
}
.monster label.stat-entry[data-active='true'] { border-bottom-color:var(--active-color); box-shadow:inset 0 -1px 0 var(--active-color); }
.monster label.stat-entry[data-active='true'] .stat-name,
.monster label.stat-entry[data-active='true'] input,
.monster label.stat-entry[data-active='true'] .stat-unit { font-weight:700; color:var(--active-deep); }
fieldset:not(:disabled) label.stat-entry:hover input { background:var(--surface-subtle); border-color:var(--line); }
fieldset:not(:disabled) label.stat-entry:focus-within { border-bottom-color:var(--focus); box-shadow:inset 0 -1px 0 var(--focus); }
fieldset:not(:disabled) label.stat-entry input:focus { background:var(--surface-raised); border-color:var(--focus); }
fieldset:disabled label.stat-entry { opacity:.68; cursor:default; }
@container (max-width:780px) {
  .monster-grid { grid-template-columns:repeat(2,minmax(0,1fr)); gap:4px 18px; }
}
@container (max-width:440px) {
  .monster-grid { grid-template-columns:minmax(0,1fr); gap:2px; }
}
</style>
