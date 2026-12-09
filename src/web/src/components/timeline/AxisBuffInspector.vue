<script setup lang="ts">
import type { Value } from '@leyline/schema';
import type { TimelineBuffInspection } from '../../domain/workbench/timeline-inspector';
import type { TimelineProjectBuffEdit, TimelineRecordEdit } from '../../domain/workbench/timeline-record-edit';

const props = defineProps<{
  inspection: TimelineBuffInspection;
  dock?: 'bottom' | 'right';
}>();

const emit = defineEmits<{
  edit: [id: string, edit: TimelineRecordEdit];
  'buff-edit': [edit: TimelineProjectBuffEdit];
  'move-time': [id: string, timeMs: number];
}>();

function parseInputNumber(event: Event) {
  const value = (event.target as HTMLInputElement).value;
  return value.trim() ? Number(value) : NaN;
}

function toggleRevision(instanceIds: readonly string[], disabled: boolean, recordId?: string) {
  emit('buff-edit', { kind: 'toggle-revision', instanceIds, disabled, recordId });
}

function ungroupBuff() {
  const info = props.inspection;
  if (!info.parentRecordId || !info.bar.recordId) return;
  emit('buff-edit', { kind: 'ungroup', id: info.bar.recordId });
}

function updateBuffStartMs(event: Event) {
  const info = props.inspection;
  const val = parseInputNumber(event);
  if (!info.isConfirmedRecord || !info.bar.recordId || !Number.isFinite(val)) return;
  emit('move-time', info.bar.recordId, Math.max(0, Math.min(3600000, Math.round(val))));
}

function updateBuffEndMs(event: Event) {
  const info = props.inspection;
  const val = parseInputNumber(event);
  if (!info.isConfirmedRecord || !info.bar.recordId || !Number.isFinite(val)) return;
  emit('buff-edit', { kind: 'set-range', id: info.bar.recordId, endMs: Math.round(val) });
}

function updateBuffDurationMs(event: Event) {
  const info = props.inspection;
  if (!info.isConfirmedRecord || !info.bar.recordId) return;
  const raw = (event.target as HTMLInputElement).value.trim();
  if (!raw) {
    emit('buff-edit', { kind: 'set-range', id: info.bar.recordId, durationMs: undefined });
    return;
  }
  const val = Number(raw);
  if (!Number.isFinite(val) || val <= 0) return;
  emit('buff-edit', { kind: 'set-range', id: info.bar.recordId, durationMs: Math.round(val) });
}

function updateBuffStack(key: string, max: number, event: Event) {
  const info = props.inspection;
  const val = parseInputNumber(event);
  if (!info.isConfirmedRecord || !info.bar.recordId || !Number.isFinite(val)) return;
  const clamped = Math.max(0, Math.min(max, Math.round(val)));
  emit('buff-edit', {
    kind: 'set-fact',
    id: info.bar.recordId,
    key,
    value: { kind: 'quantity', unit: 'count', value: clamped },
  });
}

function updateBuffCounter(key: string, cap: number, event: Event) {
  const info = props.inspection;
  if (!info.isConfirmedRecord || !info.bar.recordId) return;
  const raw = (event.target as HTMLInputElement).value.trim();
  if (!raw) {
    emit('buff-edit', { kind: 'set-fact', id: info.bar.recordId, key, value: undefined });
    return;
  }
  const val = Number(raw);
  if (!Number.isFinite(val)) return;
  emit('buff-edit', {
    kind: 'set-fact',
    id: info.bar.recordId,
    key,
    value: { kind: 'quantity', unit: 'scalar', value: Math.max(0, Math.min(cap, val)) },
  });
}

function updateBuffRecipient(event: Event) {
  const info = props.inspection;
  if (!info.isConfirmedRecord || !info.bar.recordId) return;
  const val = (event.target as HTMLSelectElement).value;
  if (!val) return;
  emit('buff-edit', { kind: 'set-recipient', id: info.bar.recordId, recipientId: val });
}

function updateRevisionValue(instanceId: string, unit: Extract<Value, { kind: 'quantity' }>['unit'], event: Event) {
  const raw = (event.target as HTMLInputElement).value.trim();
  if (!raw) {
    emit('buff-edit', { kind: 'set-revision-value', instanceId, value: null });
    return;
  }
  const val = Number(raw);
  if (!Number.isFinite(val)) return;
  emit('buff-edit', { kind: 'set-revision-value', instanceId, value: { value: val, unit } });
}
</script>

