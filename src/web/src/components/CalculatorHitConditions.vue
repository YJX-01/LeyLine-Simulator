<script setup lang="ts">
import { computed } from 'vue';
import { stellarSwirlCoefficients } from '@leyline/game-data';
import { subjectFacts, talentInputMaximum, transformativeElements, type CharacterDefinition, type DamageRequest, type PartyInfusionElement, type ProjectReaction, type Talent, type findBuildHit } from '@leyline/schema';
import { absorbedElements } from '@leyline/schema/hit-bindings';
import { buffFactNames } from '../domain/calculator/buffs/labels';
import type { CalculatorPersonalInfusionSpec, CalculatorRadianceSpec } from '../domain/calculator/conditions';
import { reactionNames } from '../domain/calculator/factors';
import { inputNames, radianceLabels, stellarStages } from '../domain/calculator/presentation';
import { realElementLabel } from '../domain/shared/workbench-labels';

const props = defineProps<{
  visible: boolean;
  disabled: boolean;
  damage: DamageRequest;
  selectedHit?: NonNullable<ReturnType<typeof findBuildHit>>['hit'];
  infusionChoices: [PartyInfusionElement, string[]][];
  personalInfusionSpec?: CalculatorPersonalInfusionSpec;
  radianceSpec?: CalculatorRadianceSpec;
  standalone?: ProjectReaction;
  stellarStage?: (typeof stellarStages)[number];
  hasSelectedChoice: boolean;
  reactionChoices: readonly (keyof typeof reactionNames)[];
  hitInputs: NonNullable<Talent['inputs']>;
  constellation: number;
  queryFacts?: CharacterDefinition['metadata']['facts'];
  partyInfusion: string;
  personalInfusion: boolean;
  absorbedElement: string;
  radianceMode: string;
  reactionType: string;
}>();

const emit = defineEmits<{
  'update:partyInfusion': [value: string];
  'update:personalInfusion': [value: boolean];
  'update:absorbedElement': [value: string];
  'update:radianceMode': [value: string];
  'update:reactionType': [value: string];
  'set-hit-ordinal': [event: Event];
  'set-reaction-element': [event: Event];
  'set-stellar-stage': [event: Event];
  'set-input': [id: string, event: Event, recalculate: boolean];
}>();

const partyInfusionModel = computed({
  get: () => props.partyInfusion,
  set: (value: string) => emit('update:partyInfusion', value),
});

const personalInfusionModel = computed({
  get: () => props.personalInfusion,
  set: (value: boolean) => emit('update:personalInfusion', value),
});

const absorbedElementModel = computed({
  get: () => props.absorbedElement,
  set: (value: string) => emit('update:absorbedElement', value),
});

const radianceModeModel = computed({
  get: () => props.radianceMode,
  set: (value: string) => emit('update:radianceMode', value),
});

const reactionTypeModel = computed({
  get: () => props.reactionType,
  set: (value: string) => emit('update:reactionType', value),
});
</script>

<template>
  <section v-if="visible" class="library-section calculator-conditions"><h3>命中条件</h3>
    <fieldset :disabled="disabled"><div class="calculator-fields">
      <label v-if="selectedHit?.selection?.repetitions">本次命中序号<select :value="damage.hitOrdinal ?? ''" @change="emit('set-hit-ordinal', $event)">
        <option value="">未指定</option><option v-for="ordinal in selectedHit.selection.repetitions" :key="ordinal" :value="ordinal">第{{ ordinal }}击</option>
      </select></label>
      <label v-if="infusionChoices.length">本击队伍附魔<select v-model="partyInfusionModel"><option value="none">无</option><option v-for="[element, sources] in infusionChoices" :key="element" :value="element">{{ realElementLabel(element) }}元素（{{ sources.join('、') }}）</option></select></label>
      <label v-if="personalInfusionSpec">自身附魔<select v-model="personalInfusionModel"><option :value="false">无</option><option :value="true">{{ realElementLabel(personalInfusionSpec.element) }}元素</option></select></label>
      <label v-if="selectedHit?.elementBy === 'absorbedElement'">转化元素<select v-model="absorbedElementModel"><option value="none">无</option><option v-for="element in absorbedElements" :key="element" :value="element">{{ realElementLabel(element) }}</option></select></label>
      <label v-if="radianceSpec">星辉状态<select v-model="radianceModeModel"><option v-for="mode in radianceSpec.validOptions" :key="mode" :value="mode">{{ radianceLabels[mode] ?? mode }}</option></select></label>
      <label v-if="standalone?.family === 'swirl'">扩散元素<select :value="standalone.element" @change="emit('set-reaction-element', $event)"><option v-for="element in transformativeElements.swirl" :key="element" :value="element">{{ realElementLabel(element) }}</option></select></label>
      <label v-if="standalone?.family === 'stellar-swirl'">星扩散伤害段<select :value="stellarStage?.id ?? ''" :disabled="disabled" @change="emit('set-stellar-stage', $event)">
        <option v-if="!stellarStage" value="" disabled>文件记录的系数：{{ standalone.coefficient ?? '未指定' }}</option>
        <option v-for="stage in stellarStages" :key="stage.id" :value="stage.id">{{ stage.name }} × {{ stellarSwirlCoefficients[stage.id] }}</option>
      </select></label>
      <label v-if="hasSelectedChoice && !standalone && reactionChoices.length > 1">反应<select v-model="reactionTypeModel"><option v-for="reaction in reactionChoices" :key="reaction" :value="reaction">{{ reactionNames[reaction] }}</option></select></label>
      <label v-for="input in hitInputs" :key="input.id">{{ inputNames[input.id] ?? queryFacts?.[input.id]?.label ?? buffFactNames[input.id] ?? input.id }}
        <select v-if="input.id === 'counterCharge'" :value="subjectFacts(damage.facts, { kind: 'event' })?.[input.id]?.value?.value ?? ''" @change="emit('set-input', input.id, $event, true)"><option :value="0">0 / 无反击加成</option><option :value="1">1 / 一档反击</option><option :value="2">2 / 满档／完美反击</option></select>
        <input v-else type="number" :min="input.min" :max="talentInputMaximum(input, constellation)" :step="input.integer ? 1 : 'any'" :value="subjectFacts(damage.facts, { kind: 'event' })?.[input.id]?.value?.value ?? ''" @input="($event.target as HTMLInputElement).value && emit('set-input', input.id, $event, false)" @change="emit('set-input', input.id, $event, true)">
      </label>
    </div></fieldset>
  </section>
</template>

<style scoped>
.calculator-conditions { display:grid; grid-template-columns:minmax(0,1fr); min-width:0; gap:12px; }
.calculator-conditions h3 { margin:0; font-size:var(--font-control); }
.calculator-fields { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,170px),1fr)); gap:12px; }
label,input,select,fieldset { min-width:0; box-sizing:border-box; }
fieldset { border:0; padding:0; margin:0; }
</style>
