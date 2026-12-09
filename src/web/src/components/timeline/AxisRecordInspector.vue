<script setup lang="ts">
import { computed } from 'vue';
import {
  findBuildHit,
  subjectFacts,
  type EvaluationResult,
  type Project,
} from '@leyline/schema';
import { ordinaryReactions } from '@leyline/schema/hit-bindings';
import {
  buildActionGroupInspection,
  buildTimelineBuffInspection,
  buildTimelineDamageDiagnosis,
  editableRecordDefinitions,
  estimateActionTiming,
  recordLayerOf,
  stripSeparatorDot,
  type ProjectedBuffBar,
  type TimelineProjectBuffEdit,
  type TimelineRecordEdit,
} from '../../domain/timeline';
import type { getDamagePresentation } from '../../domain/workbench/workbench-display';
import {
  definitionLabel,
  recordLabel,
  timelineLayerLabels,
} from '../../domain/shared/workbench-labels';
import AxisActionGroupSection from './AxisActionGroupSection.vue';
import AxisBuffInspector from './AxisBuffInspector.vue';
import AxisDamageBuffsColumn from './AxisDamageBuffsColumn.vue';
import AxisDamageDiagnosisSection from './AxisDamageDiagnosisSection.vue';
import AxisDamageFactsColumn from './AxisDamageFactsColumn.vue';
import AxisMultiSelectInspector from './AxisMultiSelectInspector.vue';
import AxisOverviewSection from './AxisOverviewSection.vue';
import AxisRecordFormSection, { type ActionTimingSummary, type SelectedHitMeta } from './AxisRecordFormSection.vue';

const props = withDefaults(defineProps<{
  project: Project;
  result?: EvaluationResult;
  selected?: Project['timeline'][number];
  selectedIds?: readonly string[];
  selectedResult?: EvaluationResult['points'][number];
  selectedBuffBar?: ProjectedBuffBar;
  presentation: ReturnType<typeof getDamagePresentation>;
  selectedTarget: boolean;
  locked?: boolean;
  dock?: 'bottom' | 'right';
  collapsed?: boolean;
}>(), {
  dock: 'bottom',
  collapsed: false,
});

const emit = defineEmits<{
  'toggle-collapse': [];
  edit: [id: string, edit: TimelineRecordEdit];
  'buff-edit': [edit: TimelineProjectBuffEdit];
  'move-time': [id: string, timeMs: number];
  remove: [id: string];
  'batch-shift': [deltaMs: number];
  'batch-clone': [];
  'batch-delete': [];
  'batch-target': [checked: boolean];
  'open-observations': [];
  'open-target': [];
  'jump-record': [id: string];
}>();

const multiSelection = computed(() => {
  const ids = new Set(props.selectedIds ?? []);
  if (ids.size <= 1) return null;
  const rows = props.project.timeline.filter(entry => ids.has(entry.id));
  if (rows.length <= 1) return null;
  const minMs = Math.min(...rows.map(entry => entry.timeMs));
  const maxMs = Math.max(...rows.map(entry => entry.timeMs));
  const damageCount = rows.filter(entry => entry.kind === 'damage').length;
  return { count: rows.length, minMs, maxMs, damageCount };
});

const buffInspection = computed(() => {
  if (multiSelection.value || !props.selectedBuffBar) return null;
  return buildTimelineBuffInspection(props.project, props.result, props.selectedBuffBar);
});

const damageDiagnosis = computed(() => {
  if (multiSelection.value || buffInspection.value) return null;
  if (!props.selected || props.selected.kind !== 'damage') return null;
  return buildTimelineDamageDiagnosis(props.project, props.result, props.selected, props.selectedResult);
});

const actionGroup = computed(() => {
  if (multiSelection.value || buffInspection.value) return null;
  if (!props.selected || props.selected.kind !== 'action') return null;
  return buildActionGroupInspection(props.project, props.selected, props.result);
});

const selectedDerivedParentExists = computed(() => {
  if (multiSelection.value || buffInspection.value || !props.selected?.derivedFrom) return false;
  const parentId = props.selected.derivedFrom.actionRecordId;
  return props.project.timeline.some(entry => entry.id === parentId);
});

const scheduledActions = computed(() => new Map(props.result?.schedule?.actions.map(action => [action.actionRecordId, action])));
function actionTiming(record: Project['timeline'][number]): ActionTimingSummary {
  return scheduledActions.value.get(record.id) ?? estimateActionTiming(props.project, record);
}

