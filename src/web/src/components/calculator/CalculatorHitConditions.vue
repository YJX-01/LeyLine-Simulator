<script setup lang="ts">
import { computed, useId } from 'vue';
import { stellarSwirlCoefficients } from '@leyline/game-data';
import {
  subjectFacts,
  talentInputMaximum,
  transformativeElements,
  type CharacterDefinition,
  type DamageRequest,
  type PartyInfusionElement,
  type Project,
  type ProjectReaction,
  type Talent,
} from '@leyline/schema';
import { buffFactNames } from '../../domain/calculator/buffs/labels';
import type {
  CalculatorAbsorbedElementSpec,
  CalculatorMainPageEventField,
  CalculatorPersonalInfusionSpec,
  CalculatorRadianceSpec,
} from '../../domain/calculator';
import { reactionNames } from '../../domain/calculator/factors';
import { inputNames, radianceLabels, stellarStages } from '../../domain/calculator';
import { realElementLabel } from '../../domain/shared/workbench-labels';
import GameIcon from '../ui/GameIcon.vue';
import NumberStepper from '../ui/NumberStepper.vue';
import SingleSelectPicker from '../ui/SingleSelectPicker.vue';

const props = defineProps<{
  visible: boolean;
  disabled: boolean;
  damage: DamageRequest;
  infusionChoices: [PartyInfusionElement, string[]][];
  personalInfusionSpec?: CalculatorPersonalInfusionSpec;
  radianceSpec?: CalculatorRadianceSpec;
  absorbedElementSpec?: CalculatorAbsorbedElementSpec;
  standalone?: ProjectReaction;
  stellarStage?: (typeof stellarStages)[number];
  hasSelectedChoice: boolean;
  reactionChoices: readonly (keyof typeof reactionNames)[];
  hitInputs: NonNullable<Talent['inputs']>;
  resolvedInputs?: Readonly<Record<string, number>>;
  extraEventFields: readonly CalculatorMainPageEventField[];
  hasCoordinatedDealer: boolean;
  coordinatedDealerId: string;
  actors?: Project['candidate']['actors'];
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
  'set-reaction-element': [value: string];
  'set-stellar-stage': [value: string];
  'set-input': [id: string, value: number];
  'set-extra-event-field': [id: string, value: string | number];
  'set-coordinated-dealer': [value: string];
}>();

const idPrefix = useId();

const eventEnumLabels: Record<string, string> = {
  none: '无',
  skill: '元素战技',
  burst: '元素爆发',
  'stellar-conduct': '星超导',
  'stellar-swirl': '星扩散',
  'four-winds': '四风将起',
  'azure-fang': '苍噬',
};

const counterChargeOptions = [
  { id: '0', name: '0 档（无反击加成）' },
  { id: '1', name: '1 档（受击一次）' },
  { id: '2', name: '2 档（满档 / 完美反击）' },
];

const reactionOptions = computed(() =>
  props.reactionChoices.map(reaction => ({ id: reaction, name: reactionNames[reaction] })),
);

const partyInfusionOptions = computed(() => [
  { id: 'none', name: '无' },
  ...props.infusionChoices.map(([element, sources]) => ({
    id: element,
    name: `${realElementLabel(element)}元素（${sources.join('、')}）`,
    icon: element,
  })),
]);

const personalInfusionOptions = computed(() => props.personalInfusionSpec
  ? [
    { id: 'false', name: '无' },
    { id: 'true', name: `${realElementLabel(props.personalInfusionSpec.element)}元素`, icon: props.personalInfusionSpec.element },
  ]
  : []);

const absorbedOptions = computed(() => {
  if (!props.absorbedElementSpec) return [];
  const items = props.absorbedElementSpec.options.map(element => ({
    id: element,
    name: realElementLabel(element),
    icon: element,
  }));
  return props.absorbedElementSpec.allowNone ? [{ id: 'none', name: '无' }, ...items] : items;
});

const radianceOptions = computed(() =>
  (props.radianceSpec?.validOptions ?? []).map(mode => ({ id: mode, name: radianceLabels[mode] ?? mode })),
);

const swirlOptions = computed(() =>
  transformativeElements.swirl.map(element => ({ id: element, name: realElementLabel(element), icon: element })),
);

const stellarStageOptions = computed(() =>
  stellarStages.map(stage => ({ id: stage.id, name: `${stage.name} × ${stellarSwirlCoefficients[stage.id]}` })),
);

