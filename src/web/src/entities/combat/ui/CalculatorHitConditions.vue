<script setup lang="ts">
import type {
  CalculatorAbsorbedElementSpec,
  CalculatorMainPageEventField,
  CalculatorPersonalInfusionSpec,
  CalculatorRadianceSpec,
} from '@leyline/engine';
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
import {
  formatCompactFactLabel,
  inputNames,
  radianceLabels,
  reactionNames,
  stellarStages,
} from '..';
import { buffEnumLabel, realElementLabel } from '../../../shared/lib/workbench-labels';
import GameIcon from '../../../shared/game/GameIcon.vue';
import UiNumberStepper from '../../../shared/ui/UiNumberStepper.vue';
import SingleSelectPicker from '../../../shared/workbench/SingleSelectPicker.vue';
import UiField from '../../../shared/ui/UiField.vue';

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

function inputLabelMeta(id: string) {
  return formatCompactFactLabel({
    key: id,
    preferredLabel: inputNames[id],
    metaLabel: props.queryFacts?.[id]?.label,
  });
}

function extraFieldLabelMeta(field: CalculatorMainPageEventField) {
  return formatCompactFactLabel({
    key: field.key,
    metaLabel: field.label ?? props.queryFacts?.[field.key]?.label,
  });
}

function extraFieldEnumOptions(field: CalculatorMainPageEventField) {
  if (field.type.kind !== 'enum') return [];
  return field.type.values.map(val => ({ id: val, name: buffEnumLabel(val) }));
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
  <div v-if="visible" class="ui-section-stack calculator-conditions" role="group" aria-label="本击设定">
    <div class="calculator-fields">
      <div v-if="hasSelectedChoice && !standalone && reactionChoices.length > 1" class="ui-field condition-field">
        <span class="ui-truncate condition-label">反应</span>
        <SingleSelectPicker
          label="反应"
          :model-value="reactionType"
          :options="reactionOptions"
          :disabled="disabled"
          @update:model-value="emit('update:reactionType', $event)"
        />
      </div>

      <div v-if="standalone?.family === 'swirl'" class="ui-field condition-field">
        <span class="ui-truncate condition-label">扩散元素</span>
        <SingleSelectPicker
          label="扩散元素"
          :model-value="standalone.element"
          :options="swirlOptions"
          image-kind="elements"
          :disabled="disabled"
          @update:model-value="emit('set-reaction-element', $event)"
        />
      </div>

      <div v-if="standalone?.family === 'stellar-swirl'" class="ui-field condition-field">
        <span class="ui-truncate condition-label">星扩散伤害段</span>
        <SingleSelectPicker
          label="星扩散伤害段"
          :model-value="stellarStage?.id ?? ''"
          :options="stellarStageOptions"
          :empty-label="`文件记录的系数：${standalone.coefficient ?? '未指定'}`"
          :disabled="disabled"
          @update:model-value="emit('set-stellar-stage', $event)"
        />
      </div>

      <div v-if="hasCoordinatedDealer && actors?.length" class="ui-field condition-field">
        <span class="ui-truncate condition-label">当前站场角色</span>
        <SingleSelectPicker
          label="当前站场角色"
          :model-value="coordinatedDealerId"
          :options="coordinatedDealerOptions"
          :disabled="disabled"
          @update:model-value="emit('set-coordinated-dealer', $event)"
        />
      </div>

      <div v-if="infusionChoices.length" class="ui-field condition-field">
        <span class="ui-truncate condition-label">队伍附魔</span>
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

      <div v-if="personalInfusionSpec" class="ui-field condition-field">
        <span class="ui-truncate condition-label">自身附魔</span>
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

      <div v-if="absorbedElementSpec" class="ui-field condition-field">
        <span class="ui-truncate condition-label">转化元素</span>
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

      <div v-if="radianceSpec" class="ui-field condition-field">
        <span class="ui-truncate condition-label">星辉状态</span>
        <SingleSelectPicker
          label="星辉状态"
          :model-value="radianceMode"
          :options="radianceOptions"
          :disabled="disabled"
          @update:model-value="emit('update:radianceMode', $event)"
        />
      </div>

      <template v-for="input in hitInputs" :key="input.id">
        <div v-if="input.id === 'counterCharge'" class="ui-field condition-field">
          <span class="ui-truncate condition-label" :title="inputLabelMeta(input.id).tooltip">{{ inputLabelMeta(input.id).label }}</span>
          <SingleSelectPicker
            :label="inputLabelMeta(input.id).label"
            :model-value="String(inputNumericValue(input))"
            :options="counterChargeOptions"
            :disabled="disabled"
            @update:model-value="emit('set-input', input.id, Number($event))"
          />
        </div>
        <UiField
          v-else
          :for-id="`${idPrefix}-input-${input.id}`"
          :label="inputLabelMeta(input.id).label"
          :label-title="inputLabelMeta(input.id).tooltip"
          class="condition-field"
        >
          <UiNumberStepper
            :input-id="`${idPrefix}-input-${input.id}`"
            :label="inputLabelMeta(input.id).label"
            :model-value="inputNumericValue(input)"
            :minimum="input.min"
            :maximum="talentInputMaximum(input, constellation)"
            :step="numericStep(input.min, talentInputMaximum(input, constellation), input.integer)"
            :allow-decimal="!input.integer"
            :disabled="disabled"
            @update:model-value="emit('set-input', input.id, $event)"
          />
        </UiField>
      </template>

      <template v-for="field in extraEventFields" :key="field.key">
        <div v-if="field.type.kind === 'enum'" class="ui-field condition-field">
          <span class="ui-truncate condition-label" :title="extraFieldLabelMeta(field).tooltip">{{ extraFieldLabelMeta(field).label }}</span>
          <SingleSelectPicker
            :label="extraFieldLabelMeta(field).label"
            :model-value="String(eventFactValue(field.key) ?? field.type.values[0])"
            :options="extraFieldEnumOptions(field)"
            :disabled="disabled"
            @update:model-value="emit('set-extra-event-field', field.key, $event)"
          />
        </div>
        <UiField
          v-else
          :for-id="`${idPrefix}-extra-${field.key}`"
          :label="extraFieldLabelMeta(field).label"
          :label-title="extraFieldLabelMeta(field).tooltip"
          class="condition-field"
        >
          <UiNumberStepper
            :input-id="`${idPrefix}-extra-${field.key}`"
            :label="extraFieldLabelMeta(field).label"
            :model-value="extraFieldNumericValue(field)"
            :minimum="field.min ?? 0"
            :maximum="field.max"
            :step="numericStep(field.min ?? 0, field.max, field.integer)"
            :allow-decimal="!field.integer"
            :disabled="disabled"
            @update:model-value="emit('set-extra-event-field', field.key, $event)"
          />
        </UiField>
      </template>
    </div>
  </div>
</template>
