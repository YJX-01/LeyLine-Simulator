<script setup lang="ts">
import type { BuffRecipientScope, CalculatorFactField, CalculatorFactSetting } from '@leyline/engine';
import { computed, ref } from 'vue';
import type { AttributePanel, CombatConditions, DamageRequest, DamageResult } from '@leyline/schema';
import {
  buffDisplayName,
  buffScopeInfo,
  type BuffDurationFilter,
  type BuffOriginFilter,
  type CalculatorBuff,
  type CalculatorBuffCard,
  type CalculatorBuffGroup,
  type QuickBuffOption,
} from '..';
import {
  BUFF_ACTIVE_STATE_OPTIONS,
  BUFF_DURATION_OPTIONS,
  BUFF_LOCK_STATE_OPTIONS,
  BUFF_REVERSE_FILTER_OPTIONS,
  timelineOriginTone,
  timelineValueTone,
  useBuffPicker,
  type BuffConstraint,
  type BuffLockState,
  type BuffPickerActiveStateFilter,
  type BuffReverseStateFilter,
} from './use-buff-picker';
import CalculatorBuffCardItem from './CalculatorBuffCard.vue';
import CalculatorChoiceCard from './CalculatorChoiceCard.vue';
import ChoiceGroup from '../../../shared/workbench/ChoiceGroup.vue';
import GameIcon from '../../../shared/game/GameIcon.vue';
import GroupedPickerDialog from '../../../shared/workbench/GroupedPickerDialog.vue';
import UiButton from '../../../shared/ui/UiButton.vue';

const props = withDefaults(defineProps<{
  mode?: 'calculator' | 'timeline' | 'reverse';
  title?: string;
  readonly?: boolean;
  inline?: boolean;
  activeOnly?: boolean;
  choices?: CalculatorBuff[];
  damage?: DamageRequest;
  actorId?: string;
  actorNames?: ReadonlyMap<string, string>;
  intervals?: CombatConditions;
  fields?: (CalculatorFactField & { label: string })[];
  hitFacts?: CalculatorFactSetting[];
  mainPageFactKeys?: Set<string>;
  realResult?: DamageResult;
  actorPanels?: ReadonlyMap<string, AttributePanel>;
  timelineChoices?: readonly QuickBuffOption[];
  activeActorId?: string;
  preferGlobal?: boolean;
  cursorMs?: number;
  activeBuffKeys?: ReadonlySet<string>;
  groups?: readonly CalculatorBuffGroup[];
  constraints?: Readonly<Record<string, BuffConstraint>>;
  linkedCards?: (allCards: readonly CalculatorBuffCard[], card: CalculatorBuffCard) => CalculatorBuffCard[];
}>(), {
  mode: 'calculator',
  title: undefined,
  readonly: false,
  inline: false,
  activeOnly: false,
  choices: () => [],
  actorId: '',
  actorNames: () => new Map(),
  intervals: () => ({}),
  fields: () => [],
  hitFacts: () => [],
  mainPageFactKeys: () => new Set(),
  timelineChoices: () => [],
  activeActorId: '',
  preferGlobal: false,
  cursorMs: 0,
  activeBuffKeys: () => new Set(),
  groups: () => [],
  constraints: () => ({}),
});

const emit = defineEmits<{
  apply: [changes: Map<string, boolean>, damage: DamageRequest];
  'apply-constraints': [constraints: Record<string, BuffConstraint>];
  'select-timeline': [choice: QuickBuffOption, options?: { startMs?: number; durationMs?: number }];
  close: [];
}>();

const dialogTitle = computed(() => props.title ?? (props.mode === 'reverse' ? '增益约束' : props.readonly ? '本击生效增益' : '选择增益'));
const filterOpen = ref(false);

