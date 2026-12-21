<script setup lang="ts">
import { computed, ref } from 'vue';
import type { AttributePanel, Build, Element, StatKey } from '@leyline/schema';
import { accountStatLabels } from '../../../domain/account/account-real';
import { formatExactStatValue, formatGameStat } from '../../../domain/account/account-presentation';
import type { CalculatorBuff } from '../../../domain/calculator/buffs';
import type { FormulaNode } from '../../../domain/shared/formula-tree';
import { buildStatBreakdown } from '../../../domain/calculator/panel';
import FormulaDrilldown from '../../calculator/FormulaDrilldown.vue';
import GameIcon from '../../ui/GameIcon.vue';

const props = defineProps<{
  title?: string;
  element: Element;
  stats: Partial<Record<StatKey, number | null>>;
  message?: string;
  panel?: AttributePanel;
  build?: Build;
  buffs?: readonly CalculatorBuff[];
  buildsByActorId?: ReadonlyMap<string, Build>;
  compact?: boolean;
}>();

const iconSize = computed(() => (props.compact ? 16 : 20));

const damageStat = computed(() => `${props.element}Bonus` as const);
const columns = computed<readonly (readonly StatKey[])[]>(() => [
  ['hp', 'attack', 'defense', 'elementalMastery'],
  ['critRate', 'critDamage', 'energyRecharge', damageStat.value],
]);

const canExpand = computed(() => Boolean(props.panel || props.build));
const openStats = ref<Set<StatKey>>(new Set());

function toggleStat(stat: StatKey) {
  if (!canExpand.value) return;
  const next = new Set(openStats.value);
  if (next.has(stat)) next.delete(stat);
  else next.add(stat);
  openStats.value = next;
}

function exactStatTooltip(stat: StatKey, value: number | null | undefined): string | undefined {
  if (value == null || !Number.isFinite(value)) return undefined;
  const exact = formatExactStatValue(stat, value);
  const compact = formatGameStat(stat, value);
  return exact !== compact ? `精确值：${exact}` : undefined;
}

const breakdowns = computed(() => {
  const map = new Map<StatKey, FormulaNode>();
  if (!canExpand.value) return map;
  for (const stat of openStats.value) {
    map.set(stat, buildStatBreakdown({
      stat,
      panel: props.panel,
      build: props.build,
      buffs: props.buffs,
      buildsByActorId: props.buildsByActorId,
      totalOverride: props.stats[stat],
    }));
  }
  return map;
});
</script>

<template>
  <section class="character-stats">
    <h3 v-if="title">{{ title }}</h3>
    <p v-if="message">{{ message }}</p>
    <div class="stats-columns">
      <ul
        v-for="(column, index) in columns"
        :key="index"
        class="stats-list"
        :data-column="index === 0 ? 'left' : 'right'"
      >
        <li
          v-for="stat in column"
          :key="stat"
          class="stat-item"
          :class="{ 'is-open': canExpand && openStats.has(stat) }"
        >
          <button
            v-if="canExpand"
            type="button"
            class="stat-row is-expandable"
            :aria-expanded="openStats.has(stat)"
            @click="toggleStat(stat)"
          >
            <span class="stat-name" :data-stat="stat">
              <GameIcon v-if="stat === damageStat && element !== 'physical'" kind="elements" :id="element" :size="iconSize" />
              <GameIcon v-else kind="stats" :id="stat" :size="iconSize" />
              <span>{{ accountStatLabels[stat] }}</span>
            </span>
            <span class="stat-right">
              <strong class="stat-value" :data-stat-value="stat" :title="exactStatTooltip(stat, stats[stat])">{{ formatGameStat(stat, stats[stat]) }}</strong>
              <svg class="stat-chevron" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
                <path d="m4 6 4 4 4-4" />
              </svg>
            </span>
          </button>
          <div v-else class="stat-row">
            <span class="stat-name" :data-stat="stat">
              <GameIcon v-if="stat === damageStat && element !== 'physical'" kind="elements" :id="element" :size="iconSize" />
              <GameIcon v-else kind="stats" :id="stat" :size="iconSize" />
              <span>{{ accountStatLabels[stat] }}</span>
            </span>
            <strong class="stat-value" :data-stat-value="stat" :title="exactStatTooltip(stat, stats[stat])">{{ formatGameStat(stat, stats[stat]) }}</strong>
          </div>
          <div v-if="canExpand && openStats.has(stat) && breakdowns.get(stat)" class="stat-breakdown">
            <FormulaDrilldown :node="breakdowns.get(stat)!" compact />
          </div>
        </li>
      </ul>
    </div>
  </section>
</template>

<style scoped>
.character-stats {
  margin-block: 20px;
}

h3 {
  font-size: var(--font-body);
}

p {
  font-size: var(--font-body);
  margin-bottom: 12px;
}

.stats-columns {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 24px;
}

.stats-list {
  display: grid;
  align-content: start;
  margin: 0;
  padding: 0;
  list-style: none;
}

.stat-item {
  min-width: 0;
  border-bottom: 1px solid var(--line);
}

.stat-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  width: 100%;
  min-width: 0;
  padding: 10px 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--ink);
  font-size: var(--font-control);
  text-align: left;
}

.stat-row.is-expandable {
  cursor: pointer;
  padding-inline: 4px;
  transition: background-color 140ms ease;
}

.stat-row.is-expandable:hover {
  background: var(--surface-subtle);
}

.stat-row.is-expandable:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 2px;
}

.stat-name {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.stat-right {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-inline-start: auto;
  flex: none;
}

.stat-value {
  text-align: right;
  font-size: 18px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.stat-chevron {
  width: 16px;
  height: 16px;
  color: var(--muted);
  transition: transform 140ms ease;
}

.stat-item.is-open .stat-chevron {
  transform: rotate(180deg);
}

.stat-breakdown {
  padding: 8px 4px 12px;
}

@media (max-width: 500px) {
  .stats-columns {
    grid-template-columns: 1fr;
    gap: 10px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .stat-row.is-expandable,
  .stat-chevron {
    transition: none;
  }
}
</style>
