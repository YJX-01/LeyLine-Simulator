<script setup lang="ts">
import { computed } from 'vue';
import {
  partyInfusionFact,
  type FactSubject,
  type Project,
  type Value,
  type ValueType,
} from '@leyline/schema';
import { absorbedElements, type ordinaryReactions } from '@leyline/schema/hit-bindings';
import {
  stripSeparatorDot,
  type editableRecordDefinitions,
  type TimelineDamageDiagnosis,
  type TimelineRecordEdit,
} from '../../domain/timeline';
import { radianceLabels, reactionNames } from '../../domain/calculator';
import {
  actorLabel,
  definitionLabel,
  eventEnumLabels,
  realElementLabel,
  recordLabel,
} from '../../domain/shared/workbench-labels';

type OrdinaryReaction = ReturnType<typeof ordinaryReactions>[number];

export interface SelectedHitMeta {
  rule?: { confirmedFact: string; sourceCategories: readonly string[] };
  sources: Project['timeline'][number][];
  reactions: readonly OrdinaryReaction[];
  confirmation: string;
  contacts: number | '';
}

export interface ActionTimingSummary {
  windupMs: number;
  timingSource: 'measured' | 'override' | 'estimated';
}

const props = defineProps<{
  project: Project;
  selected: Project['timeline'][number];
  diagnosis?: TimelineDamageDiagnosis | null;
  hitMeta?: SelectedHitMeta | null;
  reactionValue?: string;
  selectedTarget: boolean;
  actionTiming?: ActionTimingSummary | null;
  definitions?: ReturnType<typeof editableRecordDefinitions>;
  locked?: boolean;
}>();

const emit = defineEmits<{
  edit: [edit: TimelineRecordEdit];
  'move-time': [timeMs: number];
}>();

const isDamage = computed(() => props.selected.kind === 'damage' && Boolean(props.diagnosis));

function cleanText(value: string): string {
  return stripSeparatorDot(value);
}

function submit(edit: TimelineRecordEdit) {
  if (!props.locked) emit('edit', edit);
}

function parseInputNumber(event: Event) {
  const value = (event.target as HTMLInputElement).value;
  return value.trim() ? Number(value) : NaN;
}

function updateTime(event: Event) {
  const val = parseInputNumber(event);
  if (!Number.isFinite(val)) return;
  emit('move-time', Math.max(0, Math.min(3600000, Math.round(val))));
}

function updateOrder(event: Event) {
  const val = parseInputNumber(event);
  if (!Number.isInteger(val) || val < 0) return;
  submit({ field: 'order', value: val });
}

function updateDurationOverride(event: Event) {
  const raw = (event.target as HTMLInputElement).value.trim();
  if (!raw) {
    submit({ field: 'durationOverrideMs', value: undefined });
    return;
  }
  const val = Number(raw);
  if (!Number.isFinite(val) || val < 0) return;
  submit({ field: 'durationOverrideMs', value: Math.min(3600000, Math.round(val)) });
}

function updateTarget(event: Event) {
  if (props.selected.kind === 'damage') submit({ field: 'target', value: (event.target as HTMLInputElement).checked });
}

function changeReaction(event: Event) {
  const value = (event.target as HTMLSelectElement).value;
  const type = props.hitMeta?.reactions.find(reaction => reaction === value);
  submit({ field: 'reaction', value: type ? { type, trigger: 'record-owner' } : value === 'none' ? 'none' : null });
}

function changeCrit(event: Event) {
  const value = (event.target as HTMLSelectElement).value;
  submit({ field: 'crit', value: value === 'critical' || value === 'noncritical' || value === 'expected' ? value : null });
}

function handleContactsChange(event: Event) {
  const value = (event.target as HTMLInputElement).value;
  const count = Number(value);
  if (value && (!Number.isInteger(count) || count < 0 || count > 1000)) return;
  submit({ field: 'targetsHit', value: value === '' ? null : count });
}

function handleProcChange(event: Event) {
  const value = (event.target as HTMLSelectElement).value;
  submit({ field: 'confirmedProc', value: value === '' ? null : value === 'true' });
}

