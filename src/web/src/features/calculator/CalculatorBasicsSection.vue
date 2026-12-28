<script setup lang="ts">
import type { CalculationBundle, CharacterDefinition, Project, ProjectReaction, StatKey } from '@leyline/schema';
import type { AccountArtifact, AccountCharacter, AccountSlot } from '../../entities/account/model/account';
import type { EffectiveRollBasis } from '../../entities/account/model/artifacts';
import type { CalculatorHitChoice } from '../../entities/combat';
import type { CalculatorBuffIconSummary } from '../../entities/combat/ui/CalculatorBuffSummaryCard.vue';
import CalculatorHitBuffRow from '../../entities/combat/ui/CalculatorHitBuffRow.vue';
import CalculatorActorRow from '../../entities/project/ui/CalculatorActorRow.vue';
import UiDisclosureHeading from '../../shared/ui/UiDisclosureHeading.vue';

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
        <CalculatorActorRow
          :selected-team="selectedTeam"
          :team-project="teamProject"
          :character="character"
          :configuration-name="configurationName"
          :entries="entries"
          :basis="basis"
          :effective-stats="effectiveStats"
          :disabled="disabled"
          @pick-team="emit('pick-team')"
          @open-character-details="emit('open-character-details')"
          @open-characters="emit('open-characters')"
        />
        <CalculatorHitBuffRow
          :hit="selectedChoice"
          :family="standalone?.family"
          :element="standalone?.element"
          :coefficient="standalone?.coefficient"
          :rules="reactionRules"
          :single-contributor="editableStandaloneCrit"
          :damage-hit-id="damageHitId"
          :damage-disabled="!queryCharacter || disabled"
          :buff-icons="buffIcons"
          :buff-disabled="!queryCharacter || disabled"
          @pick-damage="emit('pick-damage')"
          @pick-buff="emit('pick-buff')"
        />
      </div>
      <slot name="conditions" />
    </div>
  </section>
</template>
