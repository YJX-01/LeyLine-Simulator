<script setup lang="ts">
import type { AccountArtifact } from '../model/account';
import GameIcon from '../../../shared/game/GameIcon.vue';
import StatLabel from '../../../shared/game/StatLabel.vue';
import CornerBadge from '../../../shared/game/CornerBadge.vue';
import FavoriteMark from '../library/FavoriteMark.vue';

withDefaults(defineProps<{
  item: AccountArtifact;
  size?: number;
  main?: boolean;
  favorite?: number;
  transparentBadges?: boolean;
}>(), {
  size: 112,
  favorite: 0,
});
</script>

<template>
  <div
    class="artifact-art"
    :class="{ 'transparent-badges': transparentBadges }"
    :data-rarity="item.real?.rarity"
    :style="{ width: `${size}px`, height: `${size}px` }"
    :aria-label="item.alias ?? item.name"
  >
    <GameIcon
      kind="artifacts"
      :id="item.mona?.setIdentityPending || !item.real ? undefined : `${item.real.setId}-${item.slot}`"
      :size="size"
    />
    <StatLabel
      v-if="main && item.real"
      class="portrait-main compact-main"
      :stat="item.real.mainStat"
      icon-only
      :size="20"
    />
    <span
      v-if="favorite"
      class="artifact-favorite-mark"
      :aria-label="`${favorite}级收藏`"
    >
      <FavoriteMark :level="favorite" />
    </span>
    <CornerBadge class="artifact-level">{{ item.real?.level ?? 0 }}</CornerBadge>
    <CornerBadge
      v-if="item.inventoryId === null"
      class="unstored-badge"
      title="未入库：保留装备内容，不占用库存实物"
    >未入库</CornerBadge>
    <slot />
  </div>
</template>