const {
  isTimelineMode,
  isReverseMode,
  query,
  selectedGroups,
  activeStateFilter,
  reverseStateFilter,
  selectedOrigins,
  selectedDurations,
  selectedScopes,
  startSec,
  customDurationSec,
  originOptions,
  scopeOptions,
  shortcuts,
  groupFilterOptions,
  filterCount,
  hasActiveFilter,
  activeCount,
  reverseCounts,
  visibleCalcGroups,
  visibleReverseGroups,
  visibleTimelineGroups,
  isTimelineItemActive,
  toggleShortcut,
  toggleGroup,
  resetFilters,
  parseTimelineInterval,
  fieldValue,
  setField,
  setCountField,
  selectTier,
  isUnlocked,
  handleLockClick,
  toggleCard,
  cardNoteWithHints,
  resolveApplyPayload,
  reverseDraft,
  reverseFieldsByCardKey,
  reverseEffectiveState,
  reverseActiveTierId,
  resetReverseDraft,
  setReverseCardState,
  selectReverseTier,
  readReverseFieldValue,
  setReverseInputField,
  setReverseCountField,
} = useBuffPicker(() => (
  props.mode === 'timeline'
    ? {
        mode: 'timeline',
        timelineChoices: props.timelineChoices,
        activeActorId: props.activeActorId,
        preferGlobal: props.preferGlobal,
        cursorMs: props.cursorMs,
        activeBuffKeys: props.activeBuffKeys,
      }
    : props.mode === 'reverse'
      ? {
          mode: 'reverse',
          groups: props.groups,
          actorId: props.actorId,
          constraints: props.constraints,
          linkedCards: props.linkedCards,
        }
      : {
          mode: 'calculator',
          readonly: props.readonly,
          activeOnly: props.activeOnly,
          choices: props.choices,
          damage: props.damage,
          actorId: props.actorId,
          actorNames: props.actorNames,
          intervals: props.intervals,
          fields: props.fields,
          hitFacts: props.hitFacts,
          mainPageFactKeys: props.mainPageFactKeys,
          realResult: props.realResult,
          actorPanels: props.actorPanels,
        }
));

const visibleGroups = computed(() => (
  isTimelineMode.value
    ? visibleTimelineGroups.value.map(group => ({
        id: group.id, label: group.label, expanded: group.expanded, count: group.items.length,
        items: group.items as readonly (CalculatorBuffCard | QuickBuffOption)[],
        timeline: group.items as readonly QuickBuffOption[], calc: [] as readonly CalculatorBuffCard[],
      }))
    : (isReverseMode.value ? visibleReverseGroups.value : visibleCalcGroups.value).map(group => ({
        id: group.id, label: group.label, expanded: group.expanded, count: group.cards.length,
        items: group.cards as readonly (CalculatorBuffCard | QuickBuffOption)[],
        timeline: [] as readonly QuickBuffOption[], calc: group.cards as readonly CalculatorBuffCard[],
      }))
));

const showShortcuts = computed(() => shortcuts.value.length > 0 && (!props.activeOnly || shortcuts.value.length > 1));

function clearGroupAndStateFilters() {
  selectedGroups.value = [];
  activeStateFilter.value = 'all';
  reverseStateFilter.value = 'all';
}

function selectTimelineChoice(item: QuickBuffOption) {
  emit('select-timeline', item, parseTimelineInterval());
}

function apply() {
  const { selected, draft } = resolveApplyPayload();
  emit('apply', selected, draft);
}

function applyConstraints() {
  emit('apply-constraints', reverseDraft.value);
}
</script>

