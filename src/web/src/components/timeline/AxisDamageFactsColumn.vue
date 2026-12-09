<script setup lang="ts">
import { computed } from 'vue';
import type { EvaluationResult, FactSubject, Value, ValueType } from '@leyline/schema';
import {
  stripSeparatorDot,
  type TimelineDamageDiagnosis,
  type TimelineRecordEdit,
} from '../../domain/timeline';
import { eventEnumLabels, realElementLabel } from '../../domain/shared/workbench-labels';

const props = defineProps<{
  diagnosis: TimelineDamageDiagnosis;
  selectedResult?: EvaluationResult['points'][number];
  locked?: boolean;
}>();

const emit = defineEmits<{
  edit: [edit: TimelineRecordEdit];
}>();

const primaryFactFields = computed(() =>
  props.diagnosis.customFactFields.filter(field =>
    field.isMissing || field.provenance === 'explicit' || field.provenance === 'recorded',
  ),
);

const extraFactFields = computed(() =>
  props.diagnosis.customFactFields.filter(field =>
    !field.isMissing && field.provenance !== 'explicit' && field.provenance !== 'recorded',
  ),
);

function cleanText(value: string): string {
  return stripSeparatorDot(value);
}

function submit(edit: TimelineRecordEdit) {
  if (!props.locked) emit('edit', edit);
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
</script>

<template>
  <fieldset class="dock-col edit-fields" :disabled="locked">
    <div v-if="diagnosis.explicitApplications.length" class="buff-block">
      <span class="block-label">显式效果适用声明</span>
      <div v-for="app in diagnosis.explicitApplications" :key="app.instanceId" class="app-row">
        <span class="app-label">{{ app.sourceLabel }} {{ app.label }}</span>
        <select
          class="compact-select app-select"
          :aria-label="`${app.label} 适用状态`"
          :value="app.active === undefined ? '' : String(app.active)"
          @change="handleEffectApplicationChange(app.instanceId, $event)"
        >
          <option value="">默认</option>
          <option value="true">适用</option>
          <option value="false">不适用</option>
          <option value="null">待确认</option>
        </select>
      </div>
    </div>

    <div v-if="primaryFactFields.length" class="buff-block">
      <span class="block-label">已记录条件事实</span>
      <div class="two-col">
        <label v-for="field in primaryFactFields" :key="field.id">
          {{ field.label }}
          <select
            v-if="field.type.kind === 'boolean'"
            class="compact-select"
            :aria-label="field.label"
            :value="factSelectValue(field.value, field.type)"
            @change="handleFactChange(field.subject, field.key, field.type, $event)"
          >
            <option value="__unset__">继承默认</option>
            <option value="true">是</option>
            <option value="false">否</option>
            <option value="__null__">待确认</option>
          </select>
          <select
            v-else-if="field.type.kind === 'enum'"
            class="compact-select"
            :aria-label="field.label"
            :value="factSelectValue(field.value, field.type)"
            @change="handleFactChange(field.subject, field.key, field.type, $event)"
          >
            <option value="__unset__">继承默认</option>
            <option v-for="opt in field.type.values" :key="opt" :value="opt">
              {{ eventEnumLabels[opt] ?? realElementLabel(opt) ?? opt }}
            </option>
            <option value="__null__">待确认</option>
          </select>
          <input
            v-else
            class="compact-input"
            type="number"
            min="0"
            :max="field.key === 'hpRatio' || field.key === 'targetHpRatio' ? 100 : field.max"
            :step="field.type.unit === 'count' || field.type.integer ? 1 : 'any'"
            placeholder="继承默认"
            :aria-label="field.label"
            :value="factNumberDisplay(field.value, field.key)"
            @change="handleFactChange(field.subject, field.key, field.type, $event)"
          >
        </label>
      </div>
    </div>

    <details v-if="extraFactFields.length" class="node-details">
      <summary>更多条件事实（{{ extraFactFields.length }}）</summary>
      <div class="two-col extra-facts-grid">
        <label v-for="field in extraFactFields" :key="field.id">
          {{ field.label }}
          <select
            v-if="field.type.kind === 'boolean'"
            class="compact-select"
            :aria-label="field.label"
            :value="factSelectValue(field.value, field.type)"
            @change="handleFactChange(field.subject, field.key, field.type, $event)"
          >
            <option value="__unset__">继承默认</option>
            <option value="true">是</option>
            <option value="false">否</option>
            <option value="__null__">待确认</option>
          </select>
          <select
            v-else-if="field.type.kind === 'enum'"
            class="compact-select"
            :aria-label="field.label"
            :value="factSelectValue(field.value, field.type)"
            @change="handleFactChange(field.subject, field.key, field.type, $event)"
          >
            <option value="__unset__">继承默认</option>
            <option v-for="opt in field.type.values" :key="opt" :value="opt">
              {{ eventEnumLabels[opt] ?? realElementLabel(opt) ?? opt }}
            </option>
          </select>
          <input
            v-else
            class="compact-input"
            type="number"
            min="0"
            :max="field.key === 'hpRatio' || field.key === 'targetHpRatio' ? 100 : field.max"
            :step="field.type.unit === 'count' || field.type.integer ? 1 : 'any'"
            placeholder="继承默认"
            :aria-label="field.label"
            :value="factNumberDisplay(field.value, field.key)"
            @change="handleFactChange(field.subject, field.key, field.type, $event)"
          >
        </label>
      </div>
    </details>

    <p v-for="message in selectedResult?.real?.diagnostics ?? []" :key="message" class="muted">{{ cleanText(message) }}</p>

    <details v-if="selectedResult?.sources?.length" class="node-details">
      <summary>节点来源</summary>
      <code v-for="source in selectedResult.sources" :key="source.path" class="source-path">{{ source.path }}</code>
    </details>
  </fieldset>
</template>

<style scoped>
.dock-col {
  display: grid;
  gap: 8px;
  min-width: 0;
  align-content: start;
}

.edit-fields {
  border: 0;
  padding: 0;
  margin: 0;
  min-width: 0;
}

.two-col {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  min-width: 0;
}

label {
  display: grid;
  font-size: var(--font-timeline-compact);
  gap: 4px;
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

.buff-block {
  display: grid;
  gap: 6px;
  min-width: 0;
}

.app-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}

.app-label {
  color: var(--ink);
  overflow-wrap: anywhere;
  min-width: 0;
}

.app-select {
  width: 96px;
  flex-shrink: 0;
}

.extra-facts-grid {
  margin-top: 6px;
}

.node-details {
  color: var(--neutral-muted);
  min-width: 0;
}

.node-details > summary {
  cursor: pointer;
  font-weight: 700;
}

.source-path {
  display: block;
  margin-top: 4px;
  overflow-wrap: anywhere;
}

.muted {
  color: var(--neutral-muted);
  line-height: 1.5;
}

@media (max-width: 480px) {
  .two-col {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
