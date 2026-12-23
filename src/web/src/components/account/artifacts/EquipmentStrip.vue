<script setup lang="ts">
import type { Build, StatKey } from '@leyline/schema';
import { accountSlotLabels, type AccountArtifact, type AccountSlot } from '../../../domain/account/account';
import ArtifactSummary from './ArtifactSummary.vue';
import GameIcon from '../../ui/GameIcon.vue';

withDefaults(defineProps<{
  effectiveStats?: readonly StatKey[];
  entries: { slot: AccountSlot; item?: AccountArtifact }[];
  variant?: 'compact' | 'relaxed';
  mainTable?: Build['artifactMain'];
  favoriteLevels?: Readonly<Record<string, number>>;
  hideWearers?: boolean;
}>(), {
  variant: 'compact',
});
</script>

<template>
  <div class="equipment-strip" aria-label="五部位装备摘要">
    <div class="equipment-strip-items" :class="{ 'with-leading': !!$slots.leading }">
      <div v-if="$slots.leading" class="equipment-strip-leading">
        <slot name="leading" />
      </div>
      <div
        v-for="entry in entries"
        :key="entry.slot"
        class="artifact-item-card"
        data-passive
        :data-rarity="entry.item?.real?.rarity"
        :data-density="variant"
        :data-empty="!entry.item"
        :aria-label="accountSlotLabels[entry.slot]"
      >
        <ArtifactSummary
          v-if="entry.item"
          :item="entry.item"
          :variant="variant"
          :effective-stats="effectiveStats"
          :main-table="mainTable"
          :favorite="favoriteLevels ? (favoriteLevels[entry.item.id] ?? 0) : undefined"
          :hide-wearers="hideWearers"
        />
        <div
          v-else
          class="equipment-strip-empty"
          :aria-label="`${accountSlotLabels[entry.slot]}未装备`"
          :title="`${accountSlotLabels[entry.slot]} · 未装备`"
        >
          <GameIcon kind="artifactSlots" :id="entry.slot" :size="40" />
        </div>
      </div>
    </div>
  </div>
</template>
