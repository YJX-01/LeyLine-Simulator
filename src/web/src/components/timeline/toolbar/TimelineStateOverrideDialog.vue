<script setup lang="ts">
import { computed, reactive, ref, useId, watch } from 'vue';
import type { EvaluationResult, Project, Value } from '@leyline/schema';
import {
  buildTimelineStateCardView,
  defaultOverrideValueForVariable,
  formatStateValueText,
  listActorStateVariables,
  stateValueQuickPresets,
  stateValuesEqual,
  type ActorStateVariableOption,
  type StateQuickPreset,
  type TimelineStateCardView,
} from '../../../domain/timeline';
import { actorLabel } from '../../../domain/shared/workbench-labels';
import CalculatorChoiceCard from '../../calculator/CalculatorChoiceCard.vue';
import LibraryEmptyState from '../../library/LibraryEmptyState.vue';
import LibraryToolbar from '../../library/LibraryToolbar.vue';
import GameIcon from '../../ui/GameIcon.vue';
import NumberStepper from '../../ui/NumberStepper.vue';
import WorkbenchDialog from '../../ui/WorkbenchDialog.vue';

export interface TimelineStateInsertOptions {
  actorId: string;
  startMs: number;
  durationMs?: number;
  value?: Value;
}

const props = withDefaults(defineProps<{
  project: Project;
  result?: EvaluationResult;
  activeActorId: string;
  cursorMs: number;
}>(), {
  activeActorId: '',
  cursorMs: 0,
});

const emit = defineEmits<{
  select: [option: ActorStateVariableOption, options: TimelineStateInsertOptions];
  close: [];
}>();

const panelId = useId();
const query = ref('');
const term = computed(() => query.value.trim().toLowerCase());
const selectedActorId = ref('');
const collapsedGroups = ref(new Map<string, boolean>());

const startSec = ref(Number((props.cursorMs / 1000).toFixed(2)));
const customDurationSec = ref<number | ''>('');
watch(() => props.cursorMs, ms => {
  startSec.value = Number((ms / 1000).toFixed(2));
});

interface StateCardEntry {
  key: string;
  option: ActorStateVariableOption;
  card: TimelineStateCardView;
  presets: StateQuickPreset[];
  hasInlineControls: boolean;
  searchText: string;
}

interface StateGroup {
  actorId: string;
  actorName: string;
  items: StateCardEntry[];
}

const draftValues = reactive<Record<string, Value>>({});

function entryKey(actorId: string, option: ActorStateVariableOption): string {
  return `${actorId}:${option.key}`;
}

function draftValueFor(actorId: string, option: ActorStateVariableOption): Value {
  const k = entryKey(actorId, option);
  return draftValues[k] ?? defaultOverrideValueForVariable(option);
}

function setDraftValue(actorId: string, option: ActorStateVariableOption, value: Value) {
  draftValues[entryKey(actorId, option)] = value;
}

function numericDisplayFor(actorId: string, option: ActorStateVariableOption): number {
  const val = draftValueFor(actorId, option);
  if (val.kind !== 'quantity') return 0;
  return option.isRatio ? Number((val.value * 100).toFixed(1)) : Number(val.value.toFixed(2));
}

function maxDisplayFor(option: ActorStateVariableOption): number | undefined {
  if (option.capacity === null) return undefined;
  return option.isRatio ? Math.round(option.capacity * 100) : option.capacity;
}

function setNumericDraft(actorId: string, option: ActorStateVariableOption, rawDisplay: number) {
  if (option.type.kind !== 'quantity' || !Number.isFinite(rawDisplay) || rawDisplay < 0) return;
  let value = option.isRatio ? rawDisplay / 100 : rawDisplay;
  if (option.type.unit === 'count' || option.type.integer) value = Math.round(value);
  if (option.capacity !== null) value = Math.min(option.capacity, value);
  setDraftValue(actorId, option, { kind: 'quantity', unit: option.type.unit, value });
}

const allGroups = computed<StateGroup[]>(() => {
  const ordered = [...props.project.candidate.actors].sort((a, b) => {
    if (a.id === props.activeActorId) return -1;
    if (b.id === props.activeActorId) return 1;
    return 0;
  });
  const groups: StateGroup[] = [];
  for (const actor of ordered) {
    const vars = listActorStateVariables(props.project, props.result, actor.id);
    if (!vars.length) continue;
    const actorName = actorLabel(props.project, actor.id);
    const items: StateCardEntry[] = vars.map(option => {
      const currentVal = draftValueFor(actor.id, option);
      const currentValueText = option.type.kind === 'boolean'
        ? undefined
        : formatStateValueText(currentVal, option.type, option.capacity, option.isRatio);
      const card = buildTimelineStateCardView(props.project, actor.id, option, {
        ...(currentValueText ? { currentValueText } : {}),
      });
      const presets = stateValueQuickPresets(option);
      const hasInlineControls = option.type.kind === 'quantity' || (option.type.kind === 'enum' && presets.length > 0);
      return {
        key: entryKey(actor.id, option),
        option,
        card,
        presets,
        hasInlineControls,
        searchText: `${option.label} ${option.key} ${actorName} ${card.originTag} ${card.valueText ?? ''} ${card.note ?? ''}`.toLowerCase(),
      };
    });
    groups.push({ actorId: actor.id, actorName, items });
  }
  return groups;
});

