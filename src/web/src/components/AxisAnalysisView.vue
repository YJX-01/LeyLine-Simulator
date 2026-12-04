<script setup lang="ts">
import { computed } from 'vue';
import type { EvaluationResult, Project } from '@leyline/schema';
import { recordLabel, statusLabel } from '../domain/shared/workbench-labels';
import CombatChangeList from './CombatChangeList.vue';
import LibraryEmptyState from './LibraryEmptyState.vue';

const props = defineProps<{
  project: Project;
  result: EvaluationResult;
  recordTimes: ReadonlyMap<string, number>;
}>();

const emit = defineEmits<{
  'navigate-team': [];
  'navigate-timeline': [];
  'open-point': [id: string];
  'toggle-damage': [id: string, checked: boolean];
}>();

const totalDamage = computed(() => props.result.totalValue);

const formatNumber = (value: number | null | undefined) =>
  value === null || value === undefined || !Number.isFinite(value)
    ? '待确认'
    : value.toLocaleString('zh-CN', { useGrouping: false, maximumFractionDigits: 4 });

const formatDamageNumber = (value: number | null | undefined, subtotal?: number) =>
  value == null && subtotal !== undefined ? '已知小计 ' + formatNumber(subtotal) : formatNumber(value);

function damageShare(value: number | null | undefined) {
  return totalDamage.value ? Math.max(0, Math.min(100, (value ?? 0) / totalDamage.value * 100)) : 0;
}

function toggleDamage(id: string, event: Event) {
  emit('toggle-damage', id, (event.target as HTMLInputElement).checked);
}
</script>

<template>
  <div class="axis-analysis">
    <section class="library-section analysis-summary" aria-label="伤害构成">
      <div class="library-page-toolbar">
        <h2>伤害构成</h2>
        <span v-if="result.points.length" class="library-page-status">{{ statusLabel(result.status) }}</span>
        <div class="library-page-actions">
          <button class="ui-action soft" data-size="md" @click="emit('navigate-team')">调整候选配装</button>
        </div>
      </div>
      <dl class="axis-totals">
        <div>
          <dt>全轴总伤害</dt>
          <dd data-testid="workspace-total">{{ formatDamageNumber(result.totalValue, result.knownSubtotal) }}</dd>
        </div>
        <div>
          <dt>目标伤害</dt>
          <dd>{{ formatDamageNumber(result.objectiveValue, result.objectiveKnownSubtotal) }}</dd>
        </div>
        <div>
          <dt>伤害点</dt>
          <dd>{{ result.points.length }}</dd>
        </div>
      </dl>
      <CombatChangeList v-if="result.combatChanges?.length" :changes="result.combatChanges" :team="project.candidate.actors" />
    </section>

    <section class="library-section analysis-results" aria-label="逐点贡献">
      <div class="library-page-toolbar">
        <h2>逐点贡献</h2>
        <span v-if="result.points.length" class="library-page-status">勾选计入目标</span>
      </div>
      <ul v-if="result.points.length" class="analysis-list">
        <li v-for="point in result.points" :key="point.id" class="analysis-row" data-card-action="detail">
          <label class="analysis-target">
            <input
              type="checkbox"
              :aria-label="`目标 ${recordLabel(project, point.id)}`"
              :checked="!project.objective.damageIds || project.objective.damageIds.includes(point.id)"
              @change="toggleDamage(point.id, $event)"
            >
          </label>
          <button
            class="analysis-point card-action-trigger"
            :data-analysis-id="point.id"
            :aria-label="`分析定位 ${recordLabel(project, point.id)}`"
            @click="emit('open-point', point.id)"
          >
            <span class="analysis-point-name">
              {{ recordLabel(project, point.id) }}
              <small>{{ recordTimes.get(point.id) }} 毫秒</small>
            </span>
            <span class="analysis-track" aria-hidden="true">
              <i :style="{ width: `${damageShare(point.value)}%` }"></i>
            </span>
            <strong>{{ formatDamageNumber(point.value) }}</strong>
            <span aria-hidden="true">↗</span>
          </button>
        </li>
      </ul>
      <LibraryEmptyState v-else title="还没有伤害点" action="返回轴编辑" @action="emit('navigate-timeline')" />
    </section>
  </div>
</template>

<style scoped>
.axis-analysis {
  display: grid;
  gap: 12px;
  min-width: 0;
}

.axis-totals {
  display: flex;
  flex-wrap: wrap;
  gap: 12px 24px;
  flex: 1;
  min-width: 0;
  margin: 0;
  font-variant-numeric: tabular-nums;
}

.axis-totals > div {
  display: grid;
  gap: 4px;
  flex: 1 1 125px;
  min-width: 0;
}

.axis-totals dt {
  color: var(--muted);
}

.axis-totals dd {
  margin: 0;
  color: var(--element-anemo-deep);
  font-size: var(--font-dialog);
  font-weight: 700;
  overflow-wrap: anywhere;
}

.analysis-summary,
.analysis-results {
  display: grid;
  gap: 12px;
}

.analysis-summary h2,
.analysis-results h2 {
  font-size: var(--font-control);
}

.analysis-summary .axis-totals {
  padding-top: 12px;
  border-top: 1px solid var(--line);
}

.analysis-list {
  display: grid;
  gap: 8px;
  padding: 0;
  margin: 0;
  list-style: none;
}

.analysis-row {
  display: grid;
  grid-template-columns: 40px minmax(0, 1fr);
  align-items: stretch;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface);
}

.analysis-row > .analysis-target {
  display: grid;
  place-items: center;
  cursor: pointer;
}

button.analysis-point {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.6fr) auto auto;
  gap: 12px;
  align-items: center;
  min-width: 0;
  padding: 8px 12px 8px 4px;
  border: 0;
  background: none;
  text-align: left;
}

.analysis-point-name,
.analysis-point > strong {
  overflow-wrap: anywhere;
}

.analysis-point-name {
  font-size: var(--font-control);
  font-weight: 700;
}

.analysis-point-name small {
  display: block;
  color: var(--muted);
  font-weight: 400;
}

.analysis-point > strong {
  color: var(--element-anemo-deep);
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.analysis-track {
  height: 8px;
  border-radius: 4px;
  background: var(--element-anemo-light);
  overflow: hidden;
}

.analysis-track > i {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--element-anemo-primary);
}

@media (max-width: 600px) {
  .analysis-summary .axis-totals {
    column-gap: 10px;
  }

  .analysis-summary .axis-totals > div {
    flex-basis: 84px;
  }

  button.analysis-point {
    grid-template-columns: minmax(0, 1fr) minmax(64px, auto) auto;
    gap: 6px 8px;
  }

  .analysis-track {
    grid-column: 1 / -1;
    grid-row: 2;
  }
}
</style>
