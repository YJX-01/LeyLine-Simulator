<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import {
  findBuildHit,
  partyInfusionFact,
  subjectFacts,
  type EvaluationResult,
  type FactSubject,
  type Project,
  type Value,
  type ValueType,
} from '@leyline/schema';
import { absorbedElements, ordinaryReactions } from '@leyline/schema/hit-bindings';
import {
  editableRecordDefinitions,
  type TimelineProjectBuffEdit,
  type TimelineRecordEdit,
} from '../domain/workbench/timeline-record-edit';
import { reactionNames } from '../domain/calculator/factors';
import { radianceLabels } from '../domain/calculator/presentation';
import type { getDamagePresentation } from '../domain/workbench/workbench-display';
import { estimateActionTiming } from '../domain/workbench/timeline-actions';
import {
  buildActionGroupInspection,
  buildTimelineBuffInspection,
  buildTimelineDamageDiagnosis,
  type InspectorAssumptionEntry,
} from '../domain/workbench/timeline-inspector';
import { recordLayerOf, stripSeparatorDot } from '../domain/workbench/timeline-nle';
import type { ProjectedBuffBar } from '../domain/workbench/timeline-projection';
import {
  actorLabel,
  definitionLabel,
  realElementLabel,
  recordLabel,
} from '../domain/shared/workbench-labels';
import FormulaDrilldown from './FormulaDrilldown.vue';
import AxisBuffInspector from './timeline/AxisBuffInspector.vue';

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

const shiftStepMs = ref(100);

const realPartsLabels: Record<string, string> = {
  attack: '攻击力',
  multiplier: '技能倍率',
  bonus: '增伤乘区',
  crit: '暴击乘区',
  defense: '防御乘区',
  resistance: '抗性乘区',
};

const eventEnumLabels: Record<string, string> = {
  none: '无',
  skill: '元素战技',
  burst: '元素爆发',
  'stellar-conduct': '星超导',
  'stellar-swirl': '星扩散',
  'four-winds': '四风将起',
  'azure-fang': '苍噬',
};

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

const appendHitId = ref('');
watch(
  () => actionGroup.value,
  group => {
    if (!group?.candidateHits.length) {
      appendHitId.value = '';
      return;
    }
    if (group.candidateHits.some(cand => cand.hitId === appendHitId.value)) return;
    const primary = group.candidateHits.find(cand => cand.isDefaultPrimary) ?? group.candidateHits[0];
    appendHitId.value = primary?.hitId ?? '';
  },
  { immediate: true },
);

const primaryFactFields = computed(() =>
  (damageDiagnosis.value?.customFactFields ?? []).filter(field =>
    field.isMissing || field.provenance === 'explicit' || field.provenance === 'recorded',
  ),
);

const extraFactFields = computed(() =>
  (damageDiagnosis.value?.customFactFields ?? []).filter(field =>
    !field.isMissing && field.provenance !== 'explicit' && field.provenance !== 'recorded',
  ),
);

const scheduledActions = computed(() => new Map(props.result?.schedule?.actions.map(action => [action.actionRecordId, action])));
function actionTiming(record: Project['timeline'][number]) {
  return scheduledActions.value.get(record.id) ?? estimateActionTiming(props.project, record);
}