function handleHitOrdinalChange(event: Event) {
  const raw = (event.target as HTMLSelectElement).value;
  submit({ field: 'hitOrdinal', value: raw ? Number(raw) : undefined });
}

function handleTalentInputChange(id: string, unit: Extract<Value, { kind: 'quantity' }>['unit'], integer: boolean, event: Event) {
  const raw = (event.target as HTMLInputElement | HTMLSelectElement).value.trim();
  if (!raw) {
    submit({ field: 'hitFact', subject: { kind: 'event' }, key: id, value: undefined });
    return;
  }
  const num = Number(raw);
  if (!Number.isFinite(num)) return;
  const value = integer ? Math.round(num) : num;
  submit({ field: 'hitFact', subject: { kind: 'event' }, key: id, value: { kind: 'quantity', unit, value } });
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

function handleCaptureRecordChange(event: Event) {
  const raw = (event.target as HTMLSelectElement).value;
  if (raw === '__unset__') {
    submit({ field: 'capture', recordId: undefined, phase: null });
    return;
  }
  if (raw === '__null__') {
    submit({ field: 'capture', recordId: null, phase: null });
    return;
  }
  submit({ field: 'capture', recordId: raw, phase: props.selected.damage?.capture?.phase ?? 'after' });
}

function handleCapturePhaseChange(event: Event) {
  const raw = (event.target as HTMLSelectElement).value;
  const recordId = props.selected.damage?.capture?.recordId;
  if (!recordId) return;
  submit({ field: 'capture', recordId, phase: raw === 'before' ? 'before' : 'after' });
}
</script>

<template>
  <fieldset class="dock-col edit-fields" :disabled="locked">
    <div class="two-col">
      <label>
        {{ isDamage ? '命中时间（毫秒）' : '时刻（毫秒）' }}
        <input class="compact-input" aria-label="命中时间（毫秒）" type="number" min="0" max="3600000" step="1" :value="selected.timeMs" @change="updateTime">
      </label>
      <label>
        同刻顺序
        <input class="compact-input" type="number" min="0" step="1" :value="selected.order" @change="updateOrder">
      </label>
    </div>

    <div v-if="!isDamage && actionTiming" class="two-col">
      <label>
        前摇覆写（ms，{{ actionTiming.timingSource === 'measured' ? '实测帧' : actionTiming.timingSource === 'override' ? '已覆写' : '参考估算' }}）
        <input
          class="compact-input"
          type="number"
          min="0"
          max="3600000"
          step="1"
          :placeholder="String(actionTiming.windupMs)"
          :value="selected.durationOverrideMs ?? ''"
          @change="updateDurationOverride"
        >
      </label>
    </div>

    <div v-if="selected.provenance === 'derived' && selected.timeOverrideMs !== undefined" class="two-col">
      <span class="muted">已手动覆写时刻（{{ selected.timeOverrideMs }}ms）</span>
      <button
        type="button"
        class="ui-action soft"
        data-size="sm"
        data-accent="hydro"
        @click="submit({ field: 'resetTimeOverride' })"
      >
        恢复自动时刻
      </button>
    </div>

    <div class="two-col">
      <label>
        归属角色
        <input class="compact-input" aria-label="归属角色" readonly :value="actorLabel(project, selected.actor)">
      </label>
      <label v-if="isDamage && selected.damage">
        命中敌人数
        <input class="compact-input" type="number" min="0" max="1000" placeholder="未记录" :value="hitMeta?.contacts" @change="handleContactsChange">
      </label>
      <label v-else-if="!isDamage && definitions?.length">
        记录定义
        <select :value="selected.definition" @change="submit({ field: 'definition', value: ($event.target as HTMLSelectElement).value })" class="compact-select" aria-label="记录定义">
          <option v-for="definition in definitions" :key="definition.id" :value="definition.id">
            {{ cleanText(definitionLabel(project, definition.id)) }}
          </option>
        </select>
      </label>
    </div>

    <template v-if="isDamage && diagnosis">
      <div v-if="selected.damage" class="two-col">
        <label>
          暴击口径
          <select :value="selected.damage.crit ?? ''" @change="changeCrit" class="compact-select" aria-label="所选真实命中暴击">
            <option value="">待确认</option>
            <option value="noncritical">明确不暴击</option>
            <option value="critical">明确暴击</option>
            <option value="expected">静态暴击期望</option>
          </select>
        </label>
        <label>
          反应
          <select :value="reactionValue ?? ''" @change="changeReaction" class="compact-select" aria-label="所选真实命中反应">
            <option value="">待确认</option>
            <option value="none">明确无反应</option>
            <option v-for="reaction in hitMeta?.reactions ?? []" :key="reaction" :value="reaction">
              {{ reactionNames[reaction] }}
            </option>
          </select>
        </label>
      </div>

      <!-- Talent Inputs & Hit Conditions -->
      <div
        v-if="diagnosis.talentInputs.length || diagnosis.hitOrdinalSpec || diagnosis.partyInfusionSpec || diagnosis.personalInfusionSpec || diagnosis.absorbedElementSpec || diagnosis.radianceSpec || diagnosis.extraEventFields.length"
        class="two-col"
      >
        <label v-if="diagnosis.hitOrdinalSpec">
          本次命中序号
          <select class="compact-select" :value="diagnosis.hitOrdinalSpec.value ?? ''" @change="handleHitOrdinalChange">
            <option value="">未指定</option>
            <option v-for="ord in diagnosis.hitOrdinalSpec.repetitions" :key="ord" :value="ord">第{{ ord }}击</option>
          </select>
        </label>
        <label v-if="diagnosis.partyInfusionSpec">
          队伍附魔
          <select
            class="compact-select"
            :value="diagnosis.partyInfusionSpec.value"
            @change="submit({ field: 'hitFact', subject: { kind: 'event' }, key: partyInfusionFact, value: { kind: 'enum', value: ($event.target as HTMLSelectElement).value } })"
          >
            <option value="none">无</option>
            <option v-for="[el, sources] in diagnosis.partyInfusionSpec.options" :key="el" :value="el">
              {{ realElementLabel(el) }}（{{ sources.join('、') }}）
            </option>
          </select>
        </label>
        <label v-if="diagnosis.personalInfusionSpec">
          自身附魔
          <select
            class="compact-select"
            :value="String(diagnosis.personalInfusionSpec.value)"
            @change="submit({ field: 'hitFact', subject: { kind: 'actor', id: selected.actor }, key: diagnosis.personalInfusionSpec.key, value: { kind: 'boolean', value: ($event.target as HTMLSelectElement).value === 'true' } })"
          >
            <option value="false">无</option>
            <option value="true">{{ realElementLabel(diagnosis.personalInfusionSpec.element) }}</option>
          </select>
        </label>
        <label v-if="diagnosis.absorbedElementSpec">
          转化元素
          <select
            class="compact-select"
            :value="diagnosis.absorbedElementSpec.value"
            @change="submit({ field: 'hitFact', subject: { kind: 'event' }, key: 'absorbedElement', value: { kind: 'enum', value: ($event.target as HTMLSelectElement).value } })"
          >
            <option value="none">无</option>
            <option v-for="el in absorbedElements" :key="el" :value="el">{{ realElementLabel(el) }}</option>
          </select>
        </label>
        <label v-if="diagnosis.radianceSpec">
          星辉状态
          <select
            class="compact-select"
            :value="diagnosis.radianceSpec.value"
            @change="submit({ field: 'hitFact', subject: { kind: 'actor', id: selected.actor }, key: 'radiance', value: { kind: 'enum', value: ($event.target as HTMLSelectElement).value } })"
          >
            <option v-for="mode in diagnosis.radianceSpec.options" :key="mode" :value="mode">
              {{ radianceLabels[mode] ?? mode }}
            </option>
          </select>
        </label>
        <label v-for="input in diagnosis.talentInputs" :key="input.id">
          {{ input.label }}
          <select
            v-if="input.isCounterCharge"
            class="compact-select"
            :aria-label="input.label"
            :value="input.value ?? ''"
            @change="handleTalentInputChange(input.id, input.unit, true, $event)"
          >
            <option value="">默认</option>
            <option value="0">0 无反击</option>
            <option value="1">1 一档</option>
            <option value="2">2 满档</option>
          </select>
          <input
            v-else
            class="compact-input"
            type="number"
            :min="input.min"
            :max="input.max"
            :step="input.integer ? 1 : 'any'"
            :placeholder="String(input.min)"
            :aria-label="input.label"
            :value="input.value ?? ''"
            @change="handleTalentInputChange(input.id, input.unit, input.integer, $event)"
          >
        </label>
        <label v-for="field in diagnosis.extraEventFields" :key="field.key">
          {{ field.label }}
          <select
            v-if="field.type.kind === 'enum'"
            class="compact-select"
            :aria-label="field.label"
            :value="factSelectValue(field.value, field.type)"
            @change="handleFactChange({ kind: 'event' }, field.key, field.type, $event)"
          >
            <option value="__unset__">默认</option>
            <option v-for="val in field.type.values" :key="val" :value="val">{{ eventEnumLabels[val] ?? val }}</option>
          </select>
          <input
            v-else
            class="compact-input"
            type="number"
            :min="field.min ?? 0"
            :max="field.max"
            :step="field.integer ? 1 : 'any'"
            :aria-label="field.label"
            :value="factNumberDisplay(field.value, field.key)"
            @change="handleFactChange({ kind: 'event' }, field.key, field.type, $event)"
          >
        </label>
      </div>

      <!-- Snapshot Capture Source Editor -->
      <div v-if="diagnosis.captureSpec" class="capture-block">
        <div class="two-col">
          <label>
            属性捕获来源
            <select
              class="compact-select"
              aria-label="属性捕获来源"
              :value="diagnosis.captureSpec.recordId === undefined ? '__unset__' : diagnosis.captureSpec.recordId === null ? '__null__' : diagnosis.captureSpec.recordId"
              @change="handleCaptureRecordChange"
            >
              <option value="__unset__">未绑定</option>
              <option value="__null__">待确认</option>
              <option v-for="cand in diagnosis.captureSpec.candidates" :key="cand.id" :value="cand.id">
                {{ (cand.timeMs / 1000).toFixed(2) }}s {{ cand.label }}
              </option>
            </select>
          </label>
          <label v-if="diagnosis.captureSpec.recordId">
            捕获阶段
            <select
              class="compact-select"
              aria-label="捕获阶段"
              :value="diagnosis.captureSpec.phase ?? 'after'"
              @change="handleCapturePhaseChange"
            >
              <option value="before">事件前</option>
              <option value="after">事件后</option>
            </select>
          </label>
        </div>
        <button
          v-if="!diagnosis.captureSpec.candidates.length || diagnosis.captureSpec.sourceKind === 'capture-only'"
          type="button"
          class="ui-action soft"
          data-size="sm"
          data-accent="anemo"
          @click="submit({ field: 'createAndBindCapture' })"
        >
          新建并绑定独立捕获点
        </button>
      </div>

      <div v-if="hitMeta?.rule" class="two-col">
        <label>
          触发来源
          <select
            class="compact-select"
            :value="selected.sourceEventIds?.length === 1 ? selected.sourceEventIds[0] : ''"
            @change="submit({ field: 'source', value: ($event.target as HTMLSelectElement).value })"
          >
            <option value="">未指定</option>
            <option v-for="entry in hitMeta.sources" :key="entry.id" :value="entry.id">
              {{ (entry.timeMs / 1000).toFixed(2) }}s {{ cleanText(recordLabel(project, entry.id)) }}
            </option>
          </select>
        </label>
        <label>
          触发结果
          <select class="compact-select" :value="hitMeta.confirmation" @change="handleProcChange">
            <option value="">未确认</option>
            <option value="true">已触发</option>
            <option value="false">未触发</option>
          </select>
        </label>
      </div>

      <label class="checkbox-line">
        <input aria-label="计入当前目标" type="checkbox" :checked="selectedTarget" @change="updateTarget">计入当前目标
      </label>
    </template>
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

.checkbox-line {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--ink);
}

.capture-block {
  display: grid;
  gap: 6px;
  min-width: 0;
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
