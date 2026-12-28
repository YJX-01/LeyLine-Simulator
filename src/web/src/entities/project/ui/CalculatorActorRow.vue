<script setup lang="ts">
import type { Project, StatKey } from '@leyline/schema';
import type { AccountArtifact, AccountCharacter, AccountSlot } from '../../account/model/account';
import type { EffectiveRollBasis } from '../../account/model/artifacts';
import CharacterConfigurationCard from '../../account/characters/CharacterConfigurationCard.vue';
import TeamCard from '../teams/TeamCard.vue';
import SlotPlaceholder from '../../../shared/game/SlotPlaceholder.vue';

withDefaults(defineProps<{
  selectedTeam?: { id: string; name: string };
  teamProject?: Project;
  teamClass?: string;
  character?: AccountCharacter;
  configurationName?: string;
  entries: { slot: AccountSlot; item?: AccountArtifact }[];
  basis: EffectiveRollBasis;
  effectiveStats: readonly StatKey[];
  disabled?: boolean;
}>(), {
  teamClass: 'calculator-team',
  disabled: false,
});

const emit = defineEmits<{
  'pick-team': [];
  'open-character-details': [];
  'open-characters': [];
}>();
</script>

<template>
  <TeamCard
    v-if="selectedTeam && teamProject"
    class="equipment-slot-card"
    :class="teamClass"
    data-density="compact"
    action="replace"
    :name="selectedTeam.name"
    :members="teamProject.candidate.actors"
    :title="selectedTeam.name"
    :style="{ '--member-count': teamProject.candidate.actors.length || 1 }"
    aria-label="选择队伍"
    aria-haspopup="dialog"
    :disabled="disabled"
    @click="emit('pick-team')"
  />
  <button
    v-else
    type="button"
    class="selection-tile primary-slot equipment-slot-card"
    data-density="compact"
    data-empty="true"
    data-card-action="select"
    aria-haspopup="dialog"
    :disabled="disabled"
    @click="emit('pick-team')"
  >
    <SlotPlaceholder label="选择队伍" />
  </button>

  <CharacterConfigurationCard
    v-if="character?.build"
    class="slot-configuration equipment-slot-card"
    data-density="compact"
    compact
    truncate-name
    :character-name="character.name"
    :configuration-name="configurationName"
    :build="character.build"
    :entries="entries"
    :basis="basis"
    :effective-stats="effectiveStats"
    :open-label="`查看${character.name}详情`"
    :replace-label="disabled ? undefined : `更换${character.name}`"
    @open="emit('open-character-details')"
    @replace="emit('open-characters')"
  />
  <button
    v-else
    type="button"
    class="selection-tile primary-slot equipment-slot-card"
    data-density="compact"
    data-empty="true"
    data-card-action="select"
    aria-haspopup="dialog"
    :disabled="disabled"
    @click="emit('open-characters')"
  >
    <SlotPlaceholder label="选择角色" />
  </button>
</template>
