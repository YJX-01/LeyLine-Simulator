<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { Value } from '@leyline/schema';
import type { TimelineBuffInspection } from '../../domain/timeline';
import type { TimelineProjectBuffEdit, TimelineRecordEdit } from '../../domain/timeline';
import CalculatorChoiceCard from '../calculator/CalculatorChoiceCard.vue';
import GameIcon from '../ui/GameIcon.vue';

const props = defineProps<{
  inspection: TimelineBuffInspection;
  dock?: 'bottom' | 'right' | 'floating';
  locked?: boolean;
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
  if (props.locked) return;
  emit('buff-edit', { kind: 'toggle-revision', instanceIds, disabled, recordId });
}

function ungroupBuff() {
  if (props.locked) return;
  const info = props.inspection;
  if (!info.parentRecordId || !info.bar.recordId) return;
  emit('buff-edit', { kind: 'ungroup', id: info.bar.recordId });
}

function updateBuffStartMs(event: Event) {
  if (props.locked) return;
  const info = props.inspection;
  const val = parseInputNumber(event);
  if (!info.isConfirmedRecord || !info.bar.recordId || !Number.isFinite(val)) return;
  emit('move-time', info.bar.recordId, Math.max(0, Math.min(3600000, Math.round(val))));
}

function updateBuffEndMs(event: Event) {
  if (props.locked) return;
  const info = props.inspection;
  const val = parseInputNumber(event);
  if (!info.isConfirmedRecord || !info.bar.recordId || !Number.isFinite(val)) return;
  emit('buff-edit', { kind: 'set-range', id: info.bar.recordId, endMs: Math.round(val) });
}

function updateBuffDurationMs(event: Event) {
  if (props.locked) return;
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
  if (props.locked) return;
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

const activeRecipientSpec = computed(() => props.inspection.recipientSpec ?? (
  props.inspection.handoffSpec
    ? { ...props.inspection.handoffSpec, label: '接力受益队员', canSplit: false }
    : undefined
));

const splitTargetId = ref('');

watch(activeRecipientSpec, spec => {
  if (!spec) {
    splitTargetId.value = '';
    return;
  }
  const other = spec.candidates.find(cand => cand.id !== spec.recipientId) ?? spec.candidates[0];
  splitTargetId.value = other?.id ?? '';
}, { immediate: true });

function splitBuffToTeammate() {
  if (props.locked) return;
  const info = props.inspection;
  const target = splitTargetId.value;
  if (!info.isConfirmedRecord || !info.bar.recordId || !target) return;
  const splitMs = Math.round((info.startMs + info.endMs) / 2);
  emit('buff-edit', {
    kind: 'split',
    id: info.bar.recordId,
    splitMs,
    recipientId: target,
  });
}

function updateBuffRecipient(event: Event) {
  if (props.locked) return;
  const info = props.inspection;
  if (!info.isConfirmedRecord || !info.bar.recordId) return;
  const val = (event.target as HTMLSelectElement).value;
  if (!val) return;
  emit('buff-edit', { kind: 'set-recipient', id: info.bar.recordId, recipientId: val });
}

function updateRevisionValue(instanceId: string, unit: Extract<Value, { kind: 'quantity' }>['unit'], event: Event) {
  if (props.locked) return;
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
  <div class="buff-inspector-stack">
    <div class="buff-card-shell" :class="{ chosen: !inspection.disabled, muted: inspection.disabled }">
      <CalculatorChoiceCard
        :name="inspection.card.name"
        :alias="inspection.card.alias"
        :code="inspection.card.code"
        :origin-tag="inspection.card.originTag"
        :origin-tone="inspection.card.originTone"
        :portrait-tone="inspection.card.originTone"
        :source="inspection.card.source"
        :scope-tag="inspection.card.scopeTag"
        :scope-tone="inspection.card.scopeTone"
        :note="inspection.card.note"
        :note-tone="inspection.card.valueTone"
        :value="inspection.card.valueText"
        :value-tone="inspection.card.valueTone"
        :muted="inspection.disabled"
      >
        <template #icon>
          <GameIcon
            :kind="inspection.card.icon.kind"
            :id="inspection.card.icon.id"
            :monochrome="inspection.card.icon.kind === 'constellations' || inspection.card.icon.kind === 'buffs'"
            :size="inspection.card.icon.kind === 'elements' ? 26 : 36"
          >
            <template #fallback><GameIcon kind="stats" id="elementalMastery" :size="28" /></template>
          </GameIcon>
        </template>
        <template v-if="inspection.canToggleDisable" #trailing>
          <input
            type="checkbox"
            class="buff-check-input"
            :checked="!inspection.disabled"
            :disabled="locked"
            :aria-label="inspection.disabled ? '启用增益' : '禁用增益'"
            @change="toggleRevision(
              inspection.bar.instanceIds,
              !($event.target as HTMLInputElement).checked,
              inspection.isConfirmedRecord ? inspection.bar.recordId : undefined,
            )"
          >
        </template>
      </CalculatorChoiceCard>
    </div>

    <div class="axis-dock-grid" :class="`dock-${dock ?? 'floating'}`">
      <div class="axis-dock-col">
        <span class="axis-block-label">增益信息</span>
        <div class="axis-kv-grid single-col-narrow">
          <div class="axis-kv-line"><span>来源</span><strong>{{ inspection.sourceLabel }}</strong></div>
          <div class="axis-kv-line"><span>受益者</span><strong>{{ inspection.recipientSummary }}</strong></div>
          <div class="axis-kv-line">
            <span>覆盖区间</span>
            <strong v-if="inspection.bar.permanent">常驻生效（全轴覆盖）</strong>
            <strong v-else>{{ (inspection.startMs / 1000).toFixed(2) }}s 至 {{ (inspection.endMs / 1000).toFixed(2) }}s</strong>
          </div>
          <div v-if="!inspection.bar.permanent" class="axis-kv-line">
            <span>持续时长</span>
            <strong>{{ (inspection.durationMs / 1000).toFixed(2) }}s{{ inspection.maxDurationMs ? `（默认 ${(inspection.maxDurationMs / 1000).toFixed(1)}s）` : '' }}</strong>
          </div>
          <div v-if="inspection.parentRecordId && inspection.parentRecordLabel" class="axis-kv-line">
            <span>所属组合</span>
            <strong>{{ inspection.parentRecordLabel }}</strong>
          </div>
          <div v-if="inspection.bar.snapshot" class="axis-kv-line"><span>快照状态</span><strong>已锁面板</strong></div>
        </div>
      </div>

      <fieldset class="axis-dock-col buff-edit-fields" :disabled="locked">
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
              :min="inspection.startMs + 1"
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
              max="3600000"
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
          <label v-if="activeRecipientSpec">
            {{ activeRecipientSpec.label }}
            <select
              class="axis-compact-select"
              :aria-label="activeRecipientSpec.label"
              :value="activeRecipientSpec.recipientId"
              @change="updateBuffRecipient"
            >
              <option v-for="cand in activeRecipientSpec.candidates" :key="cand.id" :value="cand.id">
                {{ cand.name }}
              </option>
            </select>
          </label>
        </div>

        <div v-if="activeRecipientSpec?.canSplit && inspection.isConfirmedRecord && inspection.bar.recordId" class="split-row">
          <label class="split-field">
            拆出后半段给
            <select
              v-model="splitTargetId"
              class="axis-compact-select"
              aria-label="拆分目标队员"
            >
              <option
                v-for="cand in activeRecipientSpec.candidates"
                :key="`split-${cand.id}`"
                :value="cand.id"
              >
                {{ cand.name }}
              </option>
            </select>
          </label>
          <button
            type="button"
            class="ui-action soft"
            data-size="md"
            data-accent="anemo"
            title="从当前区间中点拆分为两段，后半段归属所选队员"
            @click="splitBuffToTeammate"
          >
            拆段
          </button>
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
      </fieldset>
    </div>
  </div>
</template>

<style scoped>
.buff-inspector-stack {
  display: grid;
  gap: 8px;
  min-width: 0;
}

.buff-card-shell {
  padding: 10px;
  border: 1px solid var(--line);
  border-top: 2px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface-raised);
  min-width: 0;
}