<template>
  <div class="buff-dock-grid" :class="`dock-${dock ?? 'bottom'}`">
    <div class="dock-col">
      <span class="block-label">增益信息</span>
      <div class="parts-grid single-col-narrow">
        <div class="field-line"><span>来源</span><strong>{{ inspection.sourceLabel }}</strong></div>
        <div v-if="inspection.parentRecordId && inspection.parentRecordLabel" class="field-line">
          <span>所属组合</span>
          <strong>{{ inspection.parentRecordLabel }}</strong>
        </div>
        <div class="field-line"><span>受益者</span><strong>{{ inspection.recipientSummary }}</strong></div>
        <div class="field-line">
          <span>覆盖区间</span>
          <strong>{{ (inspection.startMs / 1000).toFixed(2) }}s 至 {{ (inspection.endMs / 1000).toFixed(2) }}s</strong>
        </div>
        <div class="field-line">
          <span>持续时长</span>
          <strong>{{ (inspection.durationMs / 1000).toFixed(2) }}s{{ inspection.maxDurationMs ? ` / ${(inspection.maxDurationMs / 1000).toFixed(1)}s` : '' }}</strong>
        </div>
        <div v-if="inspection.bar.snapshot" class="field-line"><span>快照状态</span><strong>已锁面板</strong></div>
      </div>

      <div class="buff-block">
        <span class="block-label">数值贡献</span>
        <div v-if="inspection.contributions.length" class="source-list">
          <span
            v-for="item in inspection.contributions"
            :key="`${item.label}-${item.value}`"
            class="source-pill"
          >
            {{ item.label }} {{ item.value }}
          </span>
        </div>
        <p v-else-if="inspection.ruleDescription" class="muted">{{ inspection.ruleDescription }}</p>
        <span v-else class="muted">区间内暂无受影响的伤害点</span>
      </div>
    </div>

    <div class="dock-col">
      <span class="block-label">状态与区间控制</span>
      <div class="buff-action-row">
        <button
          v-if="inspection.canToggleDisable"
          type="button"
          class="ui-action"
          data-size="md"
          :data-accent="inspection.disabled ? 'anemo' : 'pyro'"
          @click="toggleRevision(
            inspection.bar.instanceIds,
            !inspection.disabled,
            inspection.isConfirmedRecord ? inspection.bar.recordId : undefined,
          )"
        >
          {{ inspection.disabled ? '启用增益' : '禁用增益' }}
        </button>
        <button
          v-if="inspection.parentRecordId && inspection.bar.recordId"
          type="button"
          class="ui-action soft"
          data-size="md"
          data-accent="hydro"
          title="解除与父记录的联动，改为独立增益"
          @click="ungroupBuff"
        >
          解组
        </button>
      </div>

      <div v-if="inspection.isConfirmedRecord && inspection.bar.recordId" class="two-col">
        <label>
          开始时刻（毫秒）
          <input
            class="compact-input"
            type="number"
            min="0"
            max="3600000"
            step="10"
            aria-label="增益开始时刻（毫秒）"
            :value="inspection.startMs"
            @change="updateBuffStartMs"
          >
        </label>
        <label>
          结束时刻（毫秒）
          <input
            class="compact-input"
            type="number"
            :min="inspection.startMs + 100"
            max="3600000"
            step="10"
            aria-label="增益结束时刻（毫秒）"
            :value="inspection.endMs"
            @change="updateBuffEndMs"
          >
        </label>
        <label>
          持续 / 剩余时长（毫秒）
          <input
            class="compact-input"
            type="number"
            min="1"
            :max="inspection.maxDurationMs ?? 3600000"
            step="100"
            aria-label="增益持续时长（毫秒）"
            :value="inspection.durationMs"
            @change="updateBuffDurationMs"
          >
        </label>
        <label v-if="inspection.stackSpec">
          {{ inspection.stackSpec.label }}（0 ~ {{ inspection.stackSpec.max }}）
          <input
            class="compact-input"
            type="number"
            min="0"
            :max="inspection.stackSpec.max"
            step="1"
            aria-label="增益层数"
            :value="inspection.stackSpec.value"
            @change="updateBuffStack(inspection.stackSpec.key, inspection.stackSpec.max, $event)"
          >
        </label>
        <label v-if="inspection.counterSpec">
          {{ inspection.counterSpec.label }}（0 ~ {{ inspection.counterSpec.cap }}）
          <input
            class="compact-input"
            type="number"
            min="0"
            :max="inspection.counterSpec.cap"
            step="1"
            placeholder="自动累计"
            aria-label="增益计数值"
            :value="inspection.counterSpec.value ?? ''"
            @change="updateBuffCounter(inspection.counterSpec.key, inspection.counterSpec.cap, $event)"
          >
        </label>
        <label v-if="inspection.handoffSpec">
          接力受益队员
          <select
            class="compact-select"
            aria-label="接力受益队员"
            :value="inspection.handoffSpec.recipientId"
            @change="updateBuffRecipient"
          >
            <option v-for="cand in inspection.handoffSpec.candidates" :key="cand.id" :value="cand.id">
              {{ cand.name }}
            </option>
          </select>
        </label>
      </div>

      <div v-if="inspection.revisionSpec" class="revision-row">
        <label class="revision-field">
          修订数值覆写（留空按规则）
          <input
            class="compact-input"
            type="number"
            step="any"
            placeholder="规则默认"
            aria-label="效果修订数值"
            :value="inspection.revisionSpec.currentValue ?? ''"
            @change="updateRevisionValue(inspection.revisionSpec.instanceId, inspection.revisionSpec.unit, $event)"
          >
        </label>
        <button
          v-if="inspection.revisionSpec.currentValue !== undefined"
          type="button"
          class="ui-action soft"
          data-size="sm"
          data-accent="hydro"
          @click="emit('buff-edit', { kind: 'set-revision-value', instanceId: inspection.revisionSpec.instanceId, value: null })"
        >
          清除覆写
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.buff-dock-grid {
  display: grid;
  gap: 12px;
  min-width: 0;
}

.buff-dock-grid.dock-bottom {
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 240px), 1fr));
  align-items: start;
}

.buff-dock-grid.dock-right {
  grid-template-columns: minmax(0, 1fr);
}

.dock-col {
  display: grid;
  gap: 8px;
  min-width: 0;
  align-content: start;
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

.buff-block {
  display: grid;
  gap: 6px;
  min-width: 0;
}

.buff-action-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.revision-row {
  display: flex;
  flex-wrap: wrap;
  align-items: end;
  gap: 8px;
}

.revision-field {
  flex: 1 1 150px;
}

.source-list {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.source-pill {
  padding: 3px 8px;
  background: var(--element-geo-light);
  border: 1px solid var(--element-geo-primary);
  border-radius: 5px;
  color: var(--element-geo-deep);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.muted {
  color: var(--neutral-muted);
  line-height: 1.5;
}

@media (max-width: 480px) {
  .two-col,
  .parts-grid.single-col-narrow {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