const axisCounts = computed(() => ({
  actionCount: props.project.timeline.filter(entry => recordLayerOf(entry) === 'action').length,
  damageCount: props.project.timeline.filter(entry => entry.kind === 'damage').length,
}));

const selectedTypeLabel = computed(() => (props.selected ? timelineLayerLabels[recordLayerOf(props.selected)] : ''));

const selectedHitMeta = computed<SelectedHitMeta | null>(() => {
  const record = props.selected;
  if (!record?.damage) return null;
  const actor = props.project.candidate.actors.find(entry => entry.id === record.actor);
  const build = actor?.build;
  const rule = findBuildHit(build, record.damage.hit)?.hit.confirmedProc;
  const facts = subjectFacts(record.damage.facts, { kind: 'event' });
  const flag = rule && facts?.[rule.confirmedFact]?.value;
  const contacts = facts?.targetsHit?.value;
  const sources = rule
    ? props.project.timeline.filter(source => {
        if (source.actor !== record.actor || source.damage?.hit.definition.group !== 'characters') return false;
        if (source.timeMs > record.timeMs || (source.timeMs === record.timeMs && source.order >= record.order)) return false;
        const category = findBuildHit(build, source.damage.hit)?.hit.category;
        return Boolean(category && rule.sourceCategories.includes(category));
      })
    : [];
  const reactions = ordinaryReactions(build?.character.identity.element ?? actor?.element);
  return {
    rule,
    sources,
    reactions,
    confirmation: flag?.kind === 'boolean' ? String(flag.value) : '',
    contacts: contacts?.kind === 'quantity' ? contacts.value : '',
  };
});

const definitions = computed(() => (props.selected ? editableRecordDefinitions(props.project, props.selected) : []));
const reactionValue = computed(() => {
  const reaction = props.selected?.damage?.reaction;
  return typeof reaction === 'object' ? reaction?.type ?? '' : reaction ?? '';
});

const selectedActionTiming = computed<ActionTimingSummary | null>(() => {
  if (!props.selected || recordLayerOf(props.selected) !== 'action') return null;
  return actionTiming(props.selected);
});

function submit(edit: TimelineRecordEdit) {
  if (props.selected && !props.locked) emit('edit', props.selected.id, edit);
}

function moveSelectedTime(ms: number) {
  if (props.selected) emit('move-time', props.selected.id, ms);
}

const formatNumber = (value: number | null | undefined) =>
  value === null || value === undefined || !Number.isFinite(value)
    ? '待确认'
    : value.toLocaleString('zh-CN', { useGrouping: false, maximumFractionDigits: 4 });

function cleanText(value: string): string {
  return stripSeparatorDot(value);
}
</script>

