<script setup lang="ts">
import { computed, defineComponent, h, ref, toRaw, useId, watch } from 'vue';
import type { AttributePanel, CombatConditions, DamageRequest, DamageResult, Value } from '@leyline/schema';
import {
  applyBuffCardFieldValue,
  applyBuffCardTier,
  applyBuffCardToggle,
  buffCardDuration,
  buffCardOrigin,
  buffFieldDraftValue,
  buffOriginTone,
  buffScopeInfo,
  buffValueTone,
  buildCalculatorBuffCards,
  calculatorFactPreset,
  calculatorFactValue,
  emptyDamageRequest,
  hpMatches,
  resolveBuffSelection,
  withCurrentConditions,
  type BuffCardTier,
  type BuffDurationFilter,
  type BuffOriginFilter,
  type BuffPickerMutationContext,
  type BuffRecipientScope,
  type CalculatorBuff,
  type CalculatorBuffCard,
  type CalculatorFactField,
  type CalculatorFactSetting,
} from '../../domain/calculator';
import type { TimelineQuickBuffOption } from '../../domain/timeline';
import CalculatorBuffCardItem from './CalculatorBuffCard.vue';
import CalculatorChoiceCard from './CalculatorChoiceCard.vue';
import LibraryEmptyState from '../library/LibraryEmptyState.vue';
import LibraryToolbar from '../library/LibraryToolbar.vue';
import ChoiceGroup from '../ui/ChoiceGroup.vue';
import FilterActions from '../ui/FilterActions.vue';
import FilterPanel from '../ui/FilterPanel.vue';
import GameIcon from '../ui/GameIcon.vue';
import { clonePlain } from '../../domain/shared/clone';
import WorkbenchDialog from '../ui/WorkbenchDialog.vue';

const props = withDefaults(defineProps<{
  mode?: 'calculator' | 'timeline';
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
  timelineChoices?: readonly TimelineQuickBuffOption[];
  activeActorId?: string;
  preferGlobal?: boolean;
  cursorMs?: number;
  activeBuffKeys?: ReadonlySet<string>;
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
});

const emit = defineEmits<{
  apply: [changes: Map<string, boolean>, damage: DamageRequest];
  'select-timeline': [choice: TimelineQuickBuffOption, options?: { startMs?: number; durationMs?: number }];
  close: [];
}>();

type ActiveStateFilter = 'all' | 'active' | 'inactive';

const isTimelineMode = computed(() => props.mode === 'timeline');
const dialogTitle = computed(() => props.title ?? (props.readonly ? '本击生效增益' : '选择增益'));
const panelId = useId();
const filterOpen = ref(false);

const InlineShell = defineComponent({
  setup(_, { slots }) {
    return () => h('div', { class: 'buff-picker-inline-shell' }, [slots.default?.()]);
  },
});

const query = ref('');
const term = computed(() => query.value.trim().toLowerCase());
const selectedGroups = ref<string[]>([]);
const activeStateFilter = ref<ActiveStateFilter>('all');
const selectedOrigins = ref<BuffOriginFilter[]>([]);
const selectedDurations = ref<BuffDurationFilter[]>([]);
const selectedScopes = ref<BuffRecipientScope[]>([]);

const browsing = ref(new Map<string, boolean>());
const searching = ref(new Map<string, boolean>());
const filteredExpanded = ref(new Map<string, boolean>());
watch(term, () => searching.value.clear());

// Timeline insert interval controls
const startSec = ref(Number((props.cursorMs / 1000).toFixed(2)));
const customDurationSec = ref<number | ''>('');
watch(() => props.cursorMs, ms => {
  startSec.value = Number((ms / 1000).toFixed(2));
});

// Calculator mode state
const changes = ref(new Map<string, boolean>());
const unlockedCards = ref(new Set<string>());
const draft = ref<DamageRequest>(props.damage ? clonePlain(props.damage) : emptyDamageRequest());
watch(() => props.damage, next => {
  if (props.readonly && next) {
    draft.value = clonePlain(next);
  }
});
const current = computed(() => withCurrentConditions(draft.value, props.intervals, props.actorId));

const initialCheckedIds = new Set(props.choices.filter(item => item.checked).map(item => item.id));

