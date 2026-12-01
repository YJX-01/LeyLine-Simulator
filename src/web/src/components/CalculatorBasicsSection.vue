<script setup lang="ts">
import type { Build, CalculationBundle, CharacterDefinition, Project, ProjectReaction, StatKey } from '@leyline/schema';
import type { AccountArtifact, AccountCharacter, AccountSlot } from '../domain/account/account';
import type { EffectiveRollBasis } from '../domain/account/effective-roll-basis';
import type { CalculatorBuff } from '../domain/calculator/buffs';
import type { CalculatorHitChoice } from '../domain/calculator/hits';
import CalculatorDamageCard from './CalculatorDamageCard.vue';
import CharacterConfigurationCard from './CharacterConfigurationCard.vue';
import DisclosureHeading from './DisclosureHeading.vue';
import GameIcon from './GameIcon.vue';
import SlotPlaceholder from './SlotPlaceholder.vue';
import TeamCard from './TeamCard.vue';

export interface CalculatorBuffIconSummary {
  id: string;
  icon: CalculatorBuff['icon'];
  label: string;
  rows: readonly (readonly [string, string])[];
}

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
    <div id="calculator-basics-body" v-show="expanded" class="calculator-selections" aria-label="计算选择">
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
      <button
        type="button"
        class="selection-tile buff-slot equipment-slot-card"
        data-density="compact"
        :data-empty="!buffIcons.length"
        :class="{ 'filled-slot': buffIcons.length }"
        data-card-action="select"
        aria-label="选择增益"
        aria-haspopup="dialog"
        :aria-describedby="buffIcons.length ? 'calculator-buff-summary' : undefined"
        :disabled="!queryCharacter || disabled"
        @click="emit('pick-buff')"
      >
        <span v-if="buffIcons.length" class="buff-icons" aria-hidden="true">
          <span v-for="buff in buffIcons" :key="buff.id" class="buff-icon" :title="[buff.label, ...buff.rows.map(row => row.join(' '))].join('\n')">
            <GameIcon :kind="buff.icon.kind" :id="buff.icon.id" :monochrome="buff.icon.kind === 'constellations'" :size="36"><template #fallback><GameIcon kind="stats" id="elementalMastery" :size="28" /></template></GameIcon>
          </span>
        </span>
        <SlotPlaceholder v-if="!buffIcons.length" label="选择增益" />
        <span v-else id="calculator-buff-summary" role="tooltip">
          <span class="buff-tooltip-corners" aria-hidden="true">
            <i v-for="corner in ['top-left', 'top-right', 'bottom-right', 'bottom-left']" :key="corner" :class="corner" />
          </span>
          <span v-for="buff in buffIcons" :key="buff.id" class="buff-tip">
            {{ buff.label }}
            <span v-for="[name, value] in buff.rows" :key="name" class="buff-readout"><span>{{ name }}</span> <b>{{ value }}</b></span>
          </span>
        </span>
      </button>
    </div>
  </section>
</template>

