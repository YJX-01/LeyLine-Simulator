<script setup lang="ts">
import type { EvaluationResult, FactSubject, Project, Value, ValueType } from '@leyline/schema';
import type { ordinaryReactions } from '@leyline/schema/hit-bindings';
import {
  stripSeparatorDot,
  type InspectorAssumptionEntry,
  type TimelineDamageDiagnosis,
  type TimelineRecordEdit,
} from '../../domain/timeline';
import { reactionNames } from '../../domain/calculator';
import type { getDamagePresentation } from '../../domain/workbench/workbench-display';
import {
  eventEnumLabels,
  realElementLabel,
  realPartsLabels,
} from '../../domain/shared/workbench-labels';
import FormulaDrilldown from '../calculator/FormulaDrilldown.vue';

type OrdinaryReaction = ReturnType<typeof ordinaryReactions>[number];

const props = defineProps<{
  selected: Project['timeline'][number];
  selectedResult?: EvaluationResult['points'][number];
  diagnosis: TimelineDamageDiagnosis;
  presentation: ReturnType<typeof getDamagePresentation>;
  reactions: readonly OrdinaryReaction[];
  reactionValue: string;
  locked?: boolean;
}>();

const emit = defineEmits<{
  edit: [edit: TimelineRecordEdit];
  'open-target': [];
}>();

const formatNumber = (value: number | null | undefined) =>
  value === null || value === undefined || !Number.isFinite(value)
    ? '待确认'
    : value.toLocaleString('zh-CN', { useGrouping: false, maximumFractionDigits: 4 });

const formatDamageNumber = (value: number | null | undefined, subtotal?: number) =>
  value == null && subtotal !== undefined ? `已知小计 ${formatNumber(subtotal)}` : formatNumber(value);

function cleanText(value: string): string {
  return stripSeparatorDot(value);
}

function submit(edit: TimelineRecordEdit) {
  if (!props.locked) emit('edit', edit);
}

function changeReaction(event: Event) {
  const value = (event.target as HTMLSelectElement).value;
  const type = props.reactions.find(reaction => reaction === value);
  submit({ field: 'reaction', value: type ? { type, trigger: 'record-owner' } : value === 'none' ? 'none' : null });
}

function changeCrit(event: Event) {
  const value = (event.target as HTMLSelectElement).value;
  submit({ field: 'crit', value: value === 'critical' || value === 'noncritical' || value === 'expected' ? value : null });
}

function handleEffectApplicationChange(instanceId: string, event: Event) {
  const raw = (event.target as HTMLSelectElement).value;
  const active = raw === 'true' ? true : raw === 'false' ? false : raw === 'null' ? null : undefined;
  submit({ field: 'effectApplication', instanceId, active });
}

function handleFactChange(subject: FactSubject, key: string, type: ValueType, event: Event) {
  const raw = (event.target as HTMLInputElement | HTMLSelectElement).value;
  if (raw === '__unset__') {
    submit({ field: 'hitFact', subject, key, value: undefined });
    return;
  }
  if (raw === '' || raw === '__null__') {
    submit({ field: 'hitFact', subject, key, value: null });
    return;
  }
  if (type.kind === 'boolean') {
    submit({ field: 'hitFact', subject, key, value: { kind: 'boolean', value: raw === 'true' } });
    return;
  }
  if (type.kind === 'enum') {
    submit({ field: 'hitFact', subject, key, value: { kind: 'enum', value: raw } });
    return;
  }
  const num = Number(raw);
  if (!Number.isFinite(num)) return;
  const isRatio = key === 'hpRatio' || key === 'targetHpRatio';
  const scaled = isRatio ? Math.max(0, Math.min(1, num / 100)) : (type.unit === 'count' || type.integer ? Math.max(0, Math.round(num)) : num);
  submit({ field: 'hitFact', subject, key, value: { kind: 'quantity', unit: type.unit, value: scaled } });
}

function factSelectValue(value: Value | null | undefined, type: ValueType): string {
  if (value === undefined) return '__unset__';
  if (value === null) return '__null__';
  if (type.kind === 'boolean' && value.kind === 'boolean') return String(value.value);
  if (type.kind === 'enum' && value.kind === 'enum') return value.value;
  return '__unset__';
}

function factNumberDisplay(value: Value | null | undefined, key: string): string {
  if (value?.kind !== 'quantity') return '';
  if (key === 'hpRatio' || key === 'targetHpRatio') return String(Math.round(value.value * 100));
  return String(value.value);
}

function applyAssumptionOverride(item: InspectorAssumptionEntry) {
  const action = item.overrideAction;
  if (!action) return;
  if (action.kind === 'open-target') {
    emit('open-target');
    return;
  }
  submit(action.edit);
}
</script>

