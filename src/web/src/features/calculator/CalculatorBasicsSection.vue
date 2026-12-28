<script setup lang="ts">
import type { Build, CalculationBundle, CharacterDefinition, Project, ProjectReaction, StatKey } from '@leyline/schema';
import type { AccountArtifact, AccountCharacter, AccountSlot } from '../../entities/account/model/account';
import type { EffectiveRollBasis } from '../../entities/account/model/artifacts';
import type { CalculatorHitChoice } from '../../entities/combat';
import CalculatorBuffSummaryCard, { type CalculatorBuffIconSummary } from '../../entities/combat/ui/CalculatorBuffSummaryCard.vue';
import CalculatorDamageCard from '../../entities/combat/ui/CalculatorDamageCard.vue';
import CharacterConfigurationCard from '../../entities/account/characters/CharacterConfigurationCard.vue';
import UiDisclosureHeading from '../../shared/ui/UiDisclosureHeading.vue';
import SlotPlaceholder from '../../shared/game/SlotPlaceholder.vue';
import TeamCard from '../../entities/project/teams/TeamCard.vue';

export type { CalculatorBuffIconSummary };

defineProps<{
  expanded: boolean;
  disabled: boolean;
  selectedTeam?: { id: string; name: string };
  teamProject?: Project;
  character?: AccountCharacter;
  configurationName?: string;
  entries: { slot: AccountSlot; item?: AccountArtifact }[];
  basis: EffectiveRollBasis;
  effectiveStats: readonly StatKey[];
  queryCharacter?: CharacterDefinition;
  damageHitId: string;
  hasDamageCard: boolean;
  selectedChoice?: CalculatorHitChoice;
  standalone?: ProjectReaction;
  reactionRules?: CalculationBundle;
  editableStandaloneCrit: boolean;
  buffIcons: readonly CalculatorBuffIconSummary[];
}>();

const emit = defineEmits<{
  'toggle-expanded': [];
  'pick-team': [];
  'open-character-details': [];
  'open-characters': [];
  'pick-damage': [];
  'pick-buff': [];
}>();
</script>

<template>
  <section class="library-section calculator-basics" aria-labelledby="calculator-basics-title">
    <header class="ui-panel-head result-heading">
      <UiDisclosureHeading title="基础信息" title-id="calculator-basics-title" controls="calculator-basics-body" :expanded="expanded" @toggle="emit('toggle-expanded')" />
    </header>
    <div id="calculator-basics-body" v-show="expanded" class="calculator-basics-body">
      <div class="calculator-selections" aria-label="计算选择">
      <TeamCard
        v-if="selectedTeam && teamProject"
        class="calculator-team equipment-slot-card"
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
      <button v-else type="button" class="selection-tile primary-slot equipment-slot-card" data-density="compact" data-empty="true" data-card-action="select" aria-haspopup="dialog" :disabled="disabled" @click="emit('pick-team')">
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
      <button v-else type="button" class="selection-tile primary-slot equipment-slot-card" data-density="compact" data-empty="true" data-card-action="select" aria-haspopup="dialog" :disabled="disabled" @click="emit('open-characters')">
        <SlotPlaceholder label="选择角色" />
      </button>
      <button
        type="button"
        class="selection-tile damage-slot"
        data-density="compact"
        :data-empty="!hasDamageCard"
        :data-card-action="hasDamageCard ? undefined : 'select'"
        :class="{ 'equipment-slot-card': !hasDamageCard }"
        aria-label="选择伤害"
        aria-haspopup="dialog"
        :data-hit-id="damageHitId"
        :disabled="!queryCharacter || disabled"
        @click="emit('pick-damage')"
      >
        <CalculatorDamageCard
          v-if="hasDamageCard"
          class="equipment-slot-card"
          data-density="compact"
          :hit="selectedChoice"
          :family="standalone?.family"
          :element="standalone?.element"
          :coefficient="standalone?.coefficient"
          :rules="reactionRules"
          :single-contributor="editableStandaloneCrit"
        />
        <SlotPlaceholder v-else label="选择伤害" />
      </button>
      <CalculatorBuffSummaryCard
        :buff-icons="buffIcons"
        :disabled="!queryCharacter || disabled"
        @click="emit('pick-buff')"
      />
      </div>
      <slot name="conditions" />
    </div>
  </section>
</template>
