<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import {
  partyInfusionFact,
  talentInputMaximum,
  type EvaluationResult,
  type Project,
} from '@leyline/schema';
import {
  buildTimelineDamageChoices,
  type TimelineDamageDiagnosis,
  type TimelineRecordEdit,
} from '../../domain/timeline';
import { damageNumber, formatCritical, formatExpected } from '../../domain/calculator';
import { realPartsLabels } from '../../domain/shared/workbench-labels';
import CalculatorBuffSummaryCard from '../calculator/CalculatorBuffSummaryCard.vue';
import CalculatorDamageCard from '../calculator/CalculatorDamageCard.vue';
import CalculatorHitConditions from '../calculator/CalculatorHitConditions.vue';
import FormulaDrilldown from '../calculator/FormulaDrilldown.vue';

const props = defineProps<{
  project: Project;
  selected: Project['timeline'][number];
  selectedResult?: EvaluationResult['points'][number];
  diagnosis: TimelineDamageDiagnosis;
  reactionValue?: string;
  locked?: boolean;
}>();

const emit = defineEmits<{
  edit: [edit: TimelineRecordEdit];
  'open-buffs': [];
}>();

const selectedFactorIds = ref<string[]>([]);
watch(() => props.selected.id, () => {
  selectedFactorIds.value = [];
});

const hasHitConditions = computed(() => {
  const diag = props.diagnosis;
  if (!props.selected.damage || !diag) return false;
  return Boolean(
    diag.reactionChoices.length > 1
    || (diag.partyInfusionSpec?.options.length ?? 0) > 0
    || diag.personalInfusionSpec
    || diag.absorbedElementSpec
    || diag.radianceSpec
    || diag.hitInputs.length > 0
    || diag.extraEventFields.length > 0,
  );
});

function submit(edit: TimelineRecordEdit) {
  if (!props.locked) emit('edit', edit);
}

function changeReaction(value: string) {
  if (value === 'none') {
    submit({ field: 'reaction', value: 'none' });
    return;
  }
  const matched = props.diagnosis.reactionChoices.find(reaction => reaction === value && reaction !== 'none');
  if (matched && matched !== 'none') {
    submit({ field: 'reaction', value: { type: matched, trigger: 'record-owner' } });
  }
}

function handleConditionInput(id: string, rawValue: number) {
  const input = props.diagnosis.hitInputs.find(item => item.id === id);
  if (!input || !Number.isFinite(rawValue)) return;
  const max = talentInputMaximum(input, props.diagnosis.constellation);
  let value = Math.max(input.min, Math.min(max, rawValue));
  if (input.integer || input.type.unit === 'count') value = Math.round(value);
  submit({ field: 'hitFact', subject: { kind: 'event' }, key: id, value: { kind: 'quantity', unit: input.type.unit, value } });
}

function handleExtraEventField(key: string, rawValue: string | number) {
  const field = props.diagnosis.extraEventFields.find(item => item.key === key);
  if (!field) return;
  if (field.type.kind === 'enum') {
    submit({ field: 'hitFact', subject: { kind: 'event' }, key, value: { kind: 'enum', value: String(rawValue) } });
    return;
  }
  if (field.type.kind === 'quantity') {
    const num = Number(rawValue);
    if (!Number.isFinite(num)) return;
    let value = num;
    if (field.integer || field.type.unit === 'count') value = Math.round(value);
    if (field.min !== undefined) value = Math.max(field.min, value);
    if (field.max !== undefined) value = Math.min(field.max, value);
    submit({ field: 'hitFact', subject: { kind: 'event' }, key, value: { kind: 'quantity', unit: field.type.unit, value } });
  }
}

const matchedHitChoice = computed(() => {
  if (!props.selected.damage) return undefined;
  const target = props.selected.damage.hit;
  const bundle = buildTimelineDamageChoices(props.project, props.selected.actor);
  return bundle.all.find(choice =>
    choice.ref.hitId === target.hitId
    && choice.ref.definition.id === target.definition.id
    && choice.ref.definition.namespace === target.definition.namespace,
  );
});

const critMode = computed(() => props.selected.damage?.crit ?? 'expected');