const visibleGroups = computed(() =>
  allGroups.value
    .filter(group => !selectedActorId.value || group.actorId === selectedActorId.value)
    .map(group => ({
      ...group,
      items: group.items.filter(entry => !term.value || entry.searchText.includes(term.value)),
      expanded: !(collapsedGroups.value.get(group.actorId) ?? false),
    }))
    .filter(group => group.items.length > 0),
);

const totalCount = computed(() => allGroups.value.reduce((sum, group) => sum + group.items.length, 0));
const visibleCount = computed(() => visibleGroups.value.reduce((sum, group) => sum + group.items.length, 0));

function toggleGroup(actorId: string, expanded: boolean) {
  collapsedGroups.value.set(actorId, expanded);
}

function selectState(group: StateGroup, option: ActorStateVariableOption) {
  const parsedStart = Number.isFinite(startSec.value) && startSec.value >= 0
    ? Math.round(startSec.value * 1000)
    : Math.round(props.cursorMs);
  const parsedDur = customDurationSec.value !== '' && Number.isFinite(Number(customDurationSec.value)) && Number(customDurationSec.value) > 0
    ? Math.round(Number(customDurationSec.value) * 1000)
    : undefined;
  emit('select', option, {
    actorId: group.actorId,
    startMs: parsedStart,
    ...(parsedDur !== undefined ? { durationMs: parsedDur } : {}),
    value: draftValueFor(group.actorId, option),
  });
}
</script>

<template>
  <WorkbenchDialog
    title="选择状态"
    center-title
    sticky-footer
    @close="emit('close')"
  >
    <div class="state-picker">
      <LibraryToolbar
        v-model="query"
        search-only
        hide-sort
        label="搜索状态"
        placeholder="搜索角色、状态名称或绑定效果…"
      />

      <div v-if="allGroups.length > 1" class="state-shortcuts" role="group" aria-label="按角色筛选状态">
        <button
          type="button"
          :aria-pressed="selectedActorId === ''"
          @click="selectedActorId = ''"
        >
          全部 <span class="shortcut-count">{{ totalCount }}</span>
        </button>
        <button
          v-for="group in allGroups"
          :key="group.actorId"
          type="button"
          :aria-pressed="selectedActorId === group.actorId"
          @click="selectedActorId = selectedActorId === group.actorId ? '' : group.actorId"
        >
          {{ group.actorName }} <span class="shortcut-count">{{ group.items.length }}</span>
        </button>
      </div>

      <section v-for="group in visibleGroups" :key="group.actorId" :aria-label="group.actorName" class="state-group">
        <h3>
          <button
            class="group-toggle"
            type="button"
            :aria-expanded="group.expanded"
            :aria-controls="`${panelId}-${group.actorId}`"
            @click="toggleGroup(group.actorId, group.expanded)"
          >
            <span class="chevron" aria-hidden="true"></span>
            {{ group.actorName }} <span class="count">{{ group.items.length }}</span>
          </button>
        </h3>
        <div v-show="group.expanded" :id="`${panelId}-${group.actorId}`" class="state-options">
          <div
            v-for="entry in group.items"
            :key="entry.key"
            class="state-entry"
            data-card-action="select"
          >
            <button
              type="button"
              class="state-card-trigger"
              @click="selectState(group, entry.option)"
            >
              <CalculatorChoiceCard
                :name="entry.card.name"
                :origin-tag="entry.card.originTag"
                :origin-tone="entry.card.originTone"
                :portrait-tone="entry.card.portraitTone"
                :source="entry.card.source"
                :scope-tag="entry.card.scopeTag"
                :scope-tone="entry.card.scopeTone"
                :meta-tag="entry.card.metaTag"
                :note="entry.card.note"
                :value="entry.card.valueText"
                :value-tone="entry.card.valueTone"
              >
                <template #icon>
                  <GameIcon
                    kind="characters"
                    :id="entry.card.characterId"
                    :name="entry.card.source"
                    :size="38"
                  />
                </template>
              </CalculatorChoiceCard>
            </button>

            <div v-if="entry.hasInlineControls" class="state-card-controls">
              <div v-if="entry.presets.length" class="state-tiers" role="group" :aria-label="`${entry.option.label}常用数值`">
                <button
                  v-for="preset in entry.presets"
                  :key="preset.label"
                  type="button"
                  class="state-tier-btn"
                  :aria-pressed="stateValuesEqual(draftValueFor(group.actorId, entry.option), preset.value)"
                  @click.stop="setDraftValue(group.actorId, entry.option, preset.value)"
                >{{ preset.label }}</button>
              </div>
              <div v-if="entry.option.type.kind === 'quantity'" class="state-field-row">
                <NumberStepper
                  :label="entry.option.isRatio ? `${entry.option.label}（%）` : entry.option.label"
                  :model-value="numericDisplayFor(group.actorId, entry.option)"
                  :minimum="0"
                  :maximum="maxDisplayFor(entry.option)"
                  :step="entry.option.isRatio ? 5 : 1"
                  :allow-decimal="!entry.option.type.integer && entry.option.type.unit !== 'count'"
                  @update:model-value="setNumericDraft(group.actorId, entry.option, $event)"
                />
                <button
                  type="button"
                  class="ui-action soft state-insert-btn"
                  data-size="sm"
                  data-accent="hydro"
                  @click.stop="selectState(group, entry.option)"
                >添加</button>
              </div>
            </div>
          </div>
        </div>
      </section>

      <LibraryEmptyState
        v-if="!visibleCount"
        title="当前队伍暂无可添加的角色状态"
        filtered-title="没有匹配的状态"
        :filtered="Boolean(term || selectedActorId)"
        @clear="query = ''; selectedActorId = ''"
      />
    </div>

    <template #footer>
      <div class="state-actions timeline-footer">
        <span class="state-footer-count">共 {{ totalCount }} 项状态</span>
        <div class="interval-bar" role="group" aria-label="生效区间设置">
          <label class="interval-field">
            <span>起始（秒）</span>
            <input
              v-model.number="startSec"
              class="interval-input"
              type="number"
              min="0"
              max="3600"
              step="0.1"
              aria-label="状态起始时间（秒）"
            >
          </label>
          <label class="interval-field">
            <span>持续（秒）</span>
            <input
              v-model="customDurationSec"
              class="interval-input"
              type="number"
              min="0.1"
              max="3600"
              step="0.5"
              placeholder="默认"
              aria-label="状态持续时长（秒）"
            >
          </label>
        </div>
      </div>
    </template>
  </WorkbenchDialog>