type Field = (CalculatorFactField & { label: string });
const isMainPageField = (field: Field) => Boolean(props.mainPageFactKeys.has(field.key)
  && (field.subject?.kind === 'event' || (field.subject?.kind === 'actor' && field.subject.id === props.actorId)));
const eligibleFields = computed(() => props.fields.filter(field => !isMainPageField(field)));

// Freeze card ordering at picker open so toggling checkboxes never moves cards under the user's cursor.
const initialOrder = (() => {
  if (props.mode === 'timeline') return new Map<string, number>();
  const initialGroups = buildCalculatorBuffCards({
    choices: props.choices,
    current: current.value,
    changes: new Map(),
    fields: eligibleFields.value,
    hitOwnerId: props.actorId,
    actorNames: props.actorNames,
    realResult: props.realResult,
    actorPanels: props.actorPanels,
    readonly: props.readonly,
  });
  const map = new Map<string, number>();
  let index = 0;
  for (const group of initialGroups) {
    for (const card of group.cards) {
      map.set(card.key, index++);
    }
  }
  return map;
})();

const allCalcGroups = computed(() => {
  if (isTimelineMode.value) return [];
  const groups = buildCalculatorBuffCards({
    choices: props.choices,
    current: current.value,
    changes: changes.value,
    fields: eligibleFields.value,
    hitOwnerId: props.actorId,
    actorNames: props.actorNames,
    initialOrder,
    realResult: props.realResult,
    actorPanels: props.actorPanels,
    readonly: props.readonly,
  });
  if (!props.activeOnly) return groups;
  return groups
    .map(group => ({
      ...group,
      cards: group.cards.filter(card => card.checked),
      defaultExpanded: true,
    }))
    .filter(group => group.cards.length > 0);
});

interface TimelineBuffGroup {
  id: string;
  label: string;
  items: TimelineQuickBuffOption[];
}

const allTimelineGroups = computed<TimelineBuffGroup[]>(() => {
  if (!isTimelineMode.value) return [];
  const byGroup = new Map<string, TimelineBuffGroup>();
  for (const item of props.timelineChoices) {
    const groupId = item.globalKind ? '__global__' : item.actorId;
    const groupLabel = item.globalKind ? '共鸣与领域' : item.actorName;
    const existing = byGroup.get(groupId);
    if (existing) {
      existing.items.push(item);
    } else {
      byGroup.set(groupId, {
        id: groupId,
        label: groupLabel,
        items: [item],
      });
    }
  }
  return [...byGroup.values()].sort((a, b) => {
    if (a.id === '__global__') return props.preferGlobal ? -1 : 1;
    if (b.id === '__global__') return props.preferGlobal ? 1 : -1;
    if (a.id === props.activeActorId) return -1;
    if (b.id === props.activeActorId) return 1;
    return 0;
  });
});

function timelineItemOrigin(item: TimelineQuickBuffOption): BuffOriginFilter {
  if (item.display.originKind === 'public') return 'public';
  return item.display.originKind === 'set' ? 'artifact' : item.display.originKind;
}

function timelineItemDuration(item: TimelineQuickBuffOption): BuffDurationFilter {
  return item.triggerKind === 'event' ? 'timed' : 'permanent';
}

function isTimelineItemActive(item: TimelineQuickBuffOption): boolean {
  return props.activeBuffKeys.has(item.key);
}

const activeStateOptions: { value: ActiveStateFilter; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'active', label: '已生效' },
  { value: 'inactive', label: '未生效' },
];

const durationOptions: { value: BuffDurationFilter; label: string }[] = [
  { value: 'timed', label: '限时触发' },
  { value: 'permanent', label: '常驻条件' },
];

const scopeLabels: Record<BuffRecipientScope, string> = {
  owner: '自身',
  team: '全队',
  'on-field': '前台',
  target: '怪物',
  specific: '特定',
};

const originOptions = computed<{ value: BuffOriginFilter; label: string }[]>(() => {
  const base: { value: BuffOriginFilter; label: string }[] = [
    { value: 'character', label: '角色' },
    { value: 'weapon', label: '武器' },
    { value: 'artifact', label: '圣遗物' },
  ];
  if (isTimelineMode.value && props.timelineChoices.some(item => item.display.originKind === 'public')) {
    base.push({ value: 'public', label: '共鸣与领域' });
  } else if (!isTimelineMode.value && allCalcGroups.value.some(g => g.cards.some(c => buffCardOrigin(c) === 'public'))) {
    base.push({ value: 'public', label: '共鸣与场景' });
  }
  return base;
});