const axisOverview = computed(() => {
  const actionCount = props.project.timeline.filter(entry => recordLayerOf(entry) === 'action').length;
  const damageCount = props.project.timeline.filter(entry => entry.kind === 'damage').length;
  let spanMs = 0;
  for (const record of props.project.timeline) {
    const timing = recordLayerOf(record) === 'action' ? actionTiming(record).windupMs : 0;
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
  return { actionCount, damageCount, spanMs, totalDamage, dps, warnings };
});

const selectedTypeLabel = computed(() => {
  if (!props.selected) return '';
  const layer = recordLayerOf(props.selected);
  return { action: '动作', damage: '伤害点', buffs: '增益', energy: '充能', state: '状态' }[layer];
});

const selectedHitMeta = computed(() => {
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

const definitions = computed(() => props.selected ? editableRecordDefinitions(props.project, props.selected) : []);
const reactionValue = computed(() => {
  const reaction = props.selected?.damage?.reaction;
  return typeof reaction === 'object' ? reaction?.type ?? '' : reaction ?? '';
});

function submit(edit: TimelineRecordEdit) {
  if (props.selected && !props.locked) emit('edit', props.selected.id, edit);
}

function changeReaction(event: Event) {
  const value = (event.target as HTMLSelectElement).value;
  const type = selectedHitMeta.value?.reactions.find(reaction => reaction === value);
  submit({ field: 'reaction', value: type ? { type, trigger: 'record-owner' } : value === 'none' ? 'none' : null });
}

function changeCrit(event: Event) {
  const value = (event.target as HTMLSelectElement).value;
  submit({ field: 'crit', value: value === 'critical' || value === 'noncritical' || value === 'expected' ? value : null });
}

const formatNumber = (value: number | null | undefined) =>
  value === null || value === undefined || !Number.isFinite(value)
    ? '待确认'
    : value.toLocaleString('zh-CN', { useGrouping: false, maximumFractionDigits: 4 });

const formatDamageNumber = (value: number | null | undefined, subtotal?: number) =>
  value == null && subtotal !== undefined ? `已知小计 ${formatNumber(subtotal)}` : formatNumber(value);

function cleanText(value: string): string {
  return stripSeparatorDot(value);
}

function parseInputNumber(event: Event) {
  const value = (event.target as HTMLInputElement).value;
  return value.trim() ? Number(value) : NaN;
}

function updateTime(event: Event) {
  const val = parseInputNumber(event);
  if (!props.selected || !Number.isFinite(val)) return;
  emit('move-time', props.selected.id, Math.max(0, Math.min(3600000, Math.round(val))));
}

function updateOrder(event: Event) {
  const val = parseInputNumber(event);
  if (!props.selected || !Number.isInteger(val) || val < 0) return;
  submit({ field: 'order', value: val });
}

const selectedActionTiming = computed(() => {
  if (!props.selected || recordLayerOf(props.selected) !== 'action') return null;
  return actionTiming(props.selected);
});

function updateDurationOverride(event: Event) {
  if (!props.selected) return;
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
  if (props.selected?.kind === 'damage') submit({ field: 'target', value: (event.target as HTMLInputElement).checked });
}

function handleContactsChange(event: Event) {
  if (!props.selected) return;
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

function handleEffectApplicationChange(instanceId: string, event: Event) {
  const raw = (event.target as HTMLSelectElement).value;
  const active = raw === 'true' ? true : raw === 'false' ? false : raw === 'null' ? null : undefined;
  submit({ field: 'effectApplication', instanceId, active });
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
  submit({ field: 'capture', recordId: raw, phase: props.selected?.damage?.capture?.phase ?? 'after' });
}

function handleCapturePhaseChange(event: Event) {
  const raw = (event.target as HTMLSelectElement).value;
  const recordId = props.selected?.damage?.capture?.recordId;
  if (!recordId) return;
  submit({ field: 'capture', recordId, phase: raw === 'before' ? 'before' : 'after' });
}

function toggleRevision(instanceIds: readonly string[], disabled: boolean, recordId?: string) {
  emit('buff-edit', { kind: 'toggle-revision', instanceIds, disabled, recordId });
}

function applyAssumptionOverride(item: InspectorAssumptionEntry) {
  const action = item.overrideAction;
  if (!action) return;
  if (action.kind === 'open-target') {
    emit('open-target');
    return;
  }
  submit(action.edit);
}

function handleReplaceDerivedHit(hitRecordId: string, event: Event) {
  const hitId = (event.target as HTMLSelectElement).value;
  if (!props.selected || props.locked || !hitId) return;
  emit('edit', props.selected.id, { field: 'replace-derived-hit', hitRecordId, hitId });
}

function handleAppendDerivedHit() {
  if (!props.selected || props.locked || !appendHitId.value) return;
  emit('edit', props.selected.id, { field: 'append-derived-hit', hitId: appendHitId.value });
}

function hasCandidateHit(hitId: string): boolean {
  return Boolean(actionGroup.value?.candidateHits.some(cand => cand.hitId === hitId));
}

function formatOffsetMs(offsetMs: number): string {
  return offsetMs >= 0 ? `+${offsetMs}ms` : `${offsetMs}ms`;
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
            {{ formatDamageNumber(selectedResult?.value) }}
          </span>
        </template>
        <template v-else>
          <span class="subtle-tag overview">轴概览</span>
          <strong class="head-title">{{ axisOverview.actionCount }} 动作 / {{ axisOverview.damageCount }} 伤害</strong>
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
      <!-- Multi-selection Batch Panel -->
      <template v-if="multiSelection">
        <div class="dock-grid">
          <div class="dock-col">
            <label>
              平移步长（毫秒）
              <input v-model.number="shiftStepMs" class="compact-input" type="number" step="10">
            </label>
            <div class="two-col">
              <button type="button" class="ui-action soft" data-size="md" data-accent="hydro" @click="emit('batch-shift', -Math.abs(shiftStepMs || 100))">提前</button>
              <button type="button" class="ui-action soft" data-size="md" data-accent="hydro" @click="emit('batch-shift', Math.abs(shiftStepMs || 100))">延后</button>
            </div>
          </div>
          <div class="dock-col">
            <div v-if="multiSelection.damageCount > 0" class="two-col">
              <button type="button" class="ui-action soft" data-size="md" @click="emit('batch-target', true)">计入目标</button>
              <button type="button" class="ui-action soft" data-size="md" @click="emit('batch-target', false)">移出目标</button>
            </div>
            <div class="two-col">
              <button type="button" class="ui-action soft" data-size="md" @click="emit('batch-clone')">克隆选区</button>
              <button type="button" class="ui-action soft" data-size="md" data-accent="pyro" @click="emit('batch-delete')">删除选区</button>
            </div>
          </div>
        </div>
      </template>

      <!-- Selected Buff Bar Inspector -->
      <AxisBuffInspector
        v-else-if="buffInspection"
        :inspection="buffInspection"
        :dock="dock"
        @edit="(id, edit) => emit('edit', id, edit)"
        @buff-edit="edit => emit('buff-edit', edit)"
        @move-time="(id, ms) => emit('move-time', id, ms)"
      />

      <!-- Single-selection Damage Inspector -->
      <template v-else-if="selected && selected.kind === 'damage' && damageDiagnosis">
        <div class="damage-inspector-stack">
          <!-- Section 1: Hero + Real Multiplier Breakdown (Reusing FormulaDrilldown) -->
          <div class="damage-hero-band">
            <div class="inspector-damage">
              <span>计算伤害</span>
              <strong>{{ formatDamageNumber(selectedResult?.value) }}</strong>
            </div>
            <div v-if="damageDiagnosis.formulaTree" class="inspector-formula-wrap">
              <FormulaDrilldown :node="damageDiagnosis.formulaTree" compact />
            </div>
            <div v-else-if="selectedResult?.real" class="parts-grid">
              <div v-if="selectedResult.real.baseDamage != null" class="field-line">
                <span>技能基数</span>
                <strong>{{ formatNumber(selectedResult.real.baseDamage) }}</strong>
              </div>
              <div v-if="selectedResult.real.baseDamageBonus != null && selectedResult.real.baseDamageBonus !== 0" class="field-line">
                <span>附加基础</span>
                <strong>{{ formatNumber(selectedResult.real.baseDamageBonus) }}</strong>
              </div>
              <div v-for="(value, key) in selectedResult.real.parts" :key="key" class="field-line">
                <span>{{ realPartsLabels[key] }}</span>
                <strong>{{ formatNumber(value) }}</strong>
              </div>
            </div>
            <div v-else-if="!selected.damage && !selected.reactionEvent" class="formula-box">
              <span>{{ cleanText(presentation.definitionLabel) }} / {{ presentation.rootLabel }}</span>
              <strong>{{ presentation.expression }}</strong>
            </div>
          </div>

          <!-- Section 2A: Structural Blocking Errors (only when damage failed to produce a number) -->
          <div
            v-if="selectedResult?.value == null && (damageDiagnosis.blockingErrors.length || damageDiagnosis.missingInputs.length)"
            class="missing-panel"
            role="region"
            aria-label="计算阻断与缺失前提"
          >
            <span class="block-label missing-title">
              无法计算（{{ damageDiagnosis.blockingErrors.length + damageDiagnosis.missingInputs.length }}）
            </span>
            <ul v-if="damageDiagnosis.blockingErrors.length" class="blocking-error-list">
              <li v-for="message in damageDiagnosis.blockingErrors" :key="message">{{ message }}</li>
            </ul>
            <fieldset v-if="damageDiagnosis.missingInputs.length" class="missing-grid edit-fields" :disabled="locked">
              <div v-for="item in damageDiagnosis.missingInputs" :key="item.id" class="missing-item">
                <span class="missing-lbl">{{ item.label }}</span>
                <select
                  v-if="item.kind === 'crit'"
                  class="compact-select"
                  :aria-label="`修复 ${item.label}`"
                  :value="selected.damage?.crit ?? ''"
                  @change="changeCrit"
                >
                  <option value="">待确认</option>
                  <option value="expected">静态暴击期望</option>
                  <option value="critical">明确暴击</option>
                  <option value="noncritical">明确不暴击</option>
                </select>
                <select
                  v-else-if="item.kind === 'reaction'"
                  class="compact-select"
                  :aria-label="`修复 ${item.label}`"
                  :value="reactionValue"
                  @change="changeReaction"
                >
                  <option value="">待确认</option>
                  <option value="none">明确无反应</option>
                  <option v-for="reaction in selectedHitMeta?.reactions ?? []" :key="reaction" :value="reaction">
                    {{ reactionNames[reaction] }}
                  </option>
                </select>
                <button
                  v-else-if="item.kind === 'enemy'"
                  type="button"
                  class="ui-action soft"
                  data-size="sm"
                  data-accent="pyro"
                  @click="emit('open-target')"
                >
                  设置目标抗性
                </button>
                <button
                  v-else-if="item.kind === 'capture'"
                  type="button"
                  class="ui-action soft"
                  data-size="sm"
                  data-accent="anemo"
                  @click="submit({ field: 'createAndBindCapture' })"
                >
                  新建并绑定捕获点
                </button>
                <select
                  v-else-if="item.kind === 'effect-application' && item.instanceId"
                  class="compact-select"
                  :aria-label="`修复 ${item.label}`"
                  :value="String((selected.damage?.effectApplications ?? selected.reactionEvent?.effectApplications)?.find(a => a.instanceId === item.instanceId)?.active ?? '')"
                  @change="handleEffectApplicationChange(item.instanceId, $event)"
                >
                  <option value="">待确认</option>
                  <option value="true">适用</option>
                  <option value="false">不适用</option>
                </select>
                <template v-else-if="item.kind === 'fact' && item.subject && item.valueType">
                  <select
                    v-if="item.valueType.kind === 'boolean'"
                    class="compact-select"
                    :aria-label="`修复 ${item.label}`"
                    :value="factSelectValue(item.currentValue, item.valueType)"
                    @change="handleFactChange(item.subject, item.key, item.valueType, $event)"
                  >
                    <option value="__unset__">待确认</option>
                    <option value="true">是</option>
                    <option value="false">否</option>
                  </select>
                  <select
                    v-else-if="item.valueType.kind === 'enum'"
                    class="compact-select"
                    :aria-label="`修复 ${item.label}`"
                    :value="factSelectValue(item.currentValue, item.valueType)"
                    @change="handleFactChange(item.subject, item.key, item.valueType, $event)"
                  >
                    <option value="__unset__">待确认</option>
                    <option v-for="opt in item.valueType.values" :key="opt" :value="opt">
                      {{ eventEnumLabels[opt] ?? realElementLabel(opt) ?? opt }}
                    </option>
                  </select>
                  <input
                    v-else
                    class="compact-input"
                    type="number"
                    :min="item.min ?? 0"
                    :max="item.max"
                    :step="item.integer ? 1 : 'any'"
                    placeholder="填写数值"
                    :aria-label="`修复 ${item.label}`"
                    :value="factNumberDisplay(item.currentValue, item.key)"
                    @change="handleFactChange(item.subject, item.key, item.valueType, $event)"
                  >
                </template>
              </div>
            </fieldset>
          </div>

          <!-- Section 2B: Lightweight Collapsible Assumptions List -->
          <details
            v-if="damageDiagnosis.assumptions.length"
            class="assumptions-panel"
            aria-label="推定假设"
          >
            <summary class="assumptions-summary">
              <span>推定假设（{{ damageDiagnosis.assumptions.length }}）</span>
            </summary>
            <div class="assumption-list">
              <div v-for="item in damageDiagnosis.assumptions" :key="item.id" class="assumption-row">
                <div class="assumption-main">
                  <span class="assumption-cat">{{ item.categoryLabel }}</span>
                  <strong>{{ item.label }}</strong>
                  <span class="assumption-val">{{ item.valueText }}</span>
                </div>
                <button
                  v-if="item.overrideAction && item.actionLabel"
                  type="button"
                  class="ui-action soft"
                  data-size="sm"
                  data-accent="hydro"
                  :disabled="item.overrideAction.kind === 'record-edit' && locked"
                  :aria-label="`${item.label} ${item.actionLabel}`"
                  @click="applyAssumptionOverride(item)"
                >
                  {{ item.actionLabel }}
                </button>
                <span v-else class="assumption-readonly">自动回退</span>
              </div>
            </div>
          </details>

          <!-- Section 3: 3-Column Diagnosis & Edit Grid -->
          <div class="dock-grid">
            <!-- Col 1: Active Buffs (with numeric readouts) + Inactive / Missing Buffs -->
            <div class="dock-col">
              <div class="buff-block">
                <span class="block-label">生效增益（{{ damageDiagnosis.activeBuffs.length }}）</span>
                <div v-if="damageDiagnosis.activeBuffs.length" class="diag-buff-list">
                  <div v-for="buff in damageDiagnosis.activeBuffs" :key="buff.id" class="diag-buff-row active">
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

              <details v-if="damageDiagnosis.inactiveBuffs.length" class="node-details" :open="damageDiagnosis.inactiveBuffs.some(b => b.reason !== 'untriggered')">
                <summary>未生效与缺条件增益（{{ damageDiagnosis.inactiveBuffs.length }}）</summary>
                <div class="diag-buff-list">
                  <div v-for="buff in damageDiagnosis.inactiveBuffs" :key="buff.id" class="diag-buff-row inactive">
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
                      @click="submit({ field: 'effectApplication', instanceId: buff.instanceId, active: true })"
                    >
                      适用
                    </button>
                  </div>
                </div>
              </details>
            </div>

            <!-- Col 2: Core Fields, Talent Inputs & Capture -->
            <fieldset class="dock-col edit-fields" :disabled="locked">
              <div class="two-col">
                <label>
                  命中时间（毫秒）
                  <input class="compact-input" aria-label="命中时间（毫秒）" type="number" min="0" max="3600000" step="1" :value="selected.timeMs" @change="updateTime">
                </label>
                <label>
                  同刻顺序
                  <input class="compact-input" type="number" min="0" step="1" :value="selected.order" @change="updateOrder">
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
                <label v-if="selected.damage">
                  命中敌人数
                  <input class="compact-input" type="number" min="0" max="1000" placeholder="未记录" :value="selectedHitMeta?.contacts" @change="handleContactsChange">
                </label>
              </div>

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
                  <select :value="reactionValue" @change="changeReaction" class="compact-select" aria-label="所选真实命中反应">
                    <option value="">待确认</option>
                    <option value="none">明确无反应</option>
                    <option v-for="reaction in selectedHitMeta?.reactions ?? []" :key="reaction" :value="reaction">
                      {{ reactionNames[reaction] }}
                    </option>
                  </select>
                </label>
              </div>

              <!-- Talent Inputs & Hit Conditions -->
              <div
                v-if="damageDiagnosis.talentInputs.length || damageDiagnosis.hitOrdinalSpec || damageDiagnosis.partyInfusionSpec || damageDiagnosis.personalInfusionSpec || damageDiagnosis.absorbedElementSpec || damageDiagnosis.radianceSpec || damageDiagnosis.extraEventFields.length"
                class="two-col"
              >
                <label v-if="damageDiagnosis.hitOrdinalSpec">
                  本次命中序号
                  <select class="compact-select" :value="damageDiagnosis.hitOrdinalSpec.value ?? ''" @change="handleHitOrdinalChange">
                    <option value="">未指定</option>
                    <option v-for="ord in damageDiagnosis.hitOrdinalSpec.repetitions" :key="ord" :value="ord">第{{ ord }}击</option>
                  </select>
                </label>
                <label v-if="damageDiagnosis.partyInfusionSpec">
                  队伍附魔
                  <select
                    class="compact-select"
                    :value="damageDiagnosis.partyInfusionSpec.value"
                    @change="submit({ field: 'hitFact', subject: { kind: 'event' }, key: partyInfusionFact, value: { kind: 'enum', value: ($event.target as HTMLSelectElement).value } })"
                  >
                    <option value="none">无</option>
                    <option v-for="[el, sources] in damageDiagnosis.partyInfusionSpec.options" :key="el" :value="el">
                      {{ realElementLabel(el) }}（{{ sources.join('、') }}）
                    </option>
                  </select>
                </label>
                <label v-if="damageDiagnosis.personalInfusionSpec">
                  自身附魔
                  <select
                    class="compact-select"
                    :value="String(damageDiagnosis.personalInfusionSpec.value)"
                    @change="submit({ field: 'hitFact', subject: { kind: 'actor', id: selected.actor }, key: damageDiagnosis.personalInfusionSpec.key, value: { kind: 'boolean', value: ($event.target as HTMLSelectElement).value === 'true' } })"
                  >
                    <option value="false">无</option>
                    <option value="true">{{ realElementLabel(damageDiagnosis.personalInfusionSpec.element) }}</option>
                  </select>
                </label>
                <label v-if="damageDiagnosis.absorbedElementSpec">
                  转化元素
                  <select
                    class="compact-select"
                    :value="damageDiagnosis.absorbedElementSpec.value"
                    @change="submit({ field: 'hitFact', subject: { kind: 'event' }, key: 'absorbedElement', value: { kind: 'enum', value: ($event.target as HTMLSelectElement).value } })"
                  >
                    <option value="none">无</option>
                    <option v-for="el in absorbedElements" :key="el" :value="el">{{ realElementLabel(el) }}</option>
                  </select>
                </label>
                <label v-if="damageDiagnosis.radianceSpec">
                  星辉状态
                  <select
                    class="compact-select"
                    :value="damageDiagnosis.radianceSpec.value"
                    @change="submit({ field: 'hitFact', subject: { kind: 'actor', id: selected.actor }, key: 'radiance', value: { kind: 'enum', value: ($event.target as HTMLSelectElement).value } })"
                  >
                    <option v-for="mode in damageDiagnosis.radianceSpec.options" :key="mode" :value="mode">
                      {{ radianceLabels[mode] ?? mode }}
                    </option>
                  </select>
                </label>
                <label v-for="input in damageDiagnosis.talentInputs" :key="input.id">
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
                <label v-for="field in damageDiagnosis.extraEventFields" :key="field.key">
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
              <div v-if="damageDiagnosis.captureSpec" class="capture-block">
                <div class="two-col">
                  <label>
                    属性捕获来源
                    <select
                      class="compact-select"
                      aria-label="属性捕获来源"
                      :value="damageDiagnosis.captureSpec.recordId === undefined ? '__unset__' : damageDiagnosis.captureSpec.recordId === null ? '__null__' : damageDiagnosis.captureSpec.recordId"
                      @change="handleCaptureRecordChange"
                    >
                      <option value="__unset__">未绑定</option>
                      <option value="__null__">待确认</option>
                      <option v-for="cand in damageDiagnosis.captureSpec.candidates" :key="cand.id" :value="cand.id">
                        {{ (cand.timeMs / 1000).toFixed(2) }}s {{ cand.label }}
                      </option>
                    </select>
                  </label>
                  <label v-if="damageDiagnosis.captureSpec.recordId">
                    捕获阶段
                    <select
                      class="compact-select"
                      aria-label="捕获阶段"
                      :value="damageDiagnosis.captureSpec.phase ?? 'after'"
                      @change="handleCapturePhaseChange"
                    >
                      <option value="before">事件前</option>
                      <option value="after">事件后</option>
                    </select>
                  </label>
                </div>
                <button
                  v-if="!damageDiagnosis.captureSpec.candidates.length || damageDiagnosis.captureSpec.sourceKind === 'capture-only'"
                  type="button"
                  class="ui-action soft"
                  data-size="sm"
                  data-accent="anemo"
                  @click="submit({ field: 'createAndBindCapture' })"
                >
                  新建并绑定独立捕获点
                </button>
              </div>

              <div v-if="selectedHitMeta?.rule" class="two-col">
                <label>
                  触发来源
                  <select
                    class="compact-select"
                    :value="selected.sourceEventIds?.length === 1 ? selected.sourceEventIds[0] : ''"
                    @change="submit({ field: 'source', value: ($event.target as HTMLSelectElement).value })"
                  >
                    <option value="">未指定</option>
                    <option v-for="entry in selectedHitMeta.sources" :key="entry.id" :value="entry.id">
                      {{ (entry.timeMs / 1000).toFixed(2) }}s {{ cleanText(recordLabel(project, entry.id)) }}
                    </option>
                  </select>
                </label>
                <label>
                  触发结果
                  <select class="compact-select" :value="selectedHitMeta.confirmation" @change="handleProcChange">
                    <option value="">未确认</option>
                    <option value="true">已触发</option>
                    <option value="false">未触发</option>
                  </select>
                </label>
              </div>

              <label class="checkbox-line">
                <input aria-label="计入当前目标" type="checkbox" :checked="selectedTarget" @change="updateTarget">计入当前目标
              </label>
            </fieldset>

            <!-- Col 3: Explicit Effect Applications + Custom Facts -->
            <fieldset class="dock-col edit-fields" :disabled="locked">
              <div v-if="damageDiagnosis.explicitApplications.length" class="buff-block">
                <span class="block-label">显式效果适用声明</span>
                <div v-for="app in damageDiagnosis.explicitApplications" :key="app.instanceId" class="app-row">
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
          </div>
        </div>
      </template>

      <!-- Single-selection Non-Damage Inspector (Action / Energy / State) -->
      <template v-else-if="selected">
        <div class="dock-grid" :class="{ 'action-group-grid': Boolean(actionGroup) }">
          <div class="dock-col">
            <!-- Action Group Children Editor -->
            <div v-if="actionGroup" class="action-group-panel" role="region" aria-label="组合子项">
              <span class="block-label">
                组合子项（{{ actionGroup.derivedHits.length + actionGroup.derivedParticles.length + actionGroup.childBuffs.length }}）
              </span>

              <div v-if="actionGroup.derivedHits.length" class="group-subblock">
                <span class="group-subtitle">子命中（{{ actionGroup.derivedHits.length }}）</span>
                <div class="group-sublist">
                  <div v-for="child in actionGroup.derivedHits" :key="child.id" class="group-child-row hit-row">
                    <div class="group-child-meta">
                      <span class="group-time">{{ formatOffsetMs(child.offsetMs) }}</span>
                      <span v-if="child.damageValue != null" class="group-dmg">{{ formatDamageNumber(child.damageValue) }}</span>
                    </div>
                    <select
                      class="compact-select group-hit-select"
                      :aria-label="`替换子命中 ${child.hitName}`"
                      :disabled="locked || !actionGroup.candidateHits.length"
                      :value="child.hitId"
                      @change="handleReplaceDerivedHit(child.id, $event)"
                    >
                      <option v-if="child.hitId && !hasCandidateHit(child.hitId)" :value="child.hitId">
                        {{ child.hitName }}
                      </option>
                      <option v-for="cand in actionGroup.candidateHits" :key="cand.hitId" :value="cand.hitId">
                        {{ cand.name }}
                      </option>
                    </select>
                    <div class="group-row-actions">
                      <button
                        type="button"
                        class="ui-action soft"
                        data-size="sm"
                        data-accent="anemo"
                        :aria-label="`定位子命中 ${child.hitName}`"
                        @click="emit('jump-record', child.id)"
                      >
                        定位
                      </button>
                      <button
                        type="button"
                        class="ui-action soft"
                        data-size="sm"
                        data-accent="hydro"
                        :disabled="locked"
                        :aria-label="`解除子命中 ${child.hitName} 组合`"
                        @click="emit('edit', child.id, { field: 'ungroup' })"
                      >
                        解组
                      </button>
                      <button
                        type="button"
                        class="ui-action soft"
                        data-size="sm"
                        data-accent="pyro"
                        :disabled="locked"
                        :aria-label="`删除子命中 ${child.hitName}`"
                        @click="emit('remove', child.id)"
                      >
                        删除
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              <div v-if="actionGroup.derivedParticles.length" class="group-subblock">
                <span class="group-subtitle">子产球（{{ actionGroup.derivedParticles.length }}）</span>
                <div class="group-sublist">
                  <div v-for="particle in actionGroup.derivedParticles" :key="particle.id" class="group-child-row">
                    <div class="group-child-info">
                      <span class="group-time">{{ formatOffsetMs(particle.offsetMs) }}</span>
                      <strong>{{ particle.label }}</strong>
                    </div>
                    <div class="group-row-actions">
                      <button
                        type="button"
                        class="ui-action soft"
                        data-size="sm"
                        data-accent="anemo"
                        :aria-label="`定位子产球 ${particle.label}`"
                        @click="emit('jump-record', particle.id)"
                      >
                        定位
                      </button>
                      <button
                        type="button"
                        class="ui-action soft"
                        data-size="sm"
                        data-accent="hydro"
                        :disabled="locked"
                        :aria-label="`解除子产球 ${particle.label} 组合`"
                        @click="emit('edit', particle.id, { field: 'ungroup' })"
                      >
                        解组
                      </button>
                      <button
                        type="button"
                        class="ui-action soft"
                        data-size="sm"
                        data-accent="pyro"
                        :disabled="locked"
                        :aria-label="`删除子产球 ${particle.label}`"
                        @click="emit('remove', particle.id)"
                      >
                        删除
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              <div v-if="actionGroup.childBuffs.length" class="group-subblock">
                <span class="group-subtitle">子增益（{{ actionGroup.childBuffs.length }}）</span>
                <div class="group-sublist">
                  <div v-for="buff in actionGroup.childBuffs" :key="buff.id" class="group-child-row">
                    <div class="group-child-info">
                      <span class="group-time">{{ (buff.startMs / 1000).toFixed(2) }}s 至 {{ (buff.endMs / 1000).toFixed(2) }}s</span>
                      <strong>{{ buff.label }}</strong>
                      <span v-if="buff.disabled" class="subtle-tag warn-tag">已禁用</span>
                    </div>
                    <div class="group-row-actions">
                      <button
                        type="button"
                        class="ui-action soft"
                        data-size="sm"
                        data-accent="anemo"
                        :aria-label="`定位子增益 ${buff.label}`"
                        @click="emit('jump-record', buff.id)"
                      >
                        定位
                      </button>
                      <button
                        type="button"
                        class="ui-action soft"
                        data-size="sm"
                        data-accent="hydro"
                        :disabled="locked"
                        :aria-label="`解除子增益 ${buff.label} 组合`"
                        @click="emit('edit', buff.id, { field: 'ungroup' })"
                      >
                        解组
                      </button>
                      <button
                        type="button"
                        class="ui-action soft"
                        data-size="sm"
                        data-accent="pyro"
                        :disabled="locked"
                        :aria-label="`删除子增益 ${buff.label}`"
                        @click="emit('remove', buff.id)"
                      >
                        删除
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              <span
                v-if="!actionGroup.derivedHits.length && !actionGroup.derivedParticles.length && !actionGroup.childBuffs.length"
                class="muted"
              >
                当前无组合子项
              </span>

              <div v-if="actionGroup.candidateHits.length" class="group-append-row">
                <select
                  v-model="appendHitId"
                  class="compact-select group-append-select"
                  aria-label="选择要追加的子命中"
                  :disabled="locked"
                >
                  <option v-for="cand in actionGroup.candidateHits" :key="cand.hitId" :value="cand.hitId">
                    {{ cand.name }}（+{{ cand.defaultOffsetMs }}ms）
                  </option>
                </select>
                <button
                  type="button"
                  class="ui-action soft"
                  data-size="md"
                  data-accent="anemo"
                  :disabled="locked || !appendHitId"
                  aria-label="追加子命中"
                  @click="handleAppendDerivedHit"
                >
                  追加子命中
                </button>
              </div>
            </div>

            <p v-if="selected.definition" class="muted def-name">{{ cleanText(definitionLabel(project, selected.definition)) }}</p>
            <details v-if="selectedResult?.sources?.length" class="node-details">
              <summary>节点来源</summary>
              <code v-for="source in selectedResult.sources" :key="source.path" class="source-path">{{ source.path }}</code>
            </details>
          </div>

          <fieldset class="dock-col edit-fields" :disabled="locked">
            <div class="two-col">
              <label>
                时刻（毫秒）
                <input class="compact-input" aria-label="命中时间（毫秒）" type="number" min="0" max="3600000" step="1" :value="selected.timeMs" @change="updateTime">
              </label>
              <label>
                同刻顺序
                <input class="compact-input" type="number" min="0" step="1" :value="selected.order" @change="updateOrder">
              </label>
            </div>

            <div v-if="selectedActionTiming" class="two-col">
              <label>
                前摇覆写（ms，{{ selectedActionTiming.timingSource === 'measured' ? '实测帧' : selectedActionTiming.timingSource === 'override' ? '已覆写' : '参考估算' }}）
                <input
                  class="compact-input"
                  type="number"
                  min="0"
                  max="3600000"
                  step="1"
                  :placeholder="String(selectedActionTiming.windupMs)"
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
              <label v-if="definitions.length">
                记录定义
                <select :value="selected.definition" @change="submit({ field: 'definition', value: ($event.target as HTMLSelectElement).value })" class="compact-select" aria-label="记录定义">
                  <option
                    v-for="definition in definitions"
                    :key="definition.id"
                    :value="definition.id"
                  >
                    {{ cleanText(definitionLabel(project, definition.id)) }}
                  </option>
                </select>
              </label>
            </div>
          </fieldset>
        </div>
      </template>

      <!-- Unselected Axis Overview -->
      <template v-else>
        <div class="dock-grid">
          <div class="dock-col">
            <div class="parts-grid">
              <div class="field-line"><span>总伤</span><strong data-testid="workspace-total">{{ formatDamageNumber(axisOverview.totalDamage) }}</strong></div>
              <div class="field-line"><span>DPS</span><strong>{{ formatDamageNumber(axisOverview.dps) }}</strong></div>
              <div class="field-line"><span>轴长</span><strong>{{ (axisOverview.spanMs / 1000).toFixed(2) }}s</strong></div>
              <div class="field-line"><span>目标等级</span><strong>{{ project.enemy ? `Lv.${project.enemy.level}` : '未设置' }}</strong></div>
            </div>
            <button type="button" class="ui-action soft" data-size="md" @click="emit('open-target')">调整目标抗性与等级</button>
          </div>
          <div class="dock-col">
            <span class="block-label">可执行性告警</span>
            <div v-if="axisOverview.warnings.length" class="warn-list">
              <button
                v-for="(warn, idx) in axisOverview.warnings"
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

.damage-hero-band {
  display: grid;
  gap: 8px;
  min-width: 0;
}

.inspector-formula-wrap {
  min-width: 0;
  max-width: 100%;
}

.inspector-formula-wrap :deep(.formula-cascade) {
  font-size: var(--font-timeline-compact);
}

.inspector-formula-wrap :deep(.formula-card) {
  padding: 5px 8px;
  font-size: var(--font-timeline-compact);
}

.inspector-formula-wrap :deep(.card-value),
.inspector-formula-wrap :deep(.card-inline-note),
.inspector-formula-wrap :deep(.layer-title),
.inspector-formula-wrap :deep(.layer-value),
.inspector-formula-wrap :deep(.layer-inline-note),
.inspector-formula-wrap :deep(.formula-op),
.inspector-formula-wrap :deep(.weight-tag),
.inspector-formula-wrap :deep(.layer-collapse),
.inspector-formula-wrap :deep(.state-pill) {
  font-size: var(--font-timeline-compact);
}

.missing-panel {
  display: grid;
  gap: 8px;
  padding: 8px 10px;
  border-radius: var(--control-radius);
  border: 1px solid var(--element-pyro-primary);
  background: color-mix(in srgb, var(--element-pyro-light) 42%, var(--surface));
  min-width: 0;
}

.missing-title {
  color: var(--element-pyro-deep);
}

.missing-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 210px), 1fr));
  gap: 8px;
  min-width: 0;
}

.missing-item {
  display: grid;
  gap: 4px;
  min-width: 0;
}

.missing-lbl {
  font-weight: 700;
  color: var(--element-pyro-deep);
  overflow-wrap: anywhere;
}

.blocking-error-list {
  margin: 0;
  padding-left: 18px;
  display: grid;
  gap: 4px;
  color: var(--element-pyro-deep);
}

.assumptions-panel {
  border-radius: var(--control-radius);
  border: 1px solid var(--neutral-line);
  background: var(--surface-subtle);
  padding: 6px 10px;
  min-width: 0;
}

.assumptions-summary {
  cursor: pointer;
  font-weight: 700;
  color: var(--neutral-muted);
  user-select: none;
}

.assumption-list {
  display: grid;
  gap: 5px;
  margin-top: 8px;
}

.assumption-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 8px;
  border-radius: 6px;
  border: 1px solid var(--line);
  background: var(--surface-raised);
  min-width: 0;
}

