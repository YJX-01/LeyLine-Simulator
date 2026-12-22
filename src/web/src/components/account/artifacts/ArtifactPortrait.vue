<script setup lang="ts">
import type {AccountArtifact} from '../../../domain/account/account';
import GameIcon from '../../ui/GameIcon.vue';
import StatLabel from '../../ui/StatLabel.vue';
import CornerBadge from '../../ui/CornerBadge.vue';
import FavoriteMark from '../../library/FavoriteMark.vue';
withDefaults(defineProps<{item:AccountArtifact;size?:number;main?:boolean;favorite?:number;transparentBadges?:boolean}>(),{size:112,favorite:0});
</script>
<template><div class="artifact-art" :class="{'transparent-badges':transparentBadges}" :data-rarity="item.real?.rarity" :style="{width:size+'px',height:size+'px'}" :aria-label="item.alias ?? item.name"><GameIcon kind="artifacts" :id="item.mona?.setIdentityPending || !item.real?undefined:`${item.real.setId}-${item.slot}`" :size="size" /><StatLabel v-if="main && item.real" class="portrait-main compact-main" :stat="item.real.mainStat" icon-only :size="20" /><span v-if="favorite" class="artifact-favorite-mark" :aria-label="favorite+'级收藏'"><FavoriteMark :level="favorite" /></span><CornerBadge class="artifact-level">{{ item.real?.level ?? 0 }}</CornerBadge><CornerBadge v-if="item.inventoryId===null" class="unstored-badge" title="未入库：保留装备内容，不占用库存实物">未入库</CornerBadge><slot /></div></template>
<style scoped>.artifact-art {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  flex: none;
  border-radius: 8px;
  --artifact-background: var(--surface);
  background: var(--artifact-background);
}
.artifact-art[data-rarity="5"] {
  --artifact-background: var(--rarity-5-background);
}
.artifact-art[data-rarity="4"] {
  --artifact-background: var(--rarity-4-background);
}
.artifact-art :deep(.game-icon) {
  background: transparent;
}
.portrait-main {
  position: absolute;
  left: 0;
  top: 0;
  color: var(--element-geo-deep);
  background: var(--artifact-background);
  border-radius: 4px;
}
.artifact-level {
  position: absolute;
  right: 0;
  bottom: 0;
  background: var(--artifact-background);
}
.artifact-favorite-mark {
  position: absolute;
  right: 0;
  top: 0;
}
.unstored-badge {
  position: absolute;
  left: 0;
  bottom: 0;
  color: var(--element-pyro-deep);
  background: var(--element-pyro-light);
}
.transparent-badges .portrait-main, .transparent-badges .artifact-level {
  background: transparent;
}</style>