const scopeOptions = computed<{ value: BuffRecipientScope; label: string }[]>(() => {
  const present = new Set<BuffRecipientScope>();
  if (isTimelineMode.value) {
    for (const item of props.timelineChoices) present.add(item.recipientScope);
  } else {
    for (const group of allCalcGroups.value) {
      for (const card of group.cards) {
        const scope = card.primary.recipientScope ?? 'owner';
        present.add(scope);
      }
    }
  }
  const order: BuffRecipientScope[] = ['owner', 'team', 'on-field', 'target', 'specific'];
  return order.filter(scope => present.has(scope)).map(scope => ({ value: scope, label: scopeLabels[scope] }));
});

const shortcuts = computed(() =>
  isTimelineMode.value
    ? allTimelineGroups.value.map(group => ({ id: group.id, label: group.label, count: group.items.length }))
    : allCalcGroups.value.map(group => ({ id: group.id, label: group.label, count: group.cards.length })),
);

const groupFilterOptions = computed(() =>
  shortcuts.value.map(item => ({ value: item.id, label: item.label })),
);

const filterCount = computed(() =>
  selectedGroups.value.length
  + Number(activeStateFilter.value !== 'all')
  + selectedOrigins.value.length
  + selectedDurations.value.length
  + selectedScopes.value.length,
);

const hasActiveFilter = computed(() => Boolean(term.value) || filterCount.value > 0);

const activeCount = computed(() =>
  isTimelineMode.value
    ? props.timelineChoices.filter(isTimelineItemActive).length
    : allCalcGroups.value.reduce((total, group) => total + group.cards.filter(card => card.checked).length, 0),
);

function matchesFilter(
  active: boolean,
  origin: BuffOriginFilter,
  duration: BuffDurationFilter,
  scope: BuffRecipientScope | undefined,
  searchText: string,
): boolean {
  if (activeStateFilter.value === 'active' && !active) return false;
  if (activeStateFilter.value === 'inactive' && active) return false;
  if (selectedOrigins.value.length && !selectedOrigins.value.includes(origin)) return false;
  if (selectedDurations.value.length && !selectedDurations.value.includes(duration)) return false;
  if (selectedScopes.value.length && (!scope || !selectedScopes.value.includes(scope))) return false;
  return !term.value || searchText.includes(term.value);
}

function isGroupExpanded(id: string, defaultExpanded: boolean): boolean {
  if (filterCount.value > 0) return filteredExpanded.value.get(id) ?? true;
  if (term.value) return searching.value.get(id) ?? true;
  return browsing.value.get(id) ?? defaultExpanded;
}

const visibleCalcGroups = computed(() => isTimelineMode.value ? [] : allCalcGroups.value
  .filter(group => !selectedGroups.value.length || selectedGroups.value.includes(group.id))
  .map(group => ({
    ...group,
    cards: group.cards.filter(card => matchesFilter(card.checked, buffCardOrigin(card), buffCardDuration(card), card.primary.recipientScope ?? 'owner', card.searchText)),
    expanded: isGroupExpanded(group.id, group.defaultExpanded),
  }))
  .filter(group => group.cards.length > 0));

const visibleTimelineGroups = computed(() => !isTimelineMode.value ? [] : allTimelineGroups.value
  .filter(group => !selectedGroups.value.length || selectedGroups.value.includes(group.id))
  .map(group => ({
    ...group,
    items: group.items.filter(item => matchesFilter(
      isTimelineItemActive(item),
      timelineItemOrigin(item),
      timelineItemDuration(item),
      item.recipientScope,
      `${item.label} ${item.display.name} ${item.display.alias ?? ''} ${item.actorName} ${item.display.originLabel} ${item.display.summary}`.toLowerCase(),
    )),
    expanded: isGroupExpanded(group.id, true),
  }))
  .filter(group => group.items.length > 0));

const visibleTotalCount = computed(() =>
  isTimelineMode.value
    ? visibleTimelineGroups.value.reduce((sum, g) => sum + g.items.length, 0)
    : visibleCalcGroups.value.reduce((sum, g) => sum + g.cards.length, 0),
);

