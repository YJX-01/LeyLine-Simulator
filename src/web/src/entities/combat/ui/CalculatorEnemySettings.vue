<script setup lang="ts">
import { ref, useId } from 'vue';
import { elements, type Element, type Enemy } from '@leyline/schema';
import { realElementLabel } from '../../../shared/lib/workbench-labels';
import DisclosureHeading from '../../../shared/ui/DisclosureHeading.vue';
import GameIcon from '../../../shared/ui/GameIcon.vue';
import '../../../shared/styles/domain-calculator.css';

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
  <section class="library-section monster calc-enemy-settings" :aria-labelledby="`${idPrefix}-title`">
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
            data-testid="enemy-resistance-entry"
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
