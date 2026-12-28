<script setup lang="ts">
import type { StatKey } from '@leyline/schema';
import {
  accountSlotLabels,
  type AccountArtifact,
  type AccountSlot,
  type LocalAccount,
} from '../model/account';
import CardReplaceMark from '../../../shared/game/CardReplaceMark.vue';
import SlotPlaceholder from '../../../shared/game/SlotPlaceholder.vue';
import GameIcon from '../../../shared/game/GameIcon.vue';
import ArtifactSummary from './ArtifactSummary.vue';

withDefaults(defineProps<{
  density?: 'relaxed' | 'compact';
  entries: { slot: AccountSlot; item?: AccountArtifact }[];
  account?: LocalAccount;
  effectiveStats?: readonly StatKey[];
  readonly?: boolean;
  contextMenu?: boolean;
  busy?: boolean;
  wearers?: { name: string; id?: string; label?: string }[];
}>(), {
  density: 'compact',
});

const emit = defineEmits<{
  change: [slot: AccountSlot];
  inspect: [slot: AccountSlot];
  menu: [slot: AccountSlot, event: MouseEvent | KeyboardEvent];
}>();

function onContextMenu(event: MouseEvent, slot: AccountSlot, enabled?: boolean) {
  if (!enabled) return;
  event.preventDefault();
  emit('menu', slot, event);
}

function onKeyboard(event: KeyboardEvent, slot: AccountSlot, enabled?: boolean) {
  if (enabled && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) {
    event.preventDefault();
    emit('menu', slot, event);
  }
}
</script>

<template>
  <div class="equipment-grid" :class="{ compact: density === 'compact' }">
    <div class="equipment-list">
      <article
        v-for="entry in entries"
        :key="entry.slot"
        class="artifact-item-card"
        data-testid="equipment-artifact-card"
        :data-card-action="entry.item ? 'detail' : 'select'"
        :data-rarity="entry.item?.real?.rarity"
        :data-density="density"
        :data-empty="!entry.item"
        @contextmenu="onContextMenu($event, entry.slot, contextMenu && !!entry.item)"
        @keydown="onKeyboard($event, entry.slot, contextMenu && !!entry.item)"
      >
        <template v-if="entry.item">
          <button
            type="button"
            class="card-detail-target"
            :disabled="busy"
            :aria-label="`查看${accountSlotLabels[entry.slot]}详情`"
            @click="emit('inspect', entry.slot)"
          />
          <ArtifactSummary
            :item="entry.item"
            :variant="density"
            :account="account"
            :wearers="wearers"
            :effective-stats="effectiveStats"
          >
            <template v-if="!readonly" #portrait-action>
              <button
                type="button"
                class="card-replace-target"
                :aria-label="`替换${accountSlotLabels[entry.slot]}`"
                :title="`替换${accountSlotLabels[entry.slot]}`"
                :disabled="busy"
                @click="emit('change', entry.slot)"
              >
                <CardReplaceMark v-if="!busy" />
              </button>
            </template>
          </ArtifactSummary>
        </template>
        <button
          v-else
          class="empty-artifact card-action-trigger"
          :aria-label="`装备${accountSlotLabels[entry.slot]}`"
          :title="`${accountSlotLabels[entry.slot]} · 未装备`"
          :disabled="readonly || busy"
          @click="emit('change', entry.slot)"
        >
          <SlotPlaceholder>
            <GameIcon kind="artifactSlots" :id="entry.slot" :size="density === 'compact' ? 40 : 48" />
          </SlotPlaceholder>
        </button>
      </article>
    </div>
  </div>
</template>