function selectAllGroups() {
  selectedGroups.value = [];
}

function toggleShortcut(id: string) {
  if (selectedGroups.value.includes(id)) {
    selectedGroups.value = selectedGroups.value.filter(group => group !== id);
    return;
  }
  selectedGroups.value = [...selectedGroups.value, id];
  filteredExpanded.value.set(id, true);
}

function toggleActiveShortcut() {
  activeStateFilter.value = activeStateFilter.value === 'active' ? 'all' : 'active';
}

function toggleGroup(id: string, expanded: boolean) {
  (filterCount.value ? filteredExpanded.value : term.value ? searching.value : browsing.value).set(id, !expanded);
}

function resetFilters() {
  selectedGroups.value = [];
  activeStateFilter.value = 'all';
  selectedOrigins.value = [];
  selectedDurations.value = [];
  selectedScopes.value = [];
  filteredExpanded.value.clear();
}

function selectTimelineChoice(item: TimelineQuickBuffOption) {
  const parsedStart = Number.isFinite(startSec.value) && startSec.value >= 0
    ? Math.round(startSec.value * 1000)
    : Math.round(props.cursorMs);
  const parsedDur = customDurationSec.value !== '' && Number.isFinite(Number(customDurationSec.value)) && Number(customDurationSec.value) > 0
    ? Math.round(Number(customDurationSec.value) * 1000)
    : undefined;
  emit('select-timeline', item, {
    startMs: parsedStart,
    ...(parsedDur !== undefined ? { durationMs: parsedDur } : {}),
  });
}

function timelineOriginTone(item: TimelineQuickBuffOption) {
  return buffOriginTone({
    category: item.display.originKind === 'public' ? (item.globalKind === 'resonance' ? 'resonance' : item.globalKind === 'gleam' ? 'gleam' : 'scene')
      : item.display.originKind === 'set' ? 'artifact' : item.display.originKind,
    originTag: item.display.originTag,
    icon: item.display.icon,
  });
}

function timelineValueTone(item: TimelineQuickBuffOption) {
  return buffValueTone({ target: item.display.target, modifiers: [], effectParts: item.display.effectParts }, true);
}

function mutationContext(): BuffPickerMutationContext {
  return {
    draft: draft.value,
    current: current.value,
    intervals: props.intervals,
    actorId: props.actorId,
    choices: props.choices,
    changes: changes.value,
    initialCheckedIds,
    hitFacts: props.hitFacts,
  };
}

function fieldValue(field: Field): string | number | boolean {
  const preset = calculatorFactPreset(field, props.actorId).value;
  const val = buffFieldDraftValue(field, current.value, props.choices, props.actorId, preset);
  if (val == null || val === '') return field.key === 'hpRatio' ? Number(preset) * 100 : preset;
  return val;
}

function setField(card: CalculatorBuffCard, field: Field, event: Event) {
  const raw = (event.target as HTMLInputElement).value;
  const type = field.type;
  const value: Value = raw === '' ? calculatorFactPreset(field, props.actorId)
    : type.kind === 'quantity' ? { ...type, value: Number(raw) / (field.key === 'hpRatio' ? 100 : 1) }
    : type.kind === 'boolean' ? { kind: 'boolean', value: raw === 'true' }
    : { kind: 'enum', value: raw };
  applyBuffCardFieldValue(card, field, value, mutationContext());
  if (raw === '') (event.target as HTMLInputElement).value = String(fieldValue(field));
}

function setCountField(card: CalculatorBuffCard, field: Field, nextValue: number) {
  if (field.type.kind !== 'quantity') return;
  applyBuffCardFieldValue(card, field, { ...field.type, value: nextValue }, mutationContext());
}

function selectTier(card: CalculatorBuffCard, tier: BuffCardTier) {
  applyBuffCardTier(card, tier, mutationContext());
}

function isUnlocked(card: CalculatorBuffCard): boolean {
  return unlockedCards.value.has(card.key);
}

function clearUnlocked(key: string) {
  if (!unlockedCards.value.has(key)) return;
  const next = new Set(unlockedCards.value);
  next.delete(key);
  unlockedCards.value = next;
}