const formattedCriticalDamage = computed(() => {
  const val = props.diagnosis.criticalDamage;
  if (val === null || val === undefined || !Number.isFinite(val)) {
    return props.selectedResult ? '待确认' : '—';
  }
  return formatCritical(val);
});

const formattedExpectedDamage = computed(() => {
  const val = props.diagnosis.expectedDamage;
  if (val === null || val === undefined || !Number.isFinite(val)) {
    return props.selectedResult ? '待确认' : '—';
  }
  return formatExpected(val);
});

const exactCriticalTitle = computed(() => {
  const val = props.diagnosis.criticalDamage;
  return val != null && Number.isFinite(val) ? `精确值：${damageNumber(val)}` : undefined;
});

const exactExpectedTitle = computed(() => {
  const val = props.diagnosis.expectedDamage;
  return val != null && Number.isFinite(val) ? `精确值：${damageNumber(val)}` : undefined;
});

const formatNumber = (value: number | null | undefined) =>
  value === null || value === undefined || !Number.isFinite(value)
    ? '待确认'
    : value.toLocaleString('zh-CN', { useGrouping: false, maximumFractionDigits: 4 });
</script>

<template>
  <div class="damage-hero-band">
    <div class="damage-hero-top-row" :class="{ 'single-col': !(matchedHitChoice || selected.reactionEvent) }">
      <div v-if="matchedHitChoice || selected.reactionEvent" class="calc-damage-card-shell">
        <CalculatorDamageCard
          v-if="matchedHitChoice"
          class="equipment-slot-card"
          data-density="compact"
          :hit="matchedHitChoice"
        />
        <CalculatorDamageCard
          v-else-if="selected.reactionEvent"
          class="equipment-slot-card"
          data-density="compact"
          :family="selected.reactionEvent.family"
          :element="selected.reactionEvent.element"
          :rules="project.reactionRules"
          :coefficient="selected.reactionEvent.coefficient"
          single-contributor
        />
      </div>
      <CalculatorBuffSummaryCard
        class="calc-buff-card-shell"
        :buff-icons="diagnosis.activeBuffIcons"
        heading="生效增益"
        empty-label="暂无生效增益"
        aria-label="查看生效增益详情"
        action-kind="detail"
        :interactive="diagnosis.activeBuffDetails.length > 0"
        hide-tooltip
        compact
        @click="emit('open-buffs')"
      />
    </div>
    <div v-if="hasHitConditions && selected.damage" class="timeline-hit-conditions">
      <CalculatorHitConditions
        :visible="hasHitConditions"
        :disabled="Boolean(locked)"
        :damage="selected.damage"
        :infusion-choices="diagnosis.partyInfusionSpec?.options ?? []"
        :personal-infusion-spec="diagnosis.personalInfusionSpec?.spec"
        :radiance-spec="diagnosis.radianceSpec?.spec"
        :absorbed-element-spec="diagnosis.absorbedElementSpec?.spec"
        :has-selected-choice="true"
        :reaction-choices="diagnosis.reactionChoices"
        :hit-inputs="diagnosis.hitInputs"
        :extra-event-fields="diagnosis.extraEventFields"
        :has-coordinated-dealer="false"
        coordinated-dealer-id=""
        :actors="project.candidate.actors"
        :constellation="diagnosis.constellation"
        :query-facts="diagnosis.queryFacts"
        :party-infusion="diagnosis.partyInfusionSpec?.value ?? 'none'"
        :personal-infusion="diagnosis.personalInfusionSpec?.value ?? false"
        :absorbed-element="diagnosis.absorbedElementSpec?.value ?? 'none'"
        :radiance-mode="diagnosis.radianceSpec?.value ?? ''"
        :reaction-type="reactionValue || 'none'"
        @update:reaction-type="changeReaction"
        @update:party-infusion="submit({ field: 'hitFact', subject: { kind: 'event' }, key: partyInfusionFact, value: { kind: 'enum', value: $event } })"
        @update:personal-infusion="diagnosis.personalInfusionSpec && submit({ field: 'hitFact', subject: { kind: 'actor', id: selected.actor }, key: diagnosis.personalInfusionSpec.key, value: { kind: 'boolean', value: $event } })"
        @update:absorbed-element="submit({ field: 'hitFact', subject: { kind: 'event' }, key: 'absorbedElement', value: { kind: 'enum', value: $event } })"
        @update:radiance-mode="submit({ field: 'hitFact', subject: { kind: 'actor', id: selected.actor }, key: 'radiance', value: { kind: 'enum', value: $event } })"
        @set-input="handleConditionInput"
        @set-extra-event-field="handleExtraEventField"
      />
    </div>
    <div class="damage-totals">
      <div class="damage-total-cell critical-total" :class="{ 'inspector-damage': critMode === 'critical' }">
        <span>暴击伤害值</span>
        <strong :title="exactCriticalTitle">{{ formattedCriticalDamage }}</strong>
      </div>
      <div class="damage-total-cell expected-total" :class="{ 'inspector-damage': critMode !== 'critical' }">
        <span>期望伤害值</span>
        <strong :title="exactExpectedTitle">{{ formattedExpectedDamage }}</strong>
      </div>
    </div>
    <div v-if="diagnosis.formulaTree" class="inspector-formula-wrap">
      <FormulaDrilldown :node="diagnosis.formulaTree" v-model:selected-ids="selectedFactorIds" show-header compact />
    </div>
    <div v-else-if="selectedResult?.real" class="axis-kv-grid">
      <div v-if="selectedResult.real.baseDamage != null" class="axis-kv-line">
        <span>技能基数</span>
        <strong>{{ formatNumber(selectedResult.real.baseDamage) }}</strong>
      </div>
      <div v-if="selectedResult.real.baseDamageBonus != null && selectedResult.real.baseDamageBonus !== 0" class="axis-kv-line">
        <span>附加基础</span>
        <strong>{{ formatNumber(selectedResult.real.baseDamageBonus) }}</strong>
      </div>
      <div v-for="(value, key) in selectedResult.real.parts" :key="key" class="axis-kv-line">
        <span>{{ realPartsLabels[key] }}</span>
        <strong>{{ formatNumber(value) }}</strong>
      </div>
    </div>
  </div>

  <div
    v-if="selectedResult?.value == null && diagnosis.blockingErrors.length"
    class="missing-panel"
    role="region"
    aria-label="计算阻断"
  >
    <span class="axis-block-label missing-title">
      无法计算（{{ diagnosis.blockingErrors.length }}）
    </span>
    <ul class="blocking-error-list">
      <li v-for="message in diagnosis.blockingErrors" :key="message">{{ message }}</li>
    </ul>
  </div>
