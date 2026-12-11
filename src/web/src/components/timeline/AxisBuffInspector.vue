<script setup lang="ts">
import type { Value } from '@leyline/schema';
import type { TimelineBuffInspection } from '../../domain/timeline';
import type { TimelineProjectBuffEdit, TimelineRecordEdit } from '../../domain/timeline';

const props = defineProps<{
  inspection: TimelineBuffInspection;
  dock?: 'bottom' | 'right' | 'floating';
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
  <div class="axis-dock-grid" :class="`dock-${dock ?? 'bottom'}`">
    <div class="axis-dock-col">
      <span class="axis-block-label">增益信息</span>
      <div class="axis-kv-grid single-col-narrow">
        <div class="axis-kv-line"><span>来源</span><strong>{{ inspection.sourceLabel }}</strong></div>
        <div v-if="inspection.parentRecordId && inspection.parentRecordLabel" class="axis-kv-line">
          <span>所属组合</span>
          <strong>{{ inspection.parentRecordLabel }}</strong>
        </div>
        <div class="axis-kv-line"><span>受益者</span><strong>{{ inspection.recipientSummary }}</strong></div>
        <div class="axis-kv-line">
          <span>覆盖区间</span>
          <strong>{{ (inspection.startMs / 1000).toFixed(2) }}s 至 {{ (inspection.endMs / 1000).toFixed(2) }}s</strong>
        </div>
        <div class="axis-kv-line">
          <span>持续时长</span>
          <strong>{{ (inspection.durationMs / 1000).toFixed(2) }}s{{ inspection.maxDurationMs ? ` / ${(inspection.maxDurationMs / 1000).toFixed(1)}s` : '' }}</strong>
        </div>
        <div v-if="inspection.bar.snapshot" class="axis-kv-line"><span>快照状态</span><strong>已锁面板</strong></div>
      </div>

      <div class="buff-block">
        <span class="axis-block-label">数值贡献</span>
        <div v-if="inspection.contributions.length" class="source-list">
          <span
            v-for="item in inspection.contributions"
            :key="`${item.label}-${item.value}`"
            class="source-pill"
          >
            {{ item.label }} {{ item.value }}
          </span>
        </div>
        <p v-else-if="inspection.ruleDescription" class="axis-muted">{{ inspection.ruleDescription }}</p>
        <span v-else class="axis-muted">区间内暂无受影响的伤害点</span>
      </div>
    </div>

    <div class="axis-dock-col">
      <span class="axis-block-label">状态与区间控制</span>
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

      <div v-if="inspection.isConfirmedRecord && inspection.bar.recordId" class="axis-two-col">
        <label>
          开始时刻（毫秒）
          <input
            class="axis-compact-input"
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
            class="axis-compact-input"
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
          持续时长（毫秒）
          <input
            class="axis-compact-input"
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
            class="axis-compact-input"
            type="number"
            min="0"
            :max="inspection.stackSpec.max"
            step="1"
            aria-label="增益层数"
            :value="inspection.stackSpec.value"
            @change="updateBuffStack(inspection.stackSpec.key, inspection.stackSpec.max, $event)"
          >
        </label>
        <label v-if="inspection.handoffSpec">
          接力受益队员
          <select
            class="axis-compact-select"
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
          数值覆写（留空按规则）
          <input
            class="axis-compact-input"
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
          data-size="md"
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
label {
  display: grid;
  font-size: var(--font-timeline-compact);
  gap: 4px;
  min-width: 0;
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
  border-radius: 4px;
  color: var(--element-geo-deep);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
</style>