function handleLockClick(card: CalculatorBuffCard) {
  if (!unlockedCards.value.has(card.key)) {
    const next = new Set(unlockedCards.value);
    next.add(card.key);
    unlockedCards.value = next;
    return;
  }
  clearUnlocked(card.key);
  toggleCard(card, false);
}

function toggleCard(card: CalculatorBuffCard, checked: boolean) {
  clearUnlocked(card.key);
  applyBuffCardToggle(card, checked, mutationContext());
}

function cardNoteWithHints(card: CalculatorBuffCard): string | undefined {
  const parts: string[] = [];
  if (card.note) parts.push(card.note);
  const hp = card.primary.controls.hp;
  if (!props.readonly && hp && !hpMatches(hp, calculatorFactValue(current.value, 'hpRatio', card.primary.ownerId, hp.subject)) && !card.checked) {
    parts.push(`勾选自动设为 ${Math.round(hp.preset * 100)}% 生命`);
  }
  return parts.length ? parts.join('，') : undefined;
}

function apply() {
  const selected = resolveBuffSelection(props.choices, draft.value, props.intervals, props.actorId, changes.value);
  emit('apply', selected, draft.value);
}
</script>

<template>
  <component
    :is="inline ? InlineShell : WorkbenchDialog"
    v-bind="inline ? {} : { title: dialogTitle, centerTitle: true, stickyFooter: true }"
    @close="emit('close')"
  >
    <div class="buff-picker" :class="{ 'is-inline': inline }">
      <LibraryToolbar
        v-model="query"
        :search-only="inline"
        hide-sort
        :filter-count="filterCount"
        label="搜索增益"
        placeholder="搜索增益名称、别名、来源或效果…"
        @filter="filterOpen = true"
        @reset="resetFilters"
      />
      <div v-if="shortcuts.length && (!activeOnly || shortcuts.length > 1)" class="buff-shortcuts" role="group" aria-label="快捷定位增益来源">
        <button type="button" :aria-pressed="!selectedGroups.length && activeStateFilter === 'all'" @click="selectAllGroups(); activeStateFilter = 'all'">全部</button>
        <button
          v-if="!activeOnly"
          type="button"
          class="active-shortcut"
          :aria-pressed="activeStateFilter === 'active'"
          @click="toggleActiveShortcut"
        >
          已生效 <span class="shortcut-count">{{ activeCount }}</span>
        </button>
        <button v-for="item in shortcuts" :key="item.id" type="button" :data-group="item.id" :aria-pressed="selectedGroups.includes(item.id)" @click="toggleShortcut(item.id)">
          {{ item.label }} <span class="shortcut-count">{{ item.count }}</span>
        </button>
      </div>

      <!-- Calculator Mode Groups -->
      <template v-if="!isTimelineMode">
        <section v-for="group in visibleCalcGroups" :key="group.id" :aria-label="group.label" class="buff-group">
          <h3>
            <button class="group-toggle" type="button" :aria-expanded="group.expanded" :aria-controls="panelId + '-' + group.id"
              @click="toggleGroup(group.id, group.expanded)">
              <span class="chevron" aria-hidden="true"></span>
              {{ group.label }} <span class="count">{{ group.cards.length }}</span>
            </button>
          </h3>
          <div v-show="group.expanded" :id="panelId + '-' + group.id" class="buff-options">
            <CalculatorBuffCardItem
              v-for="card in group.cards"
              :key="card.key"
              :card="card"
              :panel-id="panelId"
              :unlocked="isUnlocked(card)"
              :readonly="readonly"
              :note="cardNoteWithHints(card)"
              :field-value="fieldValue"
              @lock-click="handleLockClick(card)"
              @toggle="toggleCard(card, $event)"
              @select-tier="selectTier(card, $event)"
              @set-field="(field, event) => setField(card, field, event)"
              @set-count-field="(field, value) => setCountField(card, field, value)"
            />
          </div>
        </section>
      </template>

      <!-- Timeline Mode Groups (Reusing CalculatorChoiceCard & Unified Grouping) -->
      <template v-else>
        <section v-for="group in visibleTimelineGroups" :key="group.id" :aria-label="group.label" class="buff-group">
          <h3>
            <button class="group-toggle" type="button" :aria-expanded="group.expanded" :aria-controls="panelId + '-' + group.id"
              @click="toggleGroup(group.id, group.expanded)">
              <span class="chevron" aria-hidden="true"></span>
              {{ group.label }} <span class="count">{{ group.items.length }}</span>
            </button>
          </h3>
          <div v-show="group.expanded" :id="panelId + '-' + group.id" class="buff-options">
            <button
              v-for="item in group.items"
              :key="item.key"
              type="button"
              class="buff-card"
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
          </div>
        </section>
      </template>

      <LibraryEmptyState
        v-if="!visibleTotalCount"
        :title="isTimelineMode ? '当前队伍暂无可记录增益' : '当前配装与伤害没有可选增益'"
        filtered-title="没有匹配的增益"
        :filtered="hasActiveFilter"
        @clear="query = ''; resetFilters()"
      />
    </div>

    <template v-if="!inline" #footer>
      <div v-if="!isTimelineMode" class="buff-actions">
        <span class="buff-footer-count">{{ readonly ? `本击已生效 ${activeCount} 项` : `已启用 ${activeCount} 项` }}</span>
        <button v-if="!readonly" type="button" class="ui-action" data-accent="anemo" @click="apply">应用增益</button>
      </div>
      <div v-else class="buff-actions timeline-footer">
        <span class="buff-footer-count">当前时刻已生效 {{ activeCount }} 项</span>
        <div class="interval-bar" role="group" aria-label="覆盖区间设置">
          <label class="interval-field">
            <span>起始（秒）</span>
            <input v-model.number="startSec" class="interval-input" type="number" min="0" max="3600" step="0.1" aria-label="增益起始时间（秒）">
          </label>
          <label class="interval-field">
            <span>持续（秒）</span>
            <input v-model="customDurationSec" class="interval-input" type="number" min="0.1" max="3600" step="0.5" placeholder="默认" aria-label="增益持续时长（秒）">
          </label>
        </div>
      </div>
    </template>
  </component>

  <WorkbenchDialog v-if="!inline && filterOpen" title="筛选增益" size="filter" @close="filterOpen = false">
    <FilterPanel>
      <section>
        <h3>生效状态</h3>
        <ChoiceGroup joined :model-value="activeStateFilter" :options="activeStateOptions" label="筛选生效状态" tone="hydro" @update:model-value="activeStateFilter = $event as ActiveStateFilter" />
      </section>
      <section v-if="groupFilterOptions.length > 1">
        <h3>归属角色</h3>
        <ChoiceGroup :model-value="selectedGroups" :options="groupFilterOptions" label="筛选归属角色" @update:model-value="selectedGroups = $event as string[]" />
      </section>
      <section>
        <h3>增益来源</h3>
        <ChoiceGroup :model-value="selectedOrigins" :options="originOptions" label="筛选增益来源" tone="hydro" @update:model-value="selectedOrigins = $event as BuffOriginFilter[]" />
      </section>
      <section>
        <h3>持续类型</h3>
        <ChoiceGroup :model-value="selectedDurations" :options="durationOptions" label="筛选持续类型" tone="electro" @update:model-value="selectedDurations = $event as BuffDurationFilter[]" />
      </section>
      <section v-if="scopeOptions.length > 1">
        <h3>作用范围</h3>
        <ChoiceGroup :model-value="selectedScopes" :options="scopeOptions" label="筛选作用范围" @update:model-value="selectedScopes = $event as BuffRecipientScope[]" />
      </section>
    </FilterPanel>
    <template #footer><FilterActions flush @reset="resetFilters" @confirm="filterOpen = false" /></template>
  </WorkbenchDialog>