const coordinatedDealerOptions = computed(() =>
  (props.actors ?? []).map(member => ({
    id: member.id,
    name: member.build?.character.identity.name ?? member.name ?? member.id,
  })),
);

function eventFactValue(key: string) {
  const fact = subjectFacts(props.damage.facts, { kind: 'event' })?.[key];
  if (!fact) return undefined;
  if (fact.provenance === 'preset' && props.resolvedInputs?.[key] !== undefined) return undefined;
  return fact.value?.value;
}

function inputNumericValue(input: NonNullable<Talent['inputs']>[number]): number {
  const current = eventFactValue(input.id);
  if (typeof current === 'number' && Number.isFinite(current)) return current;
  const resolved = props.resolvedInputs?.[input.id];
  if (typeof resolved === 'number' && Number.isFinite(resolved)) return resolved;
  return input.min;
}

function inputLabel(id: string): string {
  return inputNames[id] ?? props.queryFacts?.[id]?.label ?? buffFactNames[id] ?? id;
}

function extraFieldLabel(field: CalculatorMainPageEventField): string {
  return field.label ?? props.queryFacts?.[field.key]?.label ?? buffFactNames[field.key] ?? field.key;
}

function extraFieldEnumOptions(field: CalculatorMainPageEventField) {
  if (field.type.kind !== 'enum') return [];
  return field.type.values.map(val => ({ id: val, name: eventEnumLabels[val] ?? val }));
}

function extraFieldNumericValue(field: CalculatorMainPageEventField): number {
  const current = eventFactValue(field.key);
  return typeof current === 'number' && Number.isFinite(current) ? current : (field.min ?? 0);
}

function numericStep(min: number, max: number | undefined, integer: boolean | undefined): number {
  if (integer) return 1;
  return max !== undefined && max - min <= 1 ? 0.1 : 1;
}
</script>