.buff-card-shell.chosen {
  border-top-color: var(--element-hydro-primary);
}

.buff-card-shell.muted {
  background: color-mix(in srgb, var(--neutral-canvas) 72%, var(--surface-raised));
}

.buff-card-shell :deep(.choice-card) {
  min-height: 0;
}

.buff-card-shell :deep(.title),
.buff-card-shell :deep(.title strong) {
  font-size: var(--font-body);
}

.buff-card-shell :deep(.official),
.buff-card-shell :deep(.meta-row),
.buff-card-shell :deep(.note),
.buff-card-shell :deep(.value),
.buff-card-shell :deep(.code),
.buff-card-shell :deep(.scope-tag),
.buff-card-shell :deep(.origin-tag) {
  font-size: var(--font-timeline-compact);
}

.buff-check-input {
  appearance: none;
  -webkit-appearance: none;
  flex: none;
  width: 20px;
  height: 20px;
  min-height: 20px;
  padding: 0;
  border: 1.5px solid var(--muted);
  border-radius: 6px;
  background: var(--surface-raised);
  cursor: pointer;
  display: grid;
  place-items: center;
}

.buff-check-input:checked {
  border-color: var(--element-hydro-deep);
  background: var(--element-hydro-deep);
}

.buff-check-input:checked::after {
  content: '';
  width: 5px;
  height: 9px;
  border: solid #fff;
  border-width: 0 2px 2px 0;
  transform: rotate(42deg) translate(-1px, -1px);
}

.buff-edit-fields {
  border: 0;
  padding: 0;
  margin: 0;
  min-width: 0;
}

label {
  display: grid;
  font-size: var(--font-timeline-compact);
  gap: 4px;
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

.split-row {
  display: flex;
  flex-wrap: wrap;
  align-items: end;
  gap: 8px;
}

.split-field {
  flex: 1 1 140px;
}
</style>
