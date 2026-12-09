<script setup lang="ts">
import type {
  InspectorActiveBuffEntry,
  InspectorInactiveBuffEntry,
  TimelineProjectBuffEdit,
  TimelineRecordEdit,
} from '../../domain/timeline';

const props = defineProps<{
  activeBuffs: readonly InspectorActiveBuffEntry[];
  inactiveBuffs: readonly InspectorInactiveBuffEntry[];
  locked?: boolean;
}>();

const emit = defineEmits<{
  edit: [edit: TimelineRecordEdit];
  'buff-edit': [edit: TimelineProjectBuffEdit];
}>();

function toggleRevision(instanceIds: readonly string[], disabled: boolean, recordId?: string) {
  emit('buff-edit', { kind: 'toggle-revision', instanceIds, disabled, recordId });
}

function applyExplicitEffect(instanceId: string) {
  if (!props.locked) emit('edit', { field: 'effectApplication', instanceId, active: true });
}
</script>

<template>
  <div class="dock-col">
    <div class="buff-block">
      <span class="block-label">生效增益（{{ activeBuffs.length }}）</span>
      <div v-if="activeBuffs.length" class="diag-buff-list">
        <div v-for="buff in activeBuffs" :key="buff.id" class="diag-buff-row active">
          <div class="diag-buff-main">
            <strong>{{ buff.label }}</strong>
            <span class="diag-buff-src">{{ buff.sourceLabel }}</span>
            <span v-if="buff.readouts.length" class="diag-buff-val">{{ buff.readouts.join(' / ') }}</span>
          </div>
          <button
            v-if="buff.canDisable && buff.instanceId"
            type="button"
            class="ui-action soft"
            data-size="sm"
            data-accent="pyro"
            @click="toggleRevision([buff.instanceId], true)"
          >
            禁用
          </button>
        </div>
      </div>
      <span v-else class="muted">无生效增益</span>
    </div>

    <details v-if="inactiveBuffs.length" class="node-details" :open="inactiveBuffs.some(b => b.reason !== 'untriggered')">
      <summary>未生效与缺条件增益（{{ inactiveBuffs.length }}）</summary>
      <div class="diag-buff-list">
        <div v-for="buff in inactiveBuffs" :key="buff.id" class="diag-buff-row inactive">
          <div class="diag-buff-main">
            <strong>{{ buff.label }}</strong>
            <span class="diag-buff-src">{{ buff.sourceLabel }}</span>
            <span class="diag-buff-reason">{{ buff.reasonLabel }}</span>
          </div>
          <button
            v-if="buff.canEnableRevision && buff.instanceId"
            type="button"
            class="ui-action soft"
            data-size="sm"
            data-accent="anemo"
            @click="toggleRevision([buff.instanceId], false)"
          >
            启用
          </button>
          <button
            v-else-if="buff.explicit && buff.instanceId"
            type="button"
            class="ui-action soft"
            data-size="sm"
            data-accent="hydro"
            :disabled="locked"
            @click="applyExplicitEffect(buff.instanceId)"
          >
            适用
          </button>
        </div>
      </div>
    </details>
  </div>
</template>

<style scoped>
.dock-col {
  display: grid;
  gap: 8px;
  min-width: 0;
  align-content: start;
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

.diag-buff-list {
  display: grid;
  gap: 5px;
  margin-top: 4px;
}

.diag-buff-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 8px;
  border-radius: 6px;
  border: 1px solid var(--line);
  background: var(--surface-raised);
  min-width: 0;
}

.diag-buff-row.active {
  border-color: var(--element-anemo-primary);
  background: color-mix(in srgb, var(--element-anemo-light) 35%, var(--surface-raised));
}

.diag-buff-row.inactive {
  border-style: dashed;
  background: var(--surface-subtle);
}

.diag-buff-main {
  display: grid;
  gap: 2px;
  min-width: 0;
}

.diag-buff-main strong {
  color: var(--ink);
  overflow-wrap: anywhere;
}

.diag-buff-src,
.diag-buff-reason {
  color: var(--neutral-muted);
  overflow-wrap: anywhere;
}

.diag-buff-val {
  color: var(--element-anemo-deep);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}

.node-details {
  color: var(--neutral-muted);
  min-width: 0;
}

.node-details > summary {
  cursor: pointer;
  font-weight: 700;
}

.muted {
  color: var(--neutral-muted);
  line-height: 1.5;
}
</style>