<template>
  <aside
    class="record-inspector library-section"
    :class="[`dock-${dock}`, { collapsed: dock === 'bottom' && collapsed }]"
    aria-label="所选记录详情"
  >
    <!-- Header Bar (Shared between bottom dock & right sidebar) -->
    <div class="inspector-head">
      <div class="head-lead">
        <button
          v-if="dock === 'bottom'"
          type="button"
          class="ui-action soft head-ic"
          data-size="sm"
          :aria-expanded="!collapsed"
          :aria-label="collapsed ? '展开详情面板' : '收起详情面板'"
          :title="collapsed ? '展开详情面板' : '收起详情面板以最大化画布'"
          @click="emit('toggle-collapse')"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path :d="collapsed ? 'm9 6 6 6-6 6' : 'm6 9 6 6 6-6'" />
          </svg>
        </button>

        <template v-if="multiSelection">
          <span class="subtle-tag">已选 {{ multiSelection.count }} 项</span>
          <strong class="head-title">{{ (multiSelection.minMs / 1000).toFixed(2) }}s 至 {{ (multiSelection.maxMs / 1000).toFixed(2) }}s</strong>
        </template>
        <template v-else-if="buffInspection">
          <span class="subtle-tag" :class="buffInspection.disabled ? 'warn-tag' : 'overview'">增益</span>
          <strong class="head-title">{{ buffInspection.label }}</strong>
          <span class="subtle-tag" :class="buffInspection.disabled ? 'warn-tag' : ''">
            {{ buffInspection.disabled ? '已禁用' : buffInspection.bar.unconfirmed ? '待确认' : '生效中' }}
          </span>
        </template>
        <template v-else-if="selected">
          <span class="subtle-tag">{{ selectedTypeLabel }}</span>
          <strong class="head-title">{{ cleanText(recordLabel(project, selected.id)) }}</strong>
          <span v-if="dock === 'bottom' && collapsed && selected.kind === 'damage'" class="head-dmg-inline">
            {{ formatNumber(selectedResult?.value) }}
          </span>
        </template>
        <template v-else>
          <span class="subtle-tag overview">轴概览</span>
          <strong class="head-title">{{ axisCounts.actionCount }} 动作 / {{ axisCounts.damageCount }} 伤害</strong>
        </template>
      </div>

      <div class="head-actions">
        <button
          v-if="buffInspection?.triggerRecordId"
          type="button"
          class="ui-action soft"
          data-size="md"
          data-accent="anemo"
          @click="emit('jump-record', buffInspection.triggerRecordId)"
        >
          定位触发动作 ↗
        </button>
        <template v-else-if="selected && !multiSelection && !buffInspection && selected.derivedFrom">
          <button
            v-if="selectedDerivedParentExists"
            type="button"
            class="ui-action soft"
            data-size="md"
            data-accent="anemo"
            aria-label="定位父动作"
            @click="emit('jump-record', selected.derivedFrom.actionRecordId)"
          >
            定位父动作 ↗
          </button>
          <button
            type="button"
            class="ui-action soft"
            data-size="md"
            data-accent="hydro"
            :disabled="locked"
            aria-label="解除组合"
            title="解除与父动作的联动，改为独立记录"
            @click="submit({ field: 'ungroup' })"
          >
            解除组合
          </button>
        </template>
        <button
          v-if="buffInspection?.isConfirmedRecord && buffInspection.bar.recordId"
          type="button"
          class="ui-action soft head-ic"
          data-size="md"
          data-accent="pyro"
          aria-label="删除所选增益记录"
          title="删除所选增益记录"
          @click="emit('remove', buffInspection.bar.recordId)"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" /></svg>
        </button>
        <button
          v-else-if="selected && !multiSelection && !buffInspection"
          type="button"
          class="ui-action soft head-ic"
          data-size="md"
          data-accent="pyro"
          :disabled="locked"
          aria-label="删除所选记录"
          title="删除所选记录 (Delete)"
          @click="emit('remove', selected.id)"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" /></svg>
        </button>
        <button
          type="button"
          class="ui-action soft"
          data-size="md"
          data-accent="hydro"
          title="录入战斗事件、角色附着、技能治疗、场景效果与状态区间"
          @click="emit('open-observations')"
        >补充观测</button>
      </div>
    </div>

    <!-- Body (hidden when bottom dock collapsed) -->
    <div v-if="!(dock === 'bottom' && collapsed)" class="inspector-body">
      <AxisMultiSelectInspector
        v-if="multiSelection"
        :damage-count="multiSelection.damageCount"
        :dock="dock"
        @batch-shift="deltaMs => emit('batch-shift', deltaMs)"
        @batch-clone="emit('batch-clone')"
        @batch-delete="emit('batch-delete')"
        @batch-target="checked => emit('batch-target', checked)"
      />

      <AxisBuffInspector
        v-else-if="buffInspection"
        :inspection="buffInspection"
        :dock="dock"
        @edit="(id, edit) => emit('edit', id, edit)"
        @buff-edit="edit => emit('buff-edit', edit)"
        @move-time="(id, ms) => emit('move-time', id, ms)"
      />

      <div v-else-if="selected && selected.kind === 'damage' && damageDiagnosis" class="damage-inspector-stack">
        <AxisDamageDiagnosisSection
          :selected="selected"
          :selected-result="selectedResult"
          :diagnosis="damageDiagnosis"
          :presentation="presentation"
          :reactions="selectedHitMeta?.reactions ?? []"
          :reaction-value="reactionValue"
          :locked="locked"
          @edit="submit"
          @open-target="emit('open-target')"
        />
        <div class="dock-grid">
          <AxisDamageBuffsColumn
            :active-buffs="damageDiagnosis.activeBuffs"
            :inactive-buffs="damageDiagnosis.inactiveBuffs"
            :locked="locked"
            @edit="submit"
            @buff-edit="edit => emit('buff-edit', edit)"
          />
          <AxisRecordFormSection
            :project="project"
            :selected="selected"
            :diagnosis="damageDiagnosis"
            :hit-meta="selectedHitMeta"
            :reaction-value="reactionValue"
            :selected-target="selectedTarget"
            :locked="locked"
            @edit="submit"
            @move-time="moveSelectedTime"
          />
          <AxisDamageFactsColumn
            :diagnosis="damageDiagnosis"
            :selected-result="selectedResult"
            :locked="locked"
            @edit="submit"
          />
        </div>
      </div>

      <div v-else-if="selected" class="dock-grid" :class="{ 'action-group-grid': Boolean(actionGroup) }">
        <div class="dock-col">
          <AxisActionGroupSection
            v-if="actionGroup"
            :action-group="actionGroup"
            :locked="locked"
            @replace-derived-hit="(hitRecordId, hitId) => submit({ field: 'replace-derived-hit', hitRecordId, hitId })"
            @append-derived-hit="hitId => submit({ field: 'append-derived-hit', hitId })"
            @jump-record="id => emit('jump-record', id)"
            @ungroup="id => emit('edit', id, { field: 'ungroup' })"
            @remove="id => emit('remove', id)"
          />
          <p v-if="selected.definition" class="muted def-name">{{ cleanText(definitionLabel(project, selected.definition)) }}</p>
          <details v-if="selectedResult?.sources?.length" class="node-details">
            <summary>节点来源</summary>
            <code v-for="source in selectedResult.sources" :key="source.path" class="source-path">{{ source.path }}</code>
          </details>
        </div>

        <AxisRecordFormSection
          :project="project"
          :selected="selected"
          :selected-target="selectedTarget"
          :action-timing="selectedActionTiming"
          :definitions="definitions"
          :locked="locked"
          @edit="submit"
          @move-time="moveSelectedTime"
        />
      </div>

      <AxisOverviewSection
        v-else
        :project="project"
        :result="result"
        :dock="dock"
        @open-target="emit('open-target')"
        @jump-record="id => emit('jump-record', id)"
      />
    </div>
  </aside>