<template>
  <!-- Section 1: Hero + Real Multiplier Breakdown (Reusing FormulaDrilldown) -->
  <div class="damage-hero-band">
    <div class="inspector-damage">
      <span>计算伤害</span>
      <strong>{{ formatDamageNumber(selectedResult?.value) }}</strong>
    </div>
    <div v-if="diagnosis.formulaTree" class="inspector-formula-wrap">
      <FormulaDrilldown :node="diagnosis.formulaTree" compact />
    </div>
    <div v-else-if="selectedResult?.real" class="parts-grid">
      <div v-if="selectedResult.real.baseDamage != null" class="field-line">
        <span>技能基数</span>
        <strong>{{ formatNumber(selectedResult.real.baseDamage) }}</strong>
      </div>
      <div v-if="selectedResult.real.baseDamageBonus != null && selectedResult.real.baseDamageBonus !== 0" class="field-line">
        <span>附加基础</span>
        <strong>{{ formatNumber(selectedResult.real.baseDamageBonus) }}</strong>
      </div>
      <div v-for="(value, key) in selectedResult.real.parts" :key="key" class="field-line">
        <span>{{ realPartsLabels[key] }}</span>
        <strong>{{ formatNumber(value) }}</strong>
      </div>
    </div>
    <div v-else-if="!selected.damage && !selected.reactionEvent" class="formula-box">
      <span>{{ cleanText(presentation.definitionLabel) }} / {{ presentation.rootLabel }}</span>
      <strong>{{ presentation.expression }}</strong>
    </div>
  </div>

  <!-- Section 2A: Structural Blocking Errors (only when damage failed to produce a number) -->
  <div
    v-if="selectedResult?.value == null && (diagnosis.blockingErrors.length || diagnosis.missingInputs.length)"
    class="missing-panel"
    role="region"
    aria-label="计算阻断与缺失前提"
  >
    <span class="block-label missing-title">
      无法计算（{{ diagnosis.blockingErrors.length + diagnosis.missingInputs.length }}）
    </span>
    <ul v-if="diagnosis.blockingErrors.length" class="blocking-error-list">
      <li v-for="message in diagnosis.blockingErrors" :key="message">{{ message }}</li>
    </ul>
    <fieldset v-if="diagnosis.missingInputs.length" class="missing-grid edit-fields" :disabled="locked">
      <div v-for="item in diagnosis.missingInputs" :key="item.id" class="missing-item">
        <span class="missing-lbl">{{ item.label }}</span>
        <select
          v-if="item.kind === 'crit'"
          class="compact-select"
          :aria-label="`修复 ${item.label}`"
          :value="selected.damage?.crit ?? ''"
          @change="changeCrit"
        >
          <option value="">待确认</option>
          <option value="expected">静态暴击期望</option>
          <option value="critical">明确暴击</option>
          <option value="noncritical">明确不暴击</option>
        </select>
        <select
          v-else-if="item.kind === 'reaction'"
          class="compact-select"
          :aria-label="`修复 ${item.label}`"
          :value="reactionValue"
          @change="changeReaction"
        >
          <option value="">待确认</option>
          <option value="none">明确无反应</option>
          <option v-for="reaction in reactions" :key="reaction" :value="reaction">
            {{ reactionNames[reaction] }}
          </option>
        </select>
        <button
          v-else-if="item.kind === 'enemy'"
          type="button"
          class="ui-action soft"
          data-size="sm"
          data-accent="pyro"
          @click="emit('open-target')"
        >
          设置目标抗性
        </button>
        <button
          v-else-if="item.kind === 'capture'"
          type="button"
          class="ui-action soft"
          data-size="sm"
          data-accent="anemo"
          @click="submit({ field: 'createAndBindCapture' })"
        >
          新建并绑定捕获点
        </button>
        <select
          v-else-if="item.kind === 'effect-application' && item.instanceId"
          class="compact-select"
          :aria-label="`修复 ${item.label}`"
          :value="String((selected.damage?.effectApplications ?? selected.reactionEvent?.effectApplications)?.find(a => a.instanceId === item.instanceId)?.active ?? '')"
          @change="handleEffectApplicationChange(item.instanceId, $event)"
        >
          <option value="">待确认</option>
          <option value="true">适用</option>
          <option value="false">不适用</option>
        </select>
        <template v-else-if="item.kind === 'fact' && item.subject && item.valueType">
          <select
            v-if="item.valueType.kind === 'boolean'"
            class="compact-select"
            :aria-label="`修复 ${item.label}`"
            :value="factSelectValue(item.currentValue, item.valueType)"
            @change="handleFactChange(item.subject, item.key, item.valueType, $event)"
          >
            <option value="__unset__">待确认</option>
            <option value="true">是</option>
            <option value="false">否</option>
          </select>
          <select
            v-else-if="item.valueType.kind === 'enum'"
            class="compact-select"
            :aria-label="`修复 ${item.label}`"
            :value="factSelectValue(item.currentValue, item.valueType)"
            @change="handleFactChange(item.subject, item.key, item.valueType, $event)"
          >
            <option value="__unset__">待确认</option>
            <option v-for="opt in item.valueType.values" :key="opt" :value="opt">
              {{ eventEnumLabels[opt] ?? realElementLabel(opt) ?? opt }}
            </option>
          </select>
          <input
            v-else
            class="compact-input"
            type="number"
            :min="item.min ?? 0"
            :max="item.max"
            :step="item.integer ? 1 : 'any'"
            placeholder="填写数值"
            :aria-label="`修复 ${item.label}`"
            :value="factNumberDisplay(item.currentValue, item.key)"
            @change="handleFactChange(item.subject, item.key, item.valueType, $event)"
          >
        </template>
      </div>
    </fieldset>
  </div>

  <!-- Section 2B: Lightweight Collapsible Assumptions List -->
  <details
    v-if="diagnosis.assumptions.length"
    class="assumptions-panel"
    aria-label="推定假设"
  >
    <summary class="assumptions-summary">
      <span>推定假设（{{ diagnosis.assumptions.length }}）</span>
    </summary>
    <div class="assumption-list">
      <div v-for="item in diagnosis.assumptions" :key="item.id" class="assumption-row">
        <div class="assumption-main">
          <span class="assumption-cat">{{ item.categoryLabel }}</span>
          <strong>{{ item.label }}</strong>
          <span class="assumption-val">{{ item.valueText }}</span>
        </div>
        <button
          v-if="item.overrideAction && item.actionLabel"
          type="button"
          class="ui-action soft"
          data-size="sm"
          data-accent="hydro"
          :disabled="item.overrideAction.kind === 'record-edit' && locked"
          :aria-label="`${item.label} ${item.actionLabel}`"
          @click="applyAssumptionOverride(item)"
        >
          {{ item.actionLabel }}
        </button>
        <span v-else class="assumption-readonly">自动回退</span>
      </div>
    </div>
  </details>
