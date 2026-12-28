<script setup lang="ts">
/**
 * Localized stat text or icon label with full `title`/`aria-label` disambiguating
 * percentage (`*Percent`) versus flat (`hp`/`attack`/`defense`) stats.
 *
 * `short` trims elemental/physical damage-bonus suffixes; in `iconOnly` mode,
 * elemental bonus stats (`*Bonus`) resolve to `elements` icons instead of `stats`.
 */
import { computed } from 'vue';
import type { StatKey } from '@leyline/schema';
import { accountStatLabels } from '../lib/workbench-labels';
import GameIcon from './GameIcon.vue';

const props = withDefaults(defineProps<{
  stat: StatKey;
  iconOnly?: boolean;
  size?: number;
  short?: boolean;
}>(), {
  size: 16,
});

const fullLabel = computed(() => accountStatLabels[props.stat].replace(/%$/, ''));
const label = computed(() =>
  props.short
    ? fullLabel.value.replace('元素伤害加成', '伤').replace('物理伤害加成', '物理伤')
    : fullLabel.value,
);
const description = computed(() =>
  `${fullLabel.value}${
    props.stat.endsWith('Percent')
      ? '（比例）'
      : ['hp', 'attack', 'defense'].includes(props.stat)
        ? '（固定）'
        : ''
  }`,
);
const element = computed(() =>
  ['anemo', 'geo', 'electro', 'hydro', 'pyro', 'cryo', 'dendro'].find(el => props.stat === `${el}Bonus`),
);
</script>

<template>
  <span class="stat-label" :data-stat="stat" :title="description" :aria-label="description">
    <GameIcon v-if="iconOnly" :kind="element ? 'elements' : 'stats'" :id="element ?? stat" :size="size" />
    <span v-else>{{ label }}</span>
  </span>
</template>
