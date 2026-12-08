<script setup lang="ts">
import { computed, ref } from 'vue';
import { findBuildHit, subjectFacts, type EvaluationResult, type Project } from '@leyline/schema';
import { ordinaryReactions } from '@leyline/schema/hit-bindings';
import { editableRecordDefinitions, type TimelineRecordEdit } from '../domain/workbench/timeline-record-edit';
import { reactionNames } from '../domain/calculator/factors';
import type { getDamagePresentation } from '../domain/workbench/workbench-display';
import { estimateActionTiming } from '../domain/workbench/timeline-actions';
import { recordLayerOf, stripSeparatorDot } from '../domain/workbench/timeline-nle';
import { actorLabel, definitionLabel, effectLabel, recordLabel } from '../domain/shared/workbench-labels';

const props = withDefaults(defineProps<{
  project: Project;
  result?: EvaluationResult;
  selected?: Project['timeline'][number];
  selectedIds?: readonly string[];
  selectedResult?: EvaluationResult['points'][number];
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
          v-if="selected && !multiSelection"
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

      <!-- Single-selection Inspector -->
      <template v-else-if="selected">
        <div class="dock-grid">
          <!-- Column 1: Damage Hero + Active Buffs -->
          <div class="dock-col">
            <div v-if="selected.kind === 'damage'" class="inspector-damage">
              <span>计算伤害</span>
              <strong>{{ formatDamageNumber(selectedResult?.value) }}</strong>
            </div>
            <p v-else class="muted def-name">{{ cleanText(definitionLabel(project, selected.definition)) }}</p>

            <div class="buff-block">
              <span class="block-label">生效增益</span>
              <div v-if="selectedResult?.formula.effects.length" class="source-list">
                <span
                  v-for="source in selectedResult.formula.effects"
                  :key="`${source.definition}/${source.effect}/${source.action}`"
                  class="source-pill"
                >
                  {{ cleanText(definitionLabel(project, source.definition)) }} / {{ effectLabel(project, source.definition, source.effect) }}
                </span>
              </div>
              <span v-else class="muted">无区间增益</span>
            </div>

            <details v-if="selectedResult?.sources?.length" class="node-details">
              <summary>节点来源</summary>
              <code v-for="source in selectedResult.sources" :key="source.path" class="source-path">{{ source.path }}</code>
            </details>
          </div>

          <!-- Column 2: Compact 2-col Fields -->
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

            <label v-if="selected.kind === 'damage'" class="checkbox-line">
              <input aria-label="计入当前目标" type="checkbox" :checked="selectedTarget" @change="updateTarget">计入当前目标
            </label>
          </fieldset>

          <!-- Column 3: Multiplier Breakdown / Formula -->
          <div v-if="selectedResult?.real || (selected.kind === 'damage' && !selected.damage && !selected.reactionEvent)" class="dock-col">
            <template v-if="selectedResult?.real">
              <span class="block-label">{{ selected.reactionEvent ? '反应贡献' : '真实伤害乘区' }}</span>
              <template v-if="selected.reactionEvent">
                <p v-for="contributor in selected.reactionEvent.contributors" :key="contributor.actorId">
                  {{ actorLabel(project, contributor.actorId) }}
                </p>
              </template>
              <div v-else class="parts-grid">
                <div v-for="(value, key) in selectedResult.real.parts" :key="key" class="field-line">
                  <span>{{ realPartsLabels[key] }}</span>
                  <strong>{{ formatNumber(value) }}</strong>
                </div>
              </div>
              <p v-for="message in selectedResult.real.diagnostics" :key="message" class="muted">{{ message }}</p>
            </template>
            <div v-else class="formula-box">
              <span>{{ cleanText(presentation.definitionLabel) }} / {{ presentation.rootLabel }}</span>
              <strong>{{ presentation.expression }}</strong>
            </div>
          </div>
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

.inspector-body {
  border-top: 1px solid var(--neutral-line);
  padding-top: 10px;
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
}

.two-col {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  min-width: 0;
}

.record-inspector label {
  font-size: var(--font-timeline-compact);
  gap: 4px;
}

.record-inspector input.compact-input,
.record-inspector select.compact-select {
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
  padding: 8px 12px;
  border-radius: var(--control-radius);
  background: var(--element-anemo-light);
  border: 1px solid var(--element-anemo-primary);
  color: var(--element-anemo-deep);
  font-variant-numeric: tabular-nums;
}

.inspector-damage strong {
  font-size: 24px;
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
}

.field-line > span {
  color: var(--neutral-muted);
}

.field-line strong {
  color: var(--ink);
  font-weight: 700;
}

.checkbox-line {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--ink);
}

.buff-block {
  display: grid;
  gap: 5px;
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