</template>

<style scoped>
.record-inspector,
.record-inspector * {
  box-sizing: border-box;
}

.record-inspector.library-section {
  padding: 10px 14px;
  display: grid;
  gap: 10px;
  min-width: 0;
  font-size: var(--font-timeline-compact);
}

.record-inspector :deep(.ui-action) {
  font-size: var(--font-timeline-compact);
  line-height: 1;
}

.record-inspector.dock-right {
  align-self: start;
  position: sticky;
  top: 12px;
}

.record-inspector.library-section.dock-bottom.collapsed {
  padding: 6px 12px;
  gap: 0;
}

.inspector-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.head-lead,
.head-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.head-title {
  font-size: var(--font-body);
  overflow-wrap: anywhere;
}

.head-dmg-inline {
  color: var(--element-anemo-deep);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.record-inspector .head-ic {
  width: var(--control-height-md);
  padding: 0;
}

.record-inspector .head-ic[data-size='sm'] {
  width: var(--control-height-sm);
}

.subtle-tag {
  color: var(--element-hydro-deep);
  background: var(--element-hydro-light);
  border: 1px solid var(--element-hydro-primary);
  border-radius: 5px;
  padding: 2px 7px;
  font-weight: 700;
  white-space: nowrap;
}

.subtle-tag.overview {
  color: var(--element-anemo-deep);
  background: var(--element-anemo-light);
  border-color: var(--element-anemo-primary);
}

.subtle-tag.warn-tag {
  color: var(--element-pyro-deep);
  background: var(--element-pyro-light);
  border-color: var(--element-pyro-primary);
}

.inspector-body {
  border-top: 1px solid var(--neutral-line);
  padding-top: 10px;
  min-width: 0;
}

.damage-inspector-stack {
  display: grid;
  gap: 10px;
  min-width: 0;
}

.dock-grid {
  display: grid;
  gap: 12px;
  min-width: 0;
}

.dock-bottom .dock-grid {
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 240px), 1fr));
  align-items: start;
}

.dock-bottom .dock-grid.action-group-grid {
  grid-template-columns: minmax(0, 1.5fr) minmax(min(100%, 240px), 1fr);
}

.dock-right .dock-grid {
  grid-template-columns: minmax(0, 1fr);
}

.dock-col {
  display: grid;
  gap: 8px;
  min-width: 0;
  align-content: start;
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

.def-name {
  overflow-wrap: anywhere;
}
</style>