</template>

<style scoped>
.damage-hero-band {
  display: grid;
  gap: 8px;
  min-width: 0;
}

.damage-hero-top-row {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  align-items: stretch;
  min-width: 0;
}

.damage-hero-top-row.single-col {
  grid-template-columns: minmax(0, 1fr);
}

.calc-damage-card-shell {
  min-width: 0;
  display: grid;
  align-items: stretch;
}

.calc-damage-card-shell :deep(.choice-card.equipment-slot-card) {
  box-sizing: border-box;
  min-height: 0;
  padding: 10px 12px;
}

.calc-damage-card-shell :deep(.details) {
  gap: 5px;
}

.calc-damage-card-shell :deep(.choice-head) {
  grid-template-columns: 40px minmax(0, 1fr);
  gap: 8px;
}

.calc-damage-card-shell :deep(.portrait) {
  width: 40px;
  height: 40px;
}

.calc-damage-card-shell :deep(.portrait > *) {
  transform: scale(0.86);
}

.calc-damage-card-shell :deep(.title),
.calc-damage-card-shell :deep(.title strong) {
  font-size: var(--font-body);
  line-height: 1.3;
}

.calc-damage-card-shell :deep(.official),
.calc-damage-card-shell :deep(.source),
.calc-damage-card-shell :deep(.meta-tag),
.calc-damage-card-shell :deep(.meta-row),
.calc-damage-card-shell :deep(.note),
.calc-damage-card-shell :deep(.value),
.calc-damage-card-shell :deep(.code),
.calc-damage-card-shell :deep(.scope-tag),
.calc-damage-card-shell :deep(.origin-tag) {
  font-size: var(--font-timeline-compact);
  line-height: 1.3;
}

