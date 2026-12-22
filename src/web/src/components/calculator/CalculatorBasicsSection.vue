<script setup lang="ts">
import type { Build, CalculationBundle, CharacterDefinition, Project, ProjectReaction, StatKey } from '@leyline/schema';
import type { AccountArtifact, AccountCharacter, AccountSlot } from '../../domain/account/account';
import type { EffectiveRollBasis } from '../../domain/account/effective-roll-basis';
import type { CalculatorHitChoice } from '../../domain/calculator';
import CalculatorBuffSummaryCard, { type CalculatorBuffIconSummary } from './CalculatorBuffSummaryCard.vue';
import CalculatorDamageCard from './CalculatorDamageCard.vue';
import CharacterConfigurationCard from '../account/characters/CharacterConfigurationCard.vue';
import DisclosureHeading from '../ui/DisclosureHeading.vue';
import SlotPlaceholder from '../ui/SlotPlaceholder.vue';
import TeamCard from '../account/characters/TeamCard.vue';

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
    <header class="result-heading">
      <DisclosureHeading title="基础信息" title-id="calculator-basics-title" controls="calculator-basics-body" :expanded="expanded" @toggle="emit('toggle-expanded')" />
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

<style scoped>
.calculator-basics {
  display: grid;
  grid-template-columns: minmax(0,1fr);
  min-width: 0;
  gap: 12px;
}
.calculator-basics-body {
  display: grid;
  grid-template-columns: minmax(0,1fr);
  min-width: 0;
  gap: 12px;
}
.result-heading {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  justify-content: space-between;
}
.result-heading > :deep(.disclosure-heading):only-child { flex:1; }
.calculator-selections {
  display: grid;
  grid-auto-rows: 140px;
  grid-template-columns: repeat(2,minmax(0,1fr));
  gap: 8px;
}
.calculator-selections > * { box-sizing:border-box; min-height:0; }
.selection-tile {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  min-width: 0;
  width: 100%;
}
.calculator-team:disabled { opacity:1; }
.selection-tile strong {
  display: block;
  overflow-wrap: anywhere;
  font-size: var(--font-control);
}
.selection-tile small {
  font-size: var(--font-body);
  color: var(--muted);
  font-weight: 400;
}
.damage-slot[data-empty=false] {
  display: grid;
  grid-template-rows: minmax(0,1fr);
  align-items: stretch;
  padding: 0;
  border: 0 solid transparent;
  border-radius: 10px;
  background: transparent;
  --button-hover-border: transparent;
}
.damage-slot :deep(.choice-card.equipment-slot-card) {
  box-sizing: border-box;
  min-height: 0;
  padding: 12px;
}
.damage-slot :deep(.title) { -webkit-line-clamp:1; line-clamp:1; }
.damage-slot :deep(.value) { -webkit-line-clamp:1; line-clamp:1; }
.damage-slot:enabled:is(:active,:focus-visible) :deep(.choice-card) { border-top-color:var(--element-hydro-primary); }
@media (any-hover:hover) {
  .damage-slot:enabled:hover :deep(.choice-card) { border-top-color:var(--element-hydro-primary); }
}
.damage-slot:focus-visible { outline:2px solid var(--focus); outline-offset:2px; }
button.calculator-team {
  container-type: inline-size;
  grid-template-columns: minmax(0,1fr) auto;
  align-content: center;
  gap: 4px;
  --portrait-limit: var(--team-portrait-size);
}
.calculator-team :deep(strong) {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.calculator-team :deep(.team-row-members) { grid-row:2; grid-column:1/-1; flex-wrap:nowrap; gap:4px;
  --team-portrait-size:min(var(--portrait-limit),calc((100cqi + 4px) / var(--member-count) - 4px)); }
.calculator-team :deep(.team-row-trailing) { grid-row:1; grid-column:2; }
@container (max-width:240px) {
  .calculator-selections :deep(.configuration-title) {
    display: grid;
    grid-template-columns: minmax(0,1fr);
    gap: 1px;
  }
}
@container calculator (max-width:800px) {
  .calculator-selections :deep(.configuration-body > .effective-roll-summary.inline.readonly.stacked) { display:none; }
}
@media(max-width:600px) {
  .calculator-selections { grid-auto-rows:114px; }
  .damage-slot :deep(.choice-card.equipment-slot-card) { padding:6px 8px; }
  .damage-slot :deep(.details) { gap:4px; }
  .damage-slot :deep(.choice-head) { grid-template-columns:36px minmax(0,1fr); gap:8px; }
  .damage-slot :deep(.portrait) { width:36px; height:36px; }
  .damage-slot :deep(.portrait > *) { transform:scale(.82); }
  .damage-slot :deep(.code),
  .damage-slot :deep(.origin-tag) {
    min-height: 20px;
    padding: 0 5px;
    font-size: 14px;
  }
  .damage-slot :deep(.source),
  .damage-slot :deep(.meta-tag) { font-size:14px; line-height:1.2; }
  .damage-slot :deep(.title) { font-size:15px; line-height:1.25; }
  .damage-slot :deep(.note) {
    -webkit-line-clamp: 1;
    line-clamp: 1;
    line-height: 1.25;
  }
  .damage-slot :deep(.value) {
    padding: 2px 6px;
    font-size: 14px;
    line-height: 1.25;
  }
}
</style>