</template>

<style scoped>
.buff-picker { display: grid; gap: 10px; }
.buff-shortcuts {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
}
.buff-shortcuts button {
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
.buff-shortcuts button[aria-pressed=true] {
  color: var(--element-anemo-deep);
  background: var(--element-anemo-light);
  border-color: var(--element-anemo-primary);
}
.buff-shortcuts button.active-shortcut[aria-pressed=true] {
  color: var(--element-hydro-deep);
  background: var(--element-hydro-light);
  border-color: var(--element-hydro-primary);
}
.shortcut-count {
  font-size: var(--font-body);
  font-weight: 600;
  opacity: 0.85;
  font-variant-numeric: tabular-nums;
}
.buff-group h3 { margin: 0; }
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
[aria-expanded=true] .chevron { transform: rotate(45deg); }
.count {
  color: var(--muted);
  font-size: 15px;
  font-variant-numeric: tabular-nums;
}
.buff-options {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 310px), 1fr));
  align-items: stretch;
  gap: 12px;
  padding: 4px 0 10px;
}
.buff-card {
  display: grid;
  align-content: stretch;
  text-align: left;
  height: 100%;
  min-width: 0;
  padding: 12px;
  background: var(--surface-raised);
  color: var(--ink);
}
.buff-card.chosen { --card-rest-edge: var(--element-hydro-primary); }
.buff-active-check {
  flex: none;
  width: 20px;
  height: 20px;
  border: 1.5px solid var(--element-hydro-deep);
  border-radius: 6px;
  background: var(--element-hydro-deep);
  display: grid;
  place-items: center;
}
.buff-active-check::after {
  content: '';
  width: 5px;
  height: 9px;
  border: solid #fff;
  border-width: 0 2px 2px 0;
  transform: rotate(42deg) translate(-1px, -1px);
}
.buff-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
}
.buff-footer-count {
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

.buff-picker-inline-shell {
  display: grid;
  gap: 8px;
  min-width: 0;
}
.buff-picker.is-inline { gap: 8px; font-size: var(--font-timeline-compact); }
.buff-picker.is-inline :deep(.library-search) { max-width: none; }
.buff-picker.is-inline :deep(.library-search input) {
  height: var(--control-height-md);
  min-height: var(--control-height-md);
  padding: 0 32px 0 30px;
  font-size: var(--font-timeline-compact);
}
.buff-picker.is-inline :deep(.library-search > svg) {
  left: 9px;
  top: 9px;
  width: 14px;
  height: 14px;
}
.buff-picker.is-inline :deep(.library-search-clear) { right: 4px; top: 4px; }
.buff-picker.is-inline .buff-shortcuts { gap: 6px; }
.buff-picker.is-inline .buff-shortcuts button {
  height: var(--control-height-sm);
  min-height: var(--control-height-sm);
  padding: 0 8px;
  font-size: var(--font-timeline-compact);
}
.buff-picker.is-inline .shortcut-count { font-size: var(--font-timeline-compact); }
.buff-picker.is-inline .group-toggle {
  min-height: 28px;
  padding: 4px 2px;
  gap: 6px;
  font-size: var(--font-body);
}
.buff-picker.is-inline .count { font-size: var(--font-timeline-compact); }
.buff-picker.is-inline .buff-options {
  grid-template-columns: minmax(0, 1fr);
  gap: 8px;
  padding: 2px 0 6px;
}
.buff-picker.is-inline :deep(.buff-entry) { padding: 8px 10px; gap: 6px; }
.buff-picker.is-inline :deep(.choice-card) { min-height: 0; }
.buff-picker.is-inline :deep(.choice-head) { grid-template-columns: 38px minmax(0, 1fr); gap: 8px; }
.buff-picker.is-inline :deep(.portrait) { width: 38px; height: 38px; }
.buff-picker.is-inline :deep(.title),
.buff-picker.is-inline :deep(.title strong) { font-size: 13px; line-height: 1.3; }
.buff-picker.is-inline :deep(.official),
.buff-picker.is-inline :deep(.source),
.buff-picker.is-inline :deep(.meta-tag),
.buff-picker.is-inline :deep(.meta-row),
.buff-picker.is-inline :deep(.note),
.buff-picker.is-inline :deep(.value),
.buff-picker.is-inline :deep(.code),
.buff-picker.is-inline :deep(.scope-tag),
.buff-picker.is-inline :deep(.origin-tag),
.buff-picker.is-inline :deep(.buff-control-label),
.buff-picker.is-inline :deep(.buff-field-label),
.buff-picker.is-inline :deep(.buff-field-input),
.buff-picker.is-inline :deep(.buff-tier-btn),
.buff-picker.is-inline :deep(.buff-stepper-value) { font-size: var(--font-timeline-compact); line-height: 1.35; }
.buff-picker.is-inline :deep(.note),
.buff-picker.is-inline :deep(.value) {
  display: block;
  -webkit-line-clamp: unset;
  line-clamp: unset;
  overflow: visible;
}
</style>