.calc-damage-card-shell :deep(.code),
.calc-damage-card-shell :deep(.origin-tag) {
  min-height: 20px;
  padding: 0 6px;
}

.calc-damage-card-shell :deep(.note) {
  -webkit-line-clamp: 1;
  line-clamp: 1;
}

.calc-damage-card-shell :deep(.value) {
  -webkit-line-clamp: 1;
  line-clamp: 1;
  padding: 3px 7px;
}

.calc-buff-card-shell {
  min-width: 0;
  height: 100%;
}

.timeline-hit-conditions {
  --control-height: var(--control-height-md);
  --control-font-size: var(--font-timeline-compact);
  min-width: 0;
  position: relative;
  z-index: 4;
}

.timeline-hit-conditions :deep(.calculator-conditions) {
  padding-top: 0;
  border-top: 0;
}

.timeline-hit-conditions :deep(.calculator-fields) {
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 170px), 1fr));
  gap: 8px;
}

.timeline-hit-conditions :deep(.condition-field) {
  gap: 4px;
}

.timeline-hit-conditions :deep(.condition-label) {
  font-size: var(--font-timeline-compact);
  font-weight: 400;
}

.timeline-hit-conditions :deep(.single-select-picker[open]) {
  z-index: 25;
}

.timeline-hit-conditions :deep(.picker-trigger) {
  padding: 0 26px 0 8px;
  gap: 6px;
  font-size: var(--font-timeline-compact);
}

.timeline-hit-conditions :deep(.picker-menu) {
  min-width: 170px;
  max-height: 220px;
  z-index: 25;
}

.timeline-hit-conditions :deep(.picker-menu button) {
  height: var(--control-height-md);
  font-size: var(--font-timeline-compact);
}

.timeline-hit-conditions :deep(.number-stepper) {
  grid-template-columns: 28px minmax(36px, 1fr) 28px;
}

.timeline-hit-conditions :deep(.number-stepper button svg) {
  width: 14px;
  height: 14px;
}

@media (max-width: 480px) {
  .damage-hero-top-row {
    grid-template-columns: minmax(0, 1fr);
  }
}

.damage-totals {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  padding: 9px 12px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface);
  font-variant-numeric: tabular-nums;
}

.damage-totals > div {
  display: grid;
  gap: 2px;
  min-width: 0;
  padding-inline: 4px;
}

.damage-totals > div + div {
  padding-left: 14px;
  border-left: 1px solid var(--line);
}

.damage-total-cell strong {
  font-size: 20px;
  font-weight: 700;
  line-height: 1.15;
  overflow-wrap: anywhere;
}

.critical-total {
  color: var(--element-pyro-deep);
}

.expected-total {
  color: var(--element-anemo-deep);
}

.inspector-formula-wrap {
  min-width: 0;
  max-width: 100%;
}

.inspector-formula-wrap :deep(.formula-cascade) {
  font-size: var(--font-timeline-compact);
}

.inspector-formula-wrap :deep(.formula-card) {
  padding: 5px 8px;
  font-size: var(--font-timeline-compact);
}

.inspector-formula-wrap :deep(.card-value),
.inspector-formula-wrap :deep(.card-inline-note),
.inspector-formula-wrap :deep(.layer-title),
.inspector-formula-wrap :deep(.layer-eq),
.inspector-formula-wrap :deep(.layer-value),
.inspector-formula-wrap :deep(.layer-inline-note),
.inspector-formula-wrap :deep(.formula-op),
.inspector-formula-wrap :deep(.weight-tag),
.inspector-formula-wrap :deep(.layer-collapse),
.inspector-formula-wrap :deep(.state-pill) {
  font-size: var(--font-timeline-compact);
}

.missing-panel {
  display: grid;
  gap: 8px;
  padding: 8px 10px;
  border-radius: var(--control-radius);
  border: 1px solid var(--element-pyro-primary);
  background: color-mix(in srgb, var(--element-pyro-light) 42%, var(--surface));
  min-width: 0;
}

.missing-title {
  color: var(--element-pyro-deep);
}

.blocking-error-list {
  margin: 0;
  padding-left: 18px;
  display: grid;
  gap: 4px;
  color: var(--element-pyro-deep);
}
</style>