<style scoped>
.calculator-basics { display:grid; grid-template-columns:minmax(0,1fr); min-width:0; gap:12px; }
.result-heading { display:flex; align-items:center; flex-wrap:wrap; gap:8px; justify-content:space-between; }
.result-heading > :deep(.disclosure-heading):only-child { flex:1; }
.calculator-selections { display:grid; grid-auto-rows:140px; grid-template-columns:repeat(2,minmax(0,1fr)); gap:8px; }
.calculator-selections > * { box-sizing:border-box; min-height:0; }
.selection-tile { box-sizing:border-box; display:flex; align-items:center; min-width:0; width:100%; }
.filled-slot:disabled,.calculator-team:disabled { opacity:1; }
.selection-tile strong { display:block; overflow-wrap:anywhere; font-size:var(--font-control); }
.selection-tile small { font-size:var(--font-body); color:var(--muted); font-weight:400; }
.filled-slot { justify-content:flex-start; padding:10px 16px; text-align:left; }
.damage-slot[data-empty=false] { display:grid; grid-template-rows:minmax(0,1fr); align-items:stretch; padding:0; border:0 solid transparent; border-radius:10px; background:transparent; --button-hover-border:transparent; --damage-slot-highlight:color-mix(in srgb,var(--element-hydro-primary) 14%,var(--surface-raised)); }
.damage-slot :deep(.choice-card.equipment-slot-card) { box-sizing:border-box; min-height:0; padding:12px; }
.damage-slot:enabled:is(:active,:focus-visible) :deep(.choice-card) { background:var(--damage-slot-highlight); }
@media (any-hover:hover) {
  .damage-slot:enabled:hover :deep(.choice-card) { background:var(--damage-slot-highlight); }
}
.damage-slot :deep(.value) { display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:1; line-clamp:1; overflow:hidden; }
.damage-slot:focus-visible { outline:2px solid var(--focus); outline-offset:2px; }
.buff-slot { position:relative; }
.buff-icons { display:flex; flex-wrap:wrap; gap:6px; max-height:100%; overflow-y:auto; }
.buff-icon { display:inline-flex; }
.buff-icon :deep(.game-icon) { pointer-events:none; }
.buff-slot [role=tooltip] { display:none; position:absolute; top:calc(100% + 4px); left:0; right:0; z-index:3; padding:10px 22px; border:1px solid color-mix(in srgb,var(--element-geo-primary) 82%,var(--neutral-line)); border-radius:9px; background:linear-gradient(180deg,var(--neutral-surface) 0%,color-mix(in srgb,var(--element-geo-light) 36%,var(--neutral-surface)) 100%); box-shadow:inset 0 0 0 2px color-mix(in srgb,var(--element-geo-light) 58%,transparent),0 10px 26px color-mix(in srgb,var(--neutral-ink) 16%,transparent),0 2px 6px color-mix(in srgb,var(--element-geo-deep) 10%,transparent); color:var(--ink); font-size:14px; line-height:1.5; font-weight:500; text-align:left; pointer-events:none; }
.buff-slot [role=tooltip]::before { content:''; position:absolute; inset:4px; z-index:1; border-radius:5px; border:1px solid color-mix(in srgb,var(--element-geo-primary) 26%,transparent); pointer-events:none; }
.buff-tooltip-corners { position:absolute; inset:2px; z-index:1; pointer-events:none; }
.buff-tooltip-corners i { position:absolute; width:18px; height:18px; background:var(--element-geo-primary); mask:url('../../../../assets/ui/ornaments/celtic-tooltip-corner.svg') center / contain no-repeat; opacity:.85; }
.buff-tooltip-corners .top-left { top:0; left:0; }
.buff-tooltip-corners .top-right { top:0; right:0; transform:rotate(90deg); }
.buff-tooltip-corners .bottom-right { bottom:0; right:0; transform:rotate(180deg); }
.buff-tooltip-corners .bottom-left { bottom:0; left:0; transform:rotate(270deg); }
.buff-slot:focus-visible [role=tooltip] { display:grid; gap:6px; }
.buff-tip,.buff-readout { position:relative; z-index:2; display:block; overflow-wrap:anywhere; }
button.calculator-team { container-type:inline-size; grid-template-columns:minmax(0,1fr) auto; align-content:center; gap:4px; --portrait-limit:var(--team-portrait-size); }
.calculator-team :deep(strong) { overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
.calculator-team :deep(.team-row-members) { grid-row:2; grid-column:1/-1; flex-wrap:nowrap; gap:4px;
  --team-portrait-size:min(var(--portrait-limit),calc((100cqi + 4px) / var(--member-count) - 4px)); }
.calculator-team :deep(.team-row-trailing) { grid-row:1; grid-column:2; }
@container (max-width:240px) {
  .calculator-selections :deep(.configuration-title) { display:grid; grid-template-columns:minmax(0,1fr); gap:1px; }
}
@container calculator (max-width:800px) {
  .calculator-selections :deep(.configuration-body > .effective-roll-summary.inline.readonly.stacked) { display:none; }
}
@media(max-width:600px) {
  .calculator-selections { grid-auto-rows:114px; }.filled-slot { padding:8px; gap:6px; }
  .damage-slot :deep(.choice-card.equipment-slot-card) { grid-template-columns:40px minmax(0,1fr); gap:6px; padding:6px 8px; }
  .damage-slot :deep(.portrait) { width:40px; height:40px; }
  .damage-slot :deep(.portrait > *) { transform:scale(.84); }
  .damage-slot :deep(.details) { gap:2px; }
  .damage-slot :deep(.identity) { line-height:1.15; }
  .damage-slot :deep(.code) { font-size:14px; line-height:1.2; }
  .damage-slot :deep(.source) { font-size:14px; line-height:1.2; }
  .damage-slot :deep(.title) { font-size:15px; line-height:1.25; }
  .damage-slot :deep(.note) { line-height:1.25; }
  .damage-slot :deep(.value) { font-size:14px; line-height:1.25; }
}
</style>