<template>
  <GroupedPickerDialog
    v-model:search="query"
    v-model:filter-open="filterOpen"
    :inline="inline"
    :title="dialogTitle"
    :sticky-footer="!inline"
    :dialog-class="inline ? 'buff-picker-inline-shell' : undefined"
    root-class="buff-picker"
    shortcuts-class="buff-shortcuts"
    :shortcuts-label="isReverseMode ? '筛选增益状态与来源' : '快捷定位增益来源'"
    group-class="buff-group"
    grid-class="buff-options"
    search-label="搜索增益"
    search-placeholder="搜索增益名称、别名、来源或效果…"
    :search-only="inline"
    :show-filter-toggle="!inline"
    :filter-count="filterCount"
    filter-title="筛选增益"
    :groups="visibleGroups"
    :empty-title="isTimelineMode ? '当前队伍暂无可记录增益' : isReverseMode ? '当前队伍暂无可选增益' : '当前配装与伤害没有可选增益'"
    empty-filtered-title="没有匹配的增益"
    :has-active-filter="hasActiveFilter"
    @toggle-group="toggleGroup"
    @reset-filters="resetFilters"
    @close="emit('close')"
  >
    <template v-if="isReverseMode" #header-leading>
      <UiButton variant="soft" tone="primary" size="md" @click="resetReverseDraft">全部重置</UiButton>
    </template>

    <template v-if="showShortcuts" #shortcuts>
      <button type="button" :aria-pressed="!selectedGroups.length && (isReverseMode ? reverseStateFilter === 'all' : activeStateFilter === 'all')" @click="clearGroupAndStateFilters">全部</button>
      <template v-if="isReverseMode">
        <button
          type="button"
          class="state-shortcut"
          data-state="on"
          data-tone="primary"
          :aria-pressed="reverseStateFilter === 'on'"
          @click="reverseStateFilter = reverseStateFilter === 'on' ? 'all' : 'on'"
        >生效 <span class="shortcut-count">{{ reverseCounts.on }}</span></button>
        <button
          type="button"
          class="state-shortcut"
          data-state="unknown"
          data-tone="info"
          :aria-pressed="reverseStateFilter === 'unknown'"
          @click="reverseStateFilter = reverseStateFilter === 'unknown' ? 'all' : 'unknown'"
        >未知 <span class="shortcut-count">{{ reverseCounts.unknown }}</span></button>
        <button
          type="button"
          class="state-shortcut"
          data-state="off"
          data-tone="danger"
          :aria-pressed="reverseStateFilter === 'off'"
          @click="reverseStateFilter = reverseStateFilter === 'off' ? 'all' : 'off'"
        >未生效 <span class="shortcut-count">{{ reverseCounts.off }}</span></button>
      </template>
      <button v-else-if="!activeOnly" type="button" class="active-shortcut" data-tone="info" :aria-pressed="activeStateFilter === 'active'" @click="activeStateFilter = activeStateFilter === 'active' ? 'all' : 'active'">
        已生效 <span class="shortcut-count">{{ activeCount }}</span>
      </button>
      <button v-for="item in shortcuts" :key="item.id" type="button" :data-group="item.id" :aria-pressed="selectedGroups.includes(item.id)" @click="toggleShortcut(item.id)">
        {{ item.label }} <span class="shortcut-count">{{ item.count }}</span>
      </button>
    </template>

    <template #group-body="{ group, panelId }">
      <template v-if="!isTimelineMode">
        <CalculatorBuffCardItem
          v-for="card in group.calc"
          :key="card.key"
          :mode="isReverseMode ? 'reverse' : 'calculator'"
          :card="card"
          :panel-id="panelId"
          :unlocked="isReverseMode ? false : isUnlocked(card)"
          :readonly="isReverseMode ? false : readonly"
          :lock-state="isReverseMode ? reverseEffectiveState(card) : undefined"
          :active-tier-id="isReverseMode ? reverseActiveTierId(card) : undefined"
          :fields="isReverseMode ? reverseFieldsByCardKey.get(card.key) : undefined"
          :note="isReverseMode ? card.note : cardNoteWithHints(card)"
          :field-value="isReverseMode ? (field => readReverseFieldValue(card, field)) : fieldValue"
          @lock-click="handleLockClick(card)"
          @toggle="toggleCard(card, $event)"
          @select-tier="isReverseMode ? selectReverseTier(card, $event) : selectTier(card, $event)"
          @set-field="(field, event) => isReverseMode ? setReverseInputField(card, field, event) : setField(card, field, event)"
          @set-count-field="(field, value) => isReverseMode ? setReverseCountField(card, field, value) : setCountField(card, field, value)"
        >
          <template v-if="isReverseMode" #controls-leading>
            <ChoiceGroup
              joined
              small
              :tone="reverseEffectiveState(card) === 'on' ? 'primary' : reverseEffectiveState(card) === 'off' ? 'special' : 'info'"
              :label="`${buffDisplayName(card.primary)}状态`"
              :model-value="reverseEffectiveState(card)"
              :options="BUFF_LOCK_STATE_OPTIONS"
              @update:model-value="setReverseCardState(card, $event as BuffLockState)"
            />
          </template>
        </CalculatorBuffCardItem>
      </template>
      <template v-else>
        <button
          v-for="item in group.timeline"
          :key="item.key"
          type="button"
          class="ui-picker-card buff-card"
          :class="{ chosen: isTimelineItemActive(item) }"
          data-card-action="select"
          @click="selectTimelineChoice(item)"
        >
          <CalculatorChoiceCard
            :name="item.display.name"
            :alias="item.display.alias ?? (item.label !== item.display.name ? item.label : undefined)"
            :code="item.display.code"
            :origin-tag="item.display.originTag"
            :origin-tone="timelineOriginTone(item)"
            :portrait-tone="timelineOriginTone(item)"
            :source="item.actorName"
            :scope-tag="buffScopeInfo(item.recipientScope)?.label"
            :scope-tone="buffScopeInfo(item.recipientScope)?.tone"
            :meta-tag="item.display.metaTag"
            :note="item.display.note"
            :note-tone="timelineValueTone(item)"
            :value="item.display.valueText"
            :value-tone="timelineValueTone(item)"
          >
            <template #icon>
              <GameIcon
                :kind="item.display.icon.kind"
                :id="item.display.icon.id"
                :monochrome="item.display.icon.kind === 'constellations' || item.display.icon.kind === 'buffs'"
                :size="item.display.icon.kind === 'elements' ? 28 : 38"
              >
                <template #fallback><GameIcon kind="stats" id="elementalMastery" :size="30" /></template>
              </GameIcon>
            </template>
            <template v-if="isTimelineItemActive(item)" #trailing>
              <span class="buff-active-check" role="img" aria-label="已生效" title="当前播放头时刻已生效" />
            </template>
          </CalculatorChoiceCard>
        </button>
      </template>
    </template>

    <template v-if="!inline" #footer>
      <div v-if="isReverseMode" class="ui-picker-footer">
        <span class="ui-picker-footer-count">
          生效 {{ reverseCounts.on }} 项 未知 {{ reverseCounts.unknown }} 项 排除 {{ reverseCounts.off }} 项
        </span>
        <UiButton tone="primary" @click="applyConstraints">应用约束</UiButton>
      </div>
      <div v-else-if="!isTimelineMode" class="ui-picker-footer buff-picker-actions">
        <span class="ui-picker-footer-count buff-footer-count">{{ readonly ? `本击已生效 ${activeCount} 项` : `已启用 ${activeCount} 项` }}</span>
        <UiButton v-if="!readonly" tone="primary" variant="solid" @click="apply">应用增益</UiButton>
      </div>
      <div v-else class="ui-picker-footer buff-picker-actions timeline-footer">
        <span class="ui-picker-footer-count buff-footer-count">当前时刻已生效 {{ activeCount }} 项</span>
        <div class="ui-picker-interval-bar interval-bar" role="group" aria-label="覆盖区间设置">
          <label class="ui-picker-interval-field interval-field">
            <span>起始（秒）</span>
            <input v-model.number="startSec" class="ui-picker-interval-input interval-input" type="number" min="0" max="3600" step="0.1" aria-label="增益起始时间（秒）">
          </label>
          <label class="ui-picker-interval-field interval-field">
            <span>持续（秒）</span>
            <input v-model="customDurationSec" class="ui-picker-interval-input interval-input" type="number" min="0.1" max="3600" step="0.5" placeholder="默认" aria-label="增益持续时长（秒）">
          </label>
        </div>
      </div>
    </template>

    <template v-if="!inline" #filters>
      <section v-if="isReverseMode">
        <h3>约束状态</h3>
        <ChoiceGroup
          joined
          :model-value="reverseStateFilter"
          :options="BUFF_REVERSE_FILTER_OPTIONS"
          label="筛选约束状态"
          :tone="reverseStateFilter === 'on' ? 'primary' : reverseStateFilter === 'off' ? 'danger' : 'info'"
          @update:model-value="reverseStateFilter = $event as BuffReverseStateFilter"
        />
      </section>
      <section v-else>
        <h3>生效状态</h3>
        <ChoiceGroup joined :model-value="activeStateFilter" :options="BUFF_ACTIVE_STATE_OPTIONS" label="筛选生效状态" tone="info" @update:model-value="activeStateFilter = $event as BuffPickerActiveStateFilter" />
      </section>
      <section v-if="groupFilterOptions.length > 1">
        <h3>归属角色</h3>
        <ChoiceGroup :model-value="selectedGroups" :options="groupFilterOptions" label="筛选归属角色" @update:model-value="selectedGroups = $event as string[]" />
      </section>
      <section>
        <h3>增益来源</h3>
        <ChoiceGroup :model-value="selectedOrigins" :options="originOptions" label="筛选增益来源" tone="info" @update:model-value="selectedOrigins = $event as BuffOriginFilter[]" />
      </section>
      <section>
        <h3>持续类型</h3>
        <ChoiceGroup :model-value="selectedDurations" :options="BUFF_DURATION_OPTIONS" label="筛选持续类型" tone="special" @update:model-value="selectedDurations = $event as BuffDurationFilter[]" />
      </section>
      <section v-if="scopeOptions.length > 1">
        <h3>作用范围</h3>
        <ChoiceGroup :model-value="selectedScopes" :options="scopeOptions" label="筛选作用范围" @update:model-value="selectedScopes = $event as BuffRecipientScope[]" />
      </section>
    </template>
  </GroupedPickerDialog>
</template>
