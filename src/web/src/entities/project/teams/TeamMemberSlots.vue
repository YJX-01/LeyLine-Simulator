<script setup lang="ts">
import type { Build, StatKey } from '@leyline/schema';
import type { AccountArtifact, AccountSlot } from '../../account/model/account';
import { buildRollBasis, type EffectiveRollBasis } from '../../account/model/artifacts';
import CharacterConfigurationCard from '../../account/characters/CharacterConfigurationCard.vue';
import LibraryNavIcon from '../../account/library/LibraryNavIcon.vue';
import SlotPlaceholder from '../../../shared/game/SlotPlaceholder.vue';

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
  <ol class="ui-plain-list team-slots" :aria-label="ariaLabel" role="list">
    <li v-for="(slot, index) in slots" :key="index" :data-slot="index + 1" data-testid="team-slot" class="team-slot">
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