</template>

<style scoped>
.state-picker {
  display: grid;
  gap: 10px;
}

.state-shortcuts {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
}

.state-shortcuts button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: var(--control-height-md);
  min-height: var(--control-height-md);
  padding: 0 10px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface-raised);
  color: var(--muted);
  font-size: var(--font-control);
  font-weight: 700;
  white-space: nowrap;
}

.state-shortcuts button[aria-pressed='true'] {
  color: var(--element-anemo-deep);
  background: var(--element-anemo-light);
  border-color: var(--element-anemo-primary);
}

.shortcut-count {
  font-size: var(--font-body);
  font-weight: 600;
  opacity: 0.85;
  font-variant-numeric: tabular-nums;
}

.state-group h3 {
  margin: 0;
}

.group-toggle {
  width: 100%;
  display: flex;
  justify-content: flex-start;
  align-items: center;
  gap: 9px;
  padding: 8px 4px;
  min-height: 42px;
  border: 0;
  background: transparent;
  color: var(--ink);
  font-size: 18px;
  font-weight: 650;
  text-align: left;
}

.chevron {
  display: inline-block;
  width: 8px;
  height: 8px;
  border: solid currentColor;
  border-width: 0 2px 2px 0;
  transform: rotate(-45deg);
  margin: 0 4px;
}

[aria-expanded='true'] .chevron {
  transform: rotate(45deg);
}

.count {
  color: var(--muted);
  font-size: 15px;
  font-variant-numeric: tabular-nums;
}

.state-options {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 310px), 1fr));
  align-items: stretch;
  gap: 12px;
  padding: 4px 0 10px;
}

.state-entry {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-width: 0;
  background: var(--surface-raised);
  color: var(--ink);
  overflow: hidden;
}

.state-card-trigger {
  flex: 1 0 auto;
  display: grid;
  align-items: start;
  width: 100%;
  padding: 12px;
  border: 0;
  border-radius: 0;
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
}

.state-card-controls {
  display: grid;
  gap: 8px;
  padding: 10px 12px 12px;
  border-top: 1px solid color-mix(in srgb, var(--line) 85%, transparent);
  background: color-mix(in srgb, var(--surface-raised) 82%, transparent);
}

.state-tiers {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.state-tier-btn {
  height: var(--control-height-sm);
  min-height: var(--control-height-sm);
  padding: 0 9px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface-raised);
  color: var(--muted);
  font-size: var(--font-body);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.state-tier-btn[aria-pressed='true'] {
  background: var(--element-hydro-deep);
  border-color: var(--element-hydro-deep);
  color: #fff;
}

.state-field-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.state-insert-btn {
  flex-shrink: 0;
}

.state-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
}

.state-footer-count {
  font-size: var(--font-body);
  font-weight: 700;
  color: var(--muted);
  font-variant-numeric: tabular-nums;
}

.interval-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}

.interval-field {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: var(--font-body);
  color: var(--ink);
}

.interval-input {
  width: 88px;
  height: var(--control-height-md);
  min-height: var(--control-height-md);
  padding: 0 8px;
  font-size: var(--font-body);
  font-variant-numeric: tabular-nums;
}
</style>
