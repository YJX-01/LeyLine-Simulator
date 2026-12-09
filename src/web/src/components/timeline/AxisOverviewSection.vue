<script setup lang="ts">
import { computed } from 'vue';
import type { EvaluationResult, Project } from '@leyline/schema';
import { estimateActionTiming, recordLayerOf } from '../../domain/timeline';
import { actorLabel } from '../../domain/shared/workbench-labels';

const props = withDefaults(defineProps<{
  project: Project;
  result?: EvaluationResult;
  dock?: 'bottom' | 'right';
}>(), {
  dock: 'bottom',
});

const emit = defineEmits<{
  'open-target': [];
  'jump-record': [id: string];
}>();

const scheduledActions = computed(() => new Map(props.result?.schedule?.actions.map(action => [action.actionRecordId, action])));

const overview = computed(() => {
  let spanMs = 0;
  for (const record of props.project.timeline) {
    const timing = recordLayerOf(record) === 'action'
      ? (scheduledActions.value.get(record.id) ?? estimateActionTiming(props.project, record)).windupMs
      : 0;
    spanMs = Math.max(spanMs, record.timeMs + timing);
  }
  for (const interval of props.project.combatStates ?? []) {
    spanMs = Math.max(spanMs, interval.endMs);
  }
  const totalDamage = props.result?.totalValue ?? null;
  const effectiveDamage = totalDamage ?? props.result?.knownSubtotal ?? null;
  const dps = effectiveDamage !== null && spanMs > 0 ? Math.round(effectiveDamage / (spanMs / 1000)) : null;
  const warnings = (props.result?.combatChanges ?? [])
    .filter(change => change.status === 'excluded' && (change.kind === 'burst-energy' || change.kind === 'burst-cooldown' || change.kind === 'skill-charge'))
    .map(change => ({
      id: change.source,
      timeMs: change.timeMs,
      actor: actorLabel(props.project, change.actor),
      label: change.kind === 'burst-energy' ? '能量不足' : '冷却中',
    }));
  return { spanMs, totalDamage, dps, warnings };
});

const formatNumber = (value: number | null | undefined) =>
  value === null || value === undefined || !Number.isFinite(value)
    ? '待确认'
    : value.toLocaleString('zh-CN', { useGrouping: false, maximumFractionDigits: 4 });
</script>

<template>
  <div class="dock-grid" :class="`dock-${dock}`">
    <div class="dock-col">
      <div class="parts-grid">
        <div class="field-line"><span>总伤</span><strong data-testid="workspace-total">{{ formatNumber(overview.totalDamage) }}</strong></div>
        <div class="field-line"><span>DPS</span><strong>{{ formatNumber(overview.dps) }}</strong></div>
        <div class="field-line"><span>轴长</span><strong>{{ (overview.spanMs / 1000).toFixed(2) }}s</strong></div>
        <div class="field-line"><span>目标等级</span><strong>{{ project.enemy ? `Lv.${project.enemy.level}` : '未设置' }}</strong></div>
      </div>
      <button type="button" class="ui-action soft" data-size="md" @click="emit('open-target')">调整目标抗性与等级</button>
    </div>
    <div class="dock-col">
      <span class="block-label">可执行性告警</span>
      <div v-if="overview.warnings.length" class="warn-list">
        <button
          v-for="(warn, idx) in overview.warnings"
          :key="`${warn.id}-${idx}`"
          type="button"
          class="warn-jump"
          @click="emit('jump-record', warn.id)"
        >
          <span>{{ (warn.timeMs / 1000).toFixed(2) }}s {{ warn.actor }}</span>
          <span>{{ warn.label }} ↗</span>
        </button>
      </div>
      <span v-else class="muted">当前无能量或冷却告警</span>
    </div>
  </div>
</template>

<style scoped>
.dock-grid {
  display: grid;
  gap: 12px;
  min-width: 0;
}

.dock-grid.dock-bottom {
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 240px), 1fr));
  align-items: start;
}

.dock-grid.dock-right {
  grid-template-columns: minmax(0, 1fr);
}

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

.warn-list {
  display: grid;
  gap: 6px;
}

.warn-jump {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  height: var(--control-height-md);
  min-height: var(--control-height-md);
  padding: 0 10px;
  border: 1px solid var(--element-pyro-primary);
  border-radius: var(--control-radius);
  background: var(--element-pyro-light);
  color: var(--element-pyro-deep);
  font-weight: 700;
}

.muted {
  color: var(--neutral-muted);
  line-height: 1.5;
}
</style>
