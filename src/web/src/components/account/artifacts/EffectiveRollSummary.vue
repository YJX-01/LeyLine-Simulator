<script setup lang="ts">
import { computed } from 'vue';
import type { StatKey } from '@leyline/schema';
import '../../../styles/domain-account.css';
import type { AccountArtifact } from '../../../domain/account/account';
import { effectiveRollBreakdown } from '../../../domain/account/character-loadout-name';
import type { EffectiveRollBasis } from '../../../domain/account/effective-roll-basis';
import GameIcon from '../../ui/GameIcon.vue';

const props = defineProps<{
  items: AccountArtifact[];
  selectedStats: readonly StatKey[];
  selectable?: boolean;
  inline?: boolean;
  stacked?: boolean;
  basis?: EffectiveRollBasis;
}>();
const emit = defineEmits<{ toggle: [stat: StatKey] }>();

const rows = computed(() =>
  effectiveRollBreakdown(props.items, props.basis).sort((a, b) =>
    props.selectable
      ? 0
      : Number(b.members.some(stat => props.selectedStats.includes(stat)))
        - Number(a.members.some(stat => props.selectedStats.includes(stat))),
  ),
);
</script>

<template>
  <dl
    class="effective-roll-summary"
    :class="{ readonly: !selectable, inline: inline && !selectable, stacked }"
    aria-label="各属性平均词条数"
  >
    <div
      v-for="row in rows"
      :key="row.stat"
      :data-roll-stat="row.stat"
      :class="{ effective: row.members.some(stat => selectedStats.includes(stat)) }"
    >
      <dt>
        <button
          v-if="selectable"
          type="button"
          :aria-label="`有效词条${row.label}`"
          :aria-pressed="row.members.some(stat => selectedStats.includes(stat))"
          @click="emit('toggle', row.stat)"
        >
          <GameIcon kind="stats" :id="row.icon" :size="18" />{{ row.label }}
        </button>
        <template v-else>
          <GameIcon kind="stats" :id="row.icon" :size="18" />{{ row.label }}
        </template>
      </dt>
      <dd>{{ row.value === undefined ? '?' : row.value.toFixed(1) }}<span v-if="!inline || selectable"> 条</span></dd>
    </div>
  </dl>
</template>
