<script setup lang="ts">
import CalculatorChoiceCard from '../../entities/combat/ui/CalculatorChoiceCard.vue';
import GameIcon from '../../shared/game/GameIcon.vue';
import UiBadge from '../../shared/ui/UiBadge.vue';
import type { UiTone } from '../../shared/ui/ui-types';
import type { CompendiumBuffItem } from './compendium-model';

defineProps<{
  buffs: readonly CompendiumBuffItem[];
}>();

function extraTagTone(tag: string): UiTone {
  if (tag === '探索') return 'info';
  if (tag.startsWith('含 ')) return 'warning';
  return 'neutral';
}
</script>

<template>
  <div class="compendium-buff-grid">
    <div v-for="buff in buffs" :key="buff.id" class="compendium-buff-card">
      <CalculatorChoiceCard
        :name="buff.name"
        :alias="buff.alias"
        :code="buff.code"
        :origin-tag="buff.originTag"
        :origin-tone="buff.originTone"
        :portrait-tone="buff.originTone"
        :scope-tag="buff.scopeTag"
        :scope-tone="buff.scopeTone"
        :meta-tag="buff.metaTag"
        :note="buff.note"
        :note-tone="buff.valueTone"
        :value="buff.value"
        :value-tone="buff.valueTone"
      >
        <template #icon>
          <GameIcon
            :kind="buff.icon.kind"
            :id="buff.icon.id"
            :monochrome="buff.icon.kind === 'constellations' || buff.icon.kind === 'buffs'"
            :size="buff.icon.kind === 'elements' ? 28 : 38"
          >
            <template #fallback><GameIcon kind="stats" id="elementalMastery" :size="30" /></template>
          </GameIcon>
        </template>
        <template v-if="buff.extraTags.length" #trailing>
          <UiBadge
            v-for="tag in buff.extraTags"
            :key="tag"
            :tone="extraTagTone(tag)"
            variant="outline"
            size="sm"
          >{{ tag }}</UiBadge>
        </template>
      </CalculatorChoiceCard>
    </div>
  </div>
</template>