.assumption-main {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.assumption-main strong {
  color: var(--ink);
  overflow-wrap: anywhere;
}

.assumption-cat {
  color: var(--element-hydro-deep);
  background: var(--element-hydro-light);
  border: 1px solid var(--element-hydro-primary);
  border-radius: 5px;
  padding: 1px 6px;
  font-weight: 700;
  white-space: nowrap;
}

.assumption-val,
.assumption-readonly {
  color: var(--neutral-muted);
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}

.dock-bottom .dock-grid.action-group-grid {
  grid-template-columns: minmax(0, 1.5fr) minmax(min(100%, 240px), 1fr);
}

.action-group-panel {
  display: grid;
  gap: 8px;
  min-width: 0;
}

.group-subblock {
  display: grid;
  gap: 5px;
  min-width: 0;
}

.group-subtitle {
  color: var(--neutral-muted);
  font-weight: 700;
}

.group-sublist {
  display: grid;
  gap: 5px;
  min-width: 0;
}

.group-child-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 8px;
  padding: 5px 8px;
  border-radius: 6px;
  border: 1px solid var(--line);
  background: var(--surface-raised);
  min-width: 0;
}

.group-child-meta,
.group-child-info {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.group-child-info strong {
  color: var(--ink);
  overflow-wrap: anywhere;
}

.group-time {
  color: var(--neutral-muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.group-dmg {
  color: var(--element-anemo-deep);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.record-inspector select.group-hit-select {
  width: auto;
  min-width: 130px;
  flex: 1 1 150px;
}

.group-row-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.group-append-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding-top: 4px;
  border-top: 1px dashed var(--neutral-line);
}

.record-inspector select.group-append-select {
  width: auto;
  min-width: 140px;
  flex: 1 1 180px;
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

.dock-right .dock-grid {
  grid-template-columns: minmax(0, 1fr);
}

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

.record-inspector label {
  display: grid;
  font-size: var(--font-timeline-compact);
  gap: 4px;
  min-width: 0;
}

.record-inspector input.compact-input,
.record-inspector select.compact-select {
  width: 100%;
  min-width: 0;
  height: var(--control-height-md);
  min-height: var(--control-height-md);
  font-size: var(--font-timeline-compact);
  padding: 0 8px;
}

.inspector-damage {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 12px;
  border-radius: var(--control-radius);
  background: var(--element-anemo-light);
  border: 1px solid var(--element-anemo-primary);
  color: var(--element-anemo-deep);
  font-variant-numeric: tabular-nums;
}

.inspector-damage strong {
  font-size: 20px;
  font-weight: 700;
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

.checkbox-line {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--ink);
}

.buff-block,
.capture-block {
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

.formula-box {
  padding: 8px 10px;
  border-radius: 6px;
  background: var(--element-dendro-light);
  border: 1px solid var(--neutral-line);
  display: grid;
  gap: 4px;
}

.formula-box > strong {
  color: var(--element-cryo-deep);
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

@media (max-width: 480px) {
  .two-col,
  .parts-grid.single-col-narrow {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
