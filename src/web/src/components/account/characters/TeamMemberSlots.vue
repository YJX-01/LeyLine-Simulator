<script setup lang="ts">
import type { Build, StatKey } from '@leyline/schema';
import type { AccountArtifact, AccountSlot } from '../../../domain/account/account';
import { buildRollBasis, type EffectiveRollBasis } from '../../../domain/account/effective-roll-basis';
import CharacterConfigurationCard from './CharacterConfigurationCard.vue';
import LibraryNavIcon from '../../library/LibraryNavIcon.vue';
import SlotPlaceholder from '../../ui/SlotPlaceholder.vue';

export interface TeamMemberSlotItem {
  name: string;
  label?: string;
  favorite?: number;
  build?: Build;
  entries: { slot: AccountSlot; item?: AccountArtifact }[];
  basis: EffectiveRollBasis;
  stats: readonly StatKey[];
  openLabel?: string;
  replaceLabel?: string;
  current?: boolean;
}

withDefaults(defineProps<{
  slots: readonly (TeamMemberSlotItem | undefined)[];
  ariaLabel?: string;
  emptyLabelPrefix?: string;
}>(), {
  ariaLabel: '队员槽',
  emptyLabelPrefix: '选择队员',
});

const emit = defineEmits<{
  open: [index: number];
  replace: [index: number];
  add: [index: number];
  contextmenu: [event: MouseEvent, index: number];
  openKeydown: [event: KeyboardEvent, index: number];
}>();

const emptyBasis = buildRollBasis();
</script>

<template>
  <ol class="team-slots" :aria-label="ariaLabel" role="list">
    <li v-for="(slot, index) in slots" :key="index" :data-slot="index + 1" class="team-slot">
      <CharacterConfigurationCard
        v-if="slot"
        class="team-configuration equipment-slot-card"
        data-density="compact"
        compact
        truncate-name
        :character-name="slot.name"
        :configuration-name="slot.label"
        :favorite="slot.favorite"
        :build="slot.build"
        :entries="slot.entries"
        :basis="slot.basis"
        :effective-stats="slot.stats"
        :current="slot.current"
        :open-label="slot.openLabel ?? `查看${slot.name}的配置详情`"
        :replace-label="slot.replaceLabel ?? `选择${slot.name}的角色配置`"
        @open="emit('open', index)"
        @replace="emit('replace', index)"
        @contextmenu="emit('contextmenu', $event, index)"
        @open-keydown="emit('openKeydown', $event, index)"
      />
      <button
        v-else
        type="button"
        class="team-add-slot equipment-slot-card"
        data-density="compact"
        data-empty="true"
        data-card-action="select"
        @click="emit('add', index)"
      >
        <SlotPlaceholder :label="`${emptyLabelPrefix}${index + 1}`">
          <LibraryNavIcon kind="person" />
        </SlotPlaceholder>
      </button>
    </li>
    <!-- One noninteractive card sizes all rows, even when the team is empty. -->
    <li class="team-slot-size" aria-hidden="true" inert>
      <CharacterConfigurationCard
        class="team-configuration equipment-slot-card"
        data-density="compact"
        compact
        truncate-name
        character-name="角色"
        :entries="[]"
        :basis="emptyBasis"
      />
    </li>
  </ol>
</template>

<style scoped>
.team-slots {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  grid-auto-rows: 1fr;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.team-slot {
  display: grid;
  min-width: 0;
  min-height: 0;
  contain: size;
}

.team-slot[data-slot="1"],
.team-slot-size {
  grid-area: 1 / 1;
}

.team-slot-size {
  min-width: 0;
  visibility: hidden;
  pointer-events: none;
}

.team-configuration {
  align-content: start;
}

.team-configuration :deep(.configuration-top) {
  min-height: var(--control-height-md);
}

.team-configuration :deep(.configuration-title > span:first-child) {
  overflow: hidden;
  text-overflow: ellipsis;
  flex-shrink: 0;
  max-width: 100%;
}

.team-configuration :deep(.configuration-name) {
  max-width: none;
}

.team-slot .team-add-slot[data-empty] {
  min-height: 0;
}

.team-add-slot .library-nav-icon {
  width: 40px;
  height: 40px;
}

@media (max-width: 520px) {
  .team-slots {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
