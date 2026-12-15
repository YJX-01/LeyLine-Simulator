<script setup lang="ts">
import { computed } from 'vue';
import type { EvaluationResult, Project } from '@leyline/schema';
import { estimateActionTiming, formatTimelineTime, recordLayerOf, type TimeUnit } from '../../domain/timeline';
import { actorLabel } from '../../domain/shared/workbench-labels';

const props = withDefaults(defineProps<{
  project: Project;
  result?: EvaluationResult;
  timeUnit?: TimeUnit;
  fps?: number;
  dock?: 'bottom' | 'right' | 'floating';
}>(), {
  timeUnit: 's',
  fps: 60,
  dock: 'floating',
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
  for (const override of props.project.stateOverrides ?? []) {
    spanMs = Math.max(spanMs, override.endMs ?? override.startMs);
  }
  const totalDamage = props.result?.totalValue ?? null;
  const effectiveDamage = totalDamage ?? props.result?.knownSubtotal ?? null;
  const dps = effectiveDamage !== null && spanMs > 0 ? Math.round(effectiveDamage / (spanMs / 1000)) : null;
  const warnings = (props.result?.schedule?.actions ?? []).flatMap(action =>
    action.warnings.map(warning => ({
      id: action.actionRecordId,
      timeMs: action.startMs,
      actor: actorLabel(props.project, action.actorId),
      label: warning.kind === 'energy' ? '能量不足' : '冷却中',
    })),
  );
  return { spanMs, totalDamage, dps, warnings };
});

const formatNumber = (value: number | null | undefined) =>
  value === null || value === undefined || !Number.isFinite(value)
    ? '待确认'
    : value.toLocaleString('zh-CN', { useGrouping: false, maximumFractionDigits: 4 });
</script>

<template>
  <div class="axis-dock-grid" :class="`dock-${dock}`">
    <div class="axis-dock-col">
      <div class="axis-kv-grid">
        <div class="axis-kv-line"><span>总伤</span><strong data-testid="workspace-total">{{ formatNumber(overview.totalDamage) }}</strong></div>
        <div class="axis-kv-line"><span>DPS</span><strong>{{ formatNumber(overview.dps) }}</strong></div>
        <div class="axis-kv-line"><span>轴长</span><strong>{{ formatTimelineTime(overview.spanMs, timeUnit, fps) }}</strong></div>
        <div class="axis-kv-line"><span>目标等级</span><strong>{{ project.enemy ? `Lv.${project.enemy.level}` : '未设置' }}</strong></div>
      </div>
      <button type="button" class="ui-action soft" data-size="md" @click="emit('open-target')">调整目标抗性</button>
    </div>
    <div class="axis-dock-col">
      <span class="axis-block-label">可执行性告警</span>
      <div v-if="overview.warnings.length" class="warn-list">
        <button
          v-for="(warn, idx) in overview.warnings"
          :key="`${warn.id}-${idx}`"
          type="button"
          class="warn-jump"
          @click="emit('jump-record', warn.id)"
        >
          <span>{{ formatTimelineTime(warn.timeMs, timeUnit, fps) }} {{ warn.actor }}</span>
          <span>{{ warn.label }} ↗</span>
        </button>
      </div>
      <span v-else class="axis-muted">当前无能量或冷却告警</span>
    </div>
  </div>
</template>

<style scoped>
.warn-list {
  display: grid;
  gap: 6px;
}

.warn-jump {
  --button-hover-border: var(--element-pyro-deep);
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
</style>
