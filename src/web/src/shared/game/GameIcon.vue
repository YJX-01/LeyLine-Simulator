<script lang="ts">
/**
 * Module-scoped virtual icon index loaders for `GameIcon`.
 * Splits detail icons (`skills`, `constellations`, `buffs`) into a separate lazy
 * chunk so pages displaying only portraits, items, or stats avoid fetching them.
 */
type Icon = { file: string; name: string; element?: string; revision?: string; rarity?: number };
type IconIndex = Record<string, Record<string, Icon>>;
let library: Promise<IconIndex> | undefined;
let detailLibrary: Promise<IconIndex> | undefined;

function loadIcons(kind: string) {
  if (['skills', 'constellations', 'buffs'].includes(kind)) {
    detailLibrary ??= import('virtual:leyline-display/game-detail-icon-index').then(module => module.default);
    return detailLibrary;
  }
  library ??= import('virtual:leyline-display/game-icon-index').then(module => module.default);
  return library;
}
</script>

<script setup lang="ts">
/**
 * Renders game icons resolved from virtual asset manifests with revision cache-busting.
 *
 * Resolution fallbacks: `artifacts` checks `${id}-flower` then `${id}-circlet`;
 * `characters` falls back to matching `name`. Missing or failed images render a
 * fallback glyph slot. `stats`, `artifactSlots`, `skills`, and `monochrome` also
 * layer a CSS mask (`.stat-glyph`) so icons can inherit foreground color.
 *
 * Overlay size thresholds:
 * - element badge (characters only): shown when `size >= 28`
 * - `CornerBadge` (rank & level): switches to mini mode when `size <= 48`
 * - `CardReplaceMark` (`replaceable`): adds `.small` when `size <= 36`
 */
import { computed, ref, shallowRef, watch } from 'vue';
import CardReplaceMark from './CardReplaceMark.vue';
import CornerBadge from './CornerBadge.vue';

const props = withDefaults(defineProps<{
  kind:
    | 'characters'
    | 'weapons'
    | 'artifacts'
    | 'artifactSlots'
    | 'elements'
    | 'skills'
    | 'constellations'
    | 'buffs'
    | 'stats';
  id?: string;
  name?: string;
  size?: number;
  constellation?: number;
  refinement?: number;
  rarity?: number;
  level?: number;
  monochrome?: boolean;
  replaceable?: boolean;
}>(), {
  size: 48,
});

const icons = shallowRef<IconIndex>();
const failed = ref(false);

const entry = computed(() => {
  const group = icons.value?.[props.kind];
  if (!group) return undefined;
  if (props.id && group[props.id]) return group[props.id];
  if (props.kind === 'artifacts' && props.id) {
    return group[`${props.id}-flower`] ?? group[`${props.id}-circlet`];
  }
  return props.kind === 'characters' && props.name
    ? Object.values(group).find(icon => icon.name === props.name)
    : undefined;
});

const source = computed(() =>
  entry.value ? `${import.meta.env.BASE_URL}${entry.value.file}?v=${entry.value.revision ?? '1'}` : undefined,
);

const elementSource = computed(() => {
  const icon = entry.value?.element ? icons.value?.elements[entry.value.element] : undefined;
  return icon ? `${import.meta.env.BASE_URL}${icon.file}?v=${icon.revision ?? '1'}` : undefined;
});

const rank = computed(() =>
  props.kind === 'characters' ? props.constellation : props.kind === 'weapons' ? props.refinement : undefined,
);

const rarityValue = computed(() => props.rarity ?? entry.value?.rarity);
const fallbackGlyph = computed(() =>
  props.kind === 'characters' ? (props.name?.slice(0, 1) ?? '人') : props.kind === 'weapons' ? '⚔' : '◇',
);
const useMaskGlyph = computed(() =>
  (props.kind === 'stats' || props.kind === 'artifactSlots' || props.kind === 'skills' || props.monochrome)
  && Boolean(source.value)
  && !failed.value,
);

watch(source, () => {
  failed.value = false;
});

watch(
  () => props.kind,
  async kind => {
    try {
      const loaded = await loadIcons(kind);
      if (props.kind === kind) icons.value = loaded;
    } catch {
      /* Keep the fallback if an offline asset is missing. */
    }
  },
  { immediate: true },
);
</script>

<template>
  <span
    class="game-icon"
    data-testid="game-icon"
    :class="[kind, { placeholder: !source || failed, monochrome }]"
    :data-rarity="rarityValue"
    :style="{
      '--game-icon-size': `${size}px`,
      '--portrait-background': `var(--rarity-${rarityValue}-background, var(--neutral-canvas))`,
      '--portrait-element': `var(--element-${entry?.element ?? 'anemo'}-primary)`,
    }"
    aria-hidden="true"
  >
    <img
      v-if="source && !failed"
      :src="source"
      :width="size"
      :height="size"
      alt=""
      loading="lazy"
      decoding="async"
      @error="failed = true"
    >
    <slot v-else name="fallback">
      <span>{{ fallbackGlyph }}</span>
    </slot>
    <span
      v-if="useMaskGlyph"
      class="stat-glyph"
      :style="{
        maskImage: `url(${source})`,
        WebkitMaskImage: `url(${source})`,
      }"
    />
    <img
      v-if="kind === 'characters' && elementSource && size >= 28"
      class="element-badge"
      :src="elementSource"
      alt=""
      loading="lazy"
    >
    <CornerBadge
      v-if="rank !== undefined && rank > 0"
      :small="size <= 48"
      class="rank-badge"
      :data-rank="rank"
      :style="{
        background: `var(--rank-${rank}-background)`,
        color: `var(--rank-${rank}-ink)`,
        borderColor: `var(--rank-${rank}-border)`,
      }"
      :title="kind === 'characters' ? `${rank} 命` : `精炼 ${rank}`"
    >{{ rank }}</CornerBadge>
    <CornerBadge
      v-if="level !== undefined && level > 0 && (kind === 'characters' || kind === 'weapons')"
      :small="size <= 48"
      class="level-badge"
      :title="`${level}级`"
    >{{ level }}</CornerBadge>
    <CardReplaceMark v-if="replaceable" :class="{ small: size <= 36 }" />
  </span>
</template>