<template>
  <div v-if="visible" class="calculator-conditions" role="group" aria-label="本击设定">
    <div class="calculator-fields">
      <div v-if="hasSelectedChoice && !standalone && reactionChoices.length > 1" class="condition-field">
        <span class="condition-label">反应</span>
        <SingleSelectPicker
          label="反应"
          :model-value="reactionType"
          :options="reactionOptions"
          :disabled="disabled"
          @update:model-value="emit('update:reactionType', $event)"
        />
      </div>

      <div v-if="standalone?.family === 'swirl'" class="condition-field">
        <span class="condition-label">扩散元素</span>
        <SingleSelectPicker
          label="扩散元素"
          :model-value="standalone.element"
          :options="swirlOptions"
          image-kind="elements"
          :disabled="disabled"
          @update:model-value="emit('set-reaction-element', $event)"
        />
      </div>

      <div v-if="standalone?.family === 'stellar-swirl'" class="condition-field">
        <span class="condition-label">星扩散伤害段</span>
        <SingleSelectPicker
          label="星扩散伤害段"
          :model-value="stellarStage?.id ?? ''"
          :options="stellarStageOptions"
          :empty-label="`文件记录的系数：${standalone.coefficient ?? '未指定'}`"
          :disabled="disabled"
          @update:model-value="emit('set-stellar-stage', $event)"
        />
      </div>

      <div v-if="hasCoordinatedDealer && actors?.length" class="condition-field">
        <span class="condition-label">当前站场角色</span>
        <SingleSelectPicker
          label="当前站场角色"
          :model-value="coordinatedDealerId"
          :options="coordinatedDealerOptions"
          :disabled="disabled"
          @update:model-value="emit('set-coordinated-dealer', $event)"
        />
      </div>

      <div v-if="infusionChoices.length" class="condition-field">
        <span class="condition-label">队伍附魔</span>
        <SingleSelectPicker
          label="队伍附魔"
          :model-value="partyInfusion"
          :options="partyInfusionOptions"
          :disabled="disabled"
          @update:model-value="emit('update:partyInfusion', $event)"
        >
          <template #selected-icon="{ option }">
            <GameIcon v-if="option?.icon" kind="elements" :id="option.icon" :name="option.name" :size="20" />
          </template>
          <template #option-icon="{ option }">
            <GameIcon v-if="option.icon" kind="elements" :id="option.icon" :name="option.name" :size="20" />
          </template>
        </SingleSelectPicker>
      </div>

      <div v-if="personalInfusionSpec" class="condition-field">
        <span class="condition-label">自身附魔</span>
        <SingleSelectPicker
          label="自身附魔"
          :model-value="String(personalInfusion)"
          :options="personalInfusionOptions"
          :disabled="disabled"
          @update:model-value="emit('update:personalInfusion', $event === 'true')"
        >
          <template #selected-icon="{ option }">
            <GameIcon v-if="option?.icon" kind="elements" :id="option.icon" :name="option.name" :size="20" />
          </template>
          <template #option-icon="{ option }">
            <GameIcon v-if="option.icon" kind="elements" :id="option.icon" :name="option.name" :size="20" />
          </template>
        </SingleSelectPicker>
      </div>

      <div v-if="absorbedElementSpec" class="condition-field">
        <span class="condition-label">转化元素</span>
        <SingleSelectPicker
          label="转化元素"
          :model-value="absorbedElement"
          :options="absorbedOptions"
          :disabled="disabled"
          @update:model-value="emit('update:absorbedElement', $event)"
        >
          <template #selected-icon="{ option }">
            <GameIcon v-if="option?.icon" kind="elements" :id="option.icon" :name="option.name" :size="20" />
          </template>
          <template #option-icon="{ option }">
            <GameIcon v-if="option.icon" kind="elements" :id="option.icon" :name="option.name" :size="20" />
          </template>
        </SingleSelectPicker>
      </div>

      <div v-if="radianceSpec" class="condition-field">
        <span class="condition-label">星辉状态</span>
        <SingleSelectPicker
          label="星辉状态"
          :model-value="radianceMode"
          :options="radianceOptions"
          :disabled="disabled"
          @update:model-value="emit('update:radianceMode', $event)"
        />
      </div>

      <div v-for="input in hitInputs" :key="input.id" class="condition-field">
        <label v-if="input.id !== 'counterCharge'" class="condition-label" :for="`${idPrefix}-input-${input.id}`">{{ inputLabel(input.id) }}</label>
        <span v-else class="condition-label">{{ inputLabel(input.id) }}</span>
        <SingleSelectPicker
          v-if="input.id === 'counterCharge'"
          :label="inputLabel(input.id)"
          :model-value="String(inputNumericValue(input))"
          :options="counterChargeOptions"
          :disabled="disabled"
          @update:model-value="emit('set-input', input.id, Number($event))"
        />
        <NumberStepper
          v-else
          :input-id="`${idPrefix}-input-${input.id}`"
          :label="inputLabel(input.id)"
          :model-value="inputNumericValue(input)"
          :minimum="input.min"
          :maximum="talentInputMaximum(input, constellation)"
          :step="numericStep(input.min, talentInputMaximum(input, constellation), input.integer)"
          :allow-decimal="!input.integer"
          :disabled="disabled"
          @update:model-value="emit('set-input', input.id, $event)"
        />
      </div>

      <div v-for="field in extraEventFields" :key="field.key" class="condition-field">
        <label v-if="field.type.kind !== 'enum'" class="condition-label" :for="`${idPrefix}-extra-${field.key}`">{{ extraFieldLabel(field) }}</label>
        <span v-else class="condition-label">{{ extraFieldLabel(field) }}</span>
        <SingleSelectPicker
          v-if="field.type.kind === 'enum'"
          :label="extraFieldLabel(field)"
          :model-value="String(eventFactValue(field.key) ?? field.type.values[0])"
          :options="extraFieldEnumOptions(field)"
          :disabled="disabled"
          @update:model-value="emit('set-extra-event-field', field.key, $event)"
        />
        <NumberStepper
          v-else
          :input-id="`${idPrefix}-extra-${field.key}`"
          :label="extraFieldLabel(field)"
          :model-value="extraFieldNumericValue(field)"
          :minimum="field.min ?? 0"
          :maximum="field.max"
          :step="numericStep(field.min ?? 0, field.max, field.integer)"
          :allow-decimal="!field.integer"
          :disabled="disabled"
          @update:model-value="emit('set-extra-event-field', field.key, $event)"
        />
      </div>
    </div>
  </div>
</template>

<style scoped>
.calculator-conditions { display:grid; grid-template-columns:minmax(0,1fr); min-width:0; padding-top:12px; border-top:1px solid var(--line); }
.calculator-fields { display:grid; grid-template-columns:repeat(auto-fill,minmax(min(100%,210px),1fr)); gap:10px 12px; align-items:end; }
.condition-field { display:grid; gap:6px; min-width:0; }
.condition-label { font-size:var(--font-body); font-weight:700; color:var(--muted); line-height:1.3; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
</style>