</template>

<style scoped>
.damage-hero-band {
  display: grid;
  gap: 8px;
  min-width: 0;
}

.inspector-damage {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 12px;
  border-radius: var(--control-radius);
  background: var(--element-anemo-light);
  border: 1px solid var(--element-anemo-primary);
  color: var(--element-anemo-deep);
  font-variant-numeric: tabular-nums;
}

.inspector-damage strong {
  font-size: 20px;
  font-weight: 700;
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

.missing-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 210px), 1fr));
  gap: 8px;
  min-width: 0;
}

.missing-item {
  display: grid;
  gap: 4px;
  min-width: 0;
}

.missing-lbl {
  font-weight: 700;
  color: var(--element-pyro-deep);
  overflow-wrap: anywhere;
}

.blocking-error-list {
  margin: 0;
  padding-left: 18px;
  display: grid;
  gap: 4px;
  color: var(--element-pyro-deep);
}

.assumptions-panel {
  border-radius: var(--control-radius);
  border: 1px solid var(--neutral-line);
  background: var(--surface-subtle);
  padding: 6px 10px;
  min-width: 0;
}

.assumptions-summary {
  cursor: pointer;
  font-weight: 700;
  color: var(--neutral-muted);
  user-select: none;
}

.assumption-list {
  display: grid;
  gap: 5px;
  margin-top: 8px;
}

.assumption-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 8px;
  border-radius: 6px;
  border: 1px solid var(--line);
  background: var(--surface-raised);
  min-width: 0;
}

.assumption-main {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.assumption-main strong {
  color: var(--ink);
  overflow-wrap: anywhere;
}

.assumption-cat {
  color: var(--element-hydro-deep);
  background: var(--element-hydro-light);
  border: 1px solid var(--element-hydro-primary);
  border-radius: 5px;
  padding: 1px 6px;
  font-weight: 700;
  white-space: nowrap;
}

.assumption-val,
.assumption-readonly {
  color: var(--neutral-muted);
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}

.edit-fields {
  border: 0;
  padding: 0;
  margin: 0;
  min-width: 0;
}

input.compact-input,
select.compact-select {
  width: 100%;
  min-width: 0;
  height: var(--control-height-md);
  min-height: var(--control-height-md);
  font-size: var(--font-timeline-compact);
  padding: 0 8px;
}

.block-label {
  color: var(--neutral-muted);
  font-weight: 700;
}

.parts-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 4px 12px;
}

.field-line {
  display: flex;
  gap: 8px;
  justify-content: space-between;
  align-items: center;
  padding: 2px 0;
  font-variant-numeric: tabular-nums;
  min-width: 0;
}

.field-line > span {
  color: var(--neutral-muted);
  flex-shrink: 0;
}

.field-line strong {
  color: var(--ink);
  font-weight: 700;
  text-align: right;
  overflow-wrap: anywhere;
}

.formula-box {
  padding: 8px 10px;
  border-radius: 6px;
  background: var(--element-dendro-light);
  border: 1px solid var(--neutral-line);
  display: grid;
  gap: 4px;
}

.formula-box > strong {
  color: var(--element-cryo-deep);
  overflow-wrap: anywhere;
}
</style>
