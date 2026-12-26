<script setup lang="ts">
import { computed, ref } from 'vue';
import '../../../styles/domain-account.css';
import type { AttributePanel, Build, Element, StatKey } from '@leyline/schema';
import { accountStatLabels } from '../../../domain/shared/workbench-labels';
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
        class="ui-plain-list stats-list"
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
