<script setup lang="ts">
import { computed } from 'vue';
import { isTransformative, type CalculationBundle, type ProjectReaction, type SceneDefinition } from '@leyline/schema';
import { damageGroupNames, type CalculatorHitChoice } from '../../domain/calculator';
import { hitChoiceTone, reactionTone, type CardTone } from '../../domain/calculator';
import { damageFamilyLabel, sceneHitLabel } from '../../domain/shared/workbench-labels';
import CalculatorChoiceCard from './CalculatorChoiceCard.vue';
import CalculatorReactionIcon from './CalculatorReactionIcon.vue';
import GameIcon from '../ui/GameIcon.vue';
import '../../styles/domain-calculator.css';

const props = defineProps<{ hit?: CalculatorHitChoice; scene?: SceneDefinition; family?: ProjectReaction['family'];
  element?: ProjectReaction['element']; rules?: CalculationBundle; coefficient?: number | null; singleContributor?: boolean }>();
const reactionRate = computed(() => {
  if (props.coefficient != null) return props.coefficient;
  const base = props.rules?.attributes.find(attr => attr.identity.id === 'attribute.reaction.' + props.family + '.coefficient')?.base;
  return base?.kind === 'constant' && base.value.kind === 'quantity' ? base.value.value : undefined;
});
const tone = computed<CardTone>(() => {
  if (props.hit) return hitChoiceTone(props.hit);
  if (props.family) return reactionTone(props.family, props.element);
  if (props.scene) return 'geo';
  return 'neutral';
});
const hitSourceLabel = computed(() => {
  const hit = props.hit;
  if (!hit) return undefined;
  if (hit.icon.kind === 'weapons') return '武器';
  if (hit.icon.kind === 'artifacts') return '圣遗物';
  return damageGroupNames[hit.group] ?? hit.source;
});
</script>
<template>
  <CalculatorChoiceCard v-if="hit" :code="hit.code" :code-tone="tone" :portrait-tone="tone"
    :portrait-title="hit.icon.title"
    :source="hitSourceLabel"
    :name="hit.name" :alias="hit.alias" :note="hit.note" :note-tone="tone"
    :value="hit.scaling ?? '倍率随命中条件计算'" :value-tone="tone">
    <template #icon><GameIcon :kind="hit.icon.kind" :id="hit.icon.id" :size="38">
      <template #fallback><GameIcon kind="stats" id="attack" :size="30" /></template>
    </GameIcon></template>
  </CalculatorChoiceCard>
  <CalculatorChoiceCard v-else-if="family" :name="damageFamilyLabel(family)"
    :origin-tag="isTransformative(family) ? '剧变' : '反应'"
    :origin-tone="tone" :portrait-tone="tone"
    :source="isTransformative(family) ? '剧变反应' : '反应伤害'"
    :note="!isTransformative(family) && singleContributor ? '按所选队员的贡献计算' : '按触发角色等级与精通结算'"
    :note-tone="tone"
    :value="reactionRate != null ? '等级系数 × ' + reactionRate : undefined"
    :value-tone="tone">
    <template #icon><CalculatorReactionIcon :family="family" :element="element" /></template>
  </CalculatorChoiceCard>
  <CalculatorChoiceCard v-else-if="scene" :name="sceneHitLabel(scene)" origin-tag="场景" :origin-tone="tone" :portrait-tone="tone"
    source="场景冲击" :note="scene.hits?.[0]?.trigger" :note-tone="tone"
    :value="scene.hits?.[0] ? '等级系数 × ' + scene.hits[0].multiplier : undefined"
    :value-tone="tone">
    <template #icon><GameIcon kind="buffs" id="crystal-link-crashdamage" :size="38" monochrome>
      <template #fallback><GameIcon kind="stats" id="attack" :size="30" /></template>
    </GameIcon></template>
  </CalculatorChoiceCard>
</template>
