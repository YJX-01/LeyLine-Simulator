import { computed, ref, watch } from 'vue';
import type { AttributePanel, CombatConditions, DamageRequest, DamageResult, Value } from '@leyline/schema';
import {
  applyBuffCardFieldValue,
  applyBuffCardTier,
  applyBuffCardToggle,
  buffCardDuration,
  buffCardOrigin,
  buffFieldDraftValue,
  buffOriginTone,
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
import { clonePlain } from '../../domain/shared/clone';

export type BuffPickerActiveStateFilter = 'all' | 'active' | 'inactive';
type BuffPickerField = CalculatorFactField & { label: string };

export const BUFF_ACTIVE_STATE_OPTIONS: { value: BuffPickerActiveStateFilter; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'active', label: '已生效' },
  { value: 'inactive', label: '未生效' },
];

export const BUFF_DURATION_OPTIONS: { value: BuffDurationFilter; label: string }[] = [
  { value: 'timed', label: '限时触发' },
  { value: 'permanent', label: '常驻条件' },
];

const SCOPE_LABELS: Record<BuffRecipientScope, string> = {
  owner: '自身',
  team: '全队',
  'on-field': '前台',
  target: '怪物',
  specific: '特定',
};

const SCOPE_ORDER: readonly BuffRecipientScope[] = ['owner', 'team', 'on-field', 'target', 'specific'];

interface BuffPickerPropsLike {
  mode: 'calculator' | 'timeline';
  readonly: boolean;
  activeOnly: boolean;
  choices: CalculatorBuff[];
  damage?: DamageRequest;
  actorId: string;
  actorNames: ReadonlyMap<string, string>;
  intervals: CombatConditions;
  fields: BuffPickerField[];
  hitFacts: CalculatorFactSetting[];
  mainPageFactKeys: Set<string>;
  realResult?: DamageResult;
  actorPanels?: ReadonlyMap<string, AttributePanel>;
  timelineChoices: readonly TimelineQuickBuffOption[];
  activeActorId: string;
  preferGlobal: boolean;
  cursorMs: number;
  activeBuffKeys: ReadonlySet<string>;
}

const timelineItemOrigin = (item: TimelineQuickBuffOption): BuffOriginFilter =>
  item.display.originKind === 'public'
    ? 'public'
    : item.display.originKind === 'set'
      ? 'artifact'
      : item.display.originKind;

const timelineItemDuration = (item: TimelineQuickBuffOption): BuffDurationFilter =>
  item.triggerKind === 'event' ? 'timed' : 'permanent';

export function timelineOriginTone(item: TimelineQuickBuffOption) {
  const category = item.display.originKind === 'public'
    ? (item.globalKind === 'resonance' ? 'resonance' : item.globalKind === 'gleam' ? 'gleam' : 'scene')
    : item.display.originKind === 'set'
      ? 'artifact'
      : item.display.originKind;
  return buffOriginTone({ category, originTag: item.display.originTag, icon: item.display.icon });
}

export function timelineValueTone(item: TimelineQuickBuffOption) {
  return buffValueTone({ target: item.display.target, modifiers: [], effectParts: item.display.effectParts }, true);
}

function buildTimelineBuffGroups(
  choices: readonly TimelineQuickBuffOption[],
  activeActorId: string,
  preferGlobal: boolean,
) {
  const byGroup = new Map<string, { id: string; label: string; items: TimelineQuickBuffOption[] }>();
  for (const item of choices) {
    const id = item.globalKind ? '__global__' : item.actorId;
    const existing = byGroup.get(id);
    if (existing) existing.items.push(item);
    else byGroup.set(id, { id, label: item.globalKind ? '共鸣与领域' : item.actorName, items: [item] });
  }
  return [...byGroup.values()].sort((a, b) => {
    if (a.id === '__global__') return preferGlobal ? -1 : 1;
    if (b.id === '__global__') return preferGlobal ? 1 : -1;
    if (a.id === activeActorId) return -1;
    if (b.id === activeActorId) return 1;
    return 0;
  });
}

function useBuffPickerFilters() {
  const query = ref('');
  const term = computed(() => query.value.trim().toLowerCase());
  const selectedGroups = ref<string[]>([]);
  const activeStateFilter = ref<BuffPickerActiveStateFilter>('all');
  const selectedOrigins = ref<BuffOriginFilter[]>([]);
  const selectedDurations = ref<BuffDurationFilter[]>([]);
  const selectedScopes = ref<BuffRecipientScope[]>([]);
  const browsing = ref(new Map<string, boolean>());
  const searching = ref(new Map<string, boolean>());
  const filteredExpanded = ref(new Map<string, boolean>());
  watch(term, () => searching.value.clear());

  const filterCount = computed(() =>
    selectedGroups.value.length
    + Number(activeStateFilter.value !== 'all')
    + selectedOrigins.value.length
    + selectedDurations.value.length
    + selectedScopes.value.length,
  );
  const hasActiveFilter = computed(() => Boolean(term.value) || filterCount.value > 0);

  const matchesFilter = (
    active: boolean,
    origin: BuffOriginFilter,
    duration: BuffDurationFilter,
    scope: BuffRecipientScope | undefined,
    searchText: string,
  ) => (activeStateFilter.value !== 'active' || active)
    && (activeStateFilter.value !== 'inactive' || !active)
    && (!selectedOrigins.value.length || selectedOrigins.value.includes(origin))
    && (!selectedDurations.value.length || selectedDurations.value.includes(duration))
    && (!selectedScopes.value.length || Boolean(scope && selectedScopes.value.includes(scope)))
    && (!term.value || searchText.includes(term.value));

  const isGroupExpanded = (id: string, defaultExpanded: boolean) =>
    filterCount.value > 0
      ? filteredExpanded.value.get(id) ?? true
      : term.value
        ? searching.value.get(id) ?? true
        : browsing.value.get(id) ?? defaultExpanded;

  function toggleShortcut(id: string) {
    if (selectedGroups.value.includes(id)) {
      selectedGroups.value = selectedGroups.value.filter(group => group !== id);
      return;
    }
    selectedGroups.value = [...selectedGroups.value, id];
    filteredExpanded.value.set(id, true);
  }

  function toggleGroup(id: string, expanded: boolean) {
    const map = filterCount.value ? filteredExpanded.value : term.value ? searching.value : browsing.value;
    map.set(id, !expanded);
  }

  function resetFilters() {
    selectedGroups.value = [];
    activeStateFilter.value = 'all';
    selectedOrigins.value = [];
    selectedDurations.value = [];
    selectedScopes.value = [];
    filteredExpanded.value.clear();
  }

  return {
    query,
    selectedGroups,
    activeStateFilter,
    selectedOrigins,
    selectedDurations,
    selectedScopes,
    filterCount,
    hasActiveFilter,
    matchesFilter,
    isGroupExpanded,
    toggleShortcut,
    toggleGroup,
    resetFilters,
  };
}

function freezeInitialCardOrder(props: BuffPickerPropsLike, current: DamageRequest, fields: BuffPickerField[]) {
  if (props.mode === 'timeline') return new Map<string, number>();
  const initialGroups = buildCalculatorBuffCards({
    choices: props.choices,
    current,
    changes: new Map(),
    fields,
    hitOwnerId: props.actorId,
    actorNames: props.actorNames,
    realResult: props.realResult,
    actorPanels: props.actorPanels,
    readonly: props.readonly,
  });
  const map = new Map<string, number>();
  let index = 0;
  for (const group of initialGroups) {
    for (const card of group.cards) map.set(card.key, index++);
  }
  return map;
}

/** Shared filtering, grouping, ordering, and mutation logic for CalculatorBuffPicker (calculator + timeline modes). */
export function useBuffPicker(props: BuffPickerPropsLike) {
  const isTimelineMode = computed(() => props.mode === 'timeline');
  const filters = useBuffPickerFilters();

  const startSec = ref(Number((props.cursorMs / 1000).toFixed(2)));
  const customDurationSec = ref<number | ''>('');
  watch(() => props.cursorMs, ms => {
    startSec.value = Number((ms / 1000).toFixed(2));
  });

  const changes = ref(new Map<string, boolean>());
  const unlockedCards = ref(new Set<string>());
  const draft = ref<DamageRequest>(props.damage ? clonePlain(props.damage) : emptyDamageRequest());
  watch(() => props.damage, next => {
    if (props.readonly && next) draft.value = clonePlain(next);
  });
  const current = computed(() => withCurrentConditions(draft.value, props.intervals, props.actorId));
  const initialCheckedIds = new Set(props.choices.filter(item => item.checked).map(item => item.id));
  const eligibleFields = computed(() => props.fields.filter(field => !(
    props.mainPageFactKeys.has(field.key)
    && (field.subject?.kind === 'event' || (field.subject?.kind === 'actor' && field.subject.id === props.actorId))
  )));

  // Freeze card ordering at open so toggling checkboxes never moves cards under the cursor.
  const initialOrder = freezeInitialCardOrder(props, current.value, eligibleFields.value);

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
      .map(group => ({ ...group, cards: group.cards.filter(card => card.checked), defaultExpanded: true }))
      .filter(group => group.cards.length > 0);
  });

  const allTimelineGroups = computed(() =>
    isTimelineMode.value ? buildTimelineBuffGroups(props.timelineChoices, props.activeActorId, props.preferGlobal) : [],
  );
  const isTimelineItemActive = (item: TimelineQuickBuffOption) => props.activeBuffKeys.has(item.key);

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

  const scopeOptions = computed(() => {
    const present = new Set<BuffRecipientScope>();
    if (isTimelineMode.value) {
      for (const item of props.timelineChoices) present.add(item.recipientScope);
    } else {
      for (const group of allCalcGroups.value) {
        for (const card of group.cards) present.add(card.primary.recipientScope ?? 'owner');
      }
    }
    return SCOPE_ORDER.filter(scope => present.has(scope)).map(scope => ({ value: scope, label: SCOPE_LABELS[scope] }));
  });

  const shortcuts = computed(() =>
    isTimelineMode.value
      ? allTimelineGroups.value.map(group => ({ id: group.id, label: group.label, count: group.items.length }))
      : allCalcGroups.value.map(group => ({ id: group.id, label: group.label, count: group.cards.length })),
  );
  const groupFilterOptions = computed(() => shortcuts.value.map(item => ({ value: item.id, label: item.label })));
  const activeCount = computed(() =>
    isTimelineMode.value
      ? props.timelineChoices.filter(isTimelineItemActive).length
      : allCalcGroups.value.reduce((total, group) => total + group.cards.filter(card => card.checked).length, 0),
  );

  const visibleCalcGroups = computed(() => isTimelineMode.value ? [] : allCalcGroups.value
    .filter(group => !filters.selectedGroups.value.length || filters.selectedGroups.value.includes(group.id))
    .map(group => ({
      ...group,
      cards: group.cards.filter(card => filters.matchesFilter(
        card.checked,
        buffCardOrigin(card),
        buffCardDuration(card),
        card.primary.recipientScope ?? 'owner',
        card.searchText,
      )),
      expanded: filters.isGroupExpanded(group.id, group.defaultExpanded),
    }))
    .filter(group => group.cards.length > 0));

  const visibleTimelineGroups = computed(() => !isTimelineMode.value ? [] : allTimelineGroups.value
    .filter(group => !filters.selectedGroups.value.length || filters.selectedGroups.value.includes(group.id))
    .map(group => ({
      ...group,
      items: group.items.filter(item => filters.matchesFilter(
        isTimelineItemActive(item),
        timelineItemOrigin(item),
        timelineItemDuration(item),
        item.recipientScope,
        [item.label, item.display.name, item.display.alias, item.actorName, item.display.originLabel, item.display.summary]
          .filter(Boolean).join(' ').toLowerCase(),
      )),
      expanded: filters.isGroupExpanded(group.id, true),
    }))
    .filter(group => group.items.length > 0));

  const visibleTotalCount = computed(() =>
    isTimelineMode.value
      ? visibleTimelineGroups.value.reduce((sum, g) => sum + g.items.length, 0)
      : visibleCalcGroups.value.reduce((sum, g) => sum + g.cards.length, 0),
  );

  function parseTimelineInterval() {
    const startMs = Number.isFinite(startSec.value) && startSec.value >= 0
      ? Math.round(startSec.value * 1000)
      : Math.round(props.cursorMs);
    const durationNum = Number(customDurationSec.value);
    const durationMs = customDurationSec.value !== '' && Number.isFinite(durationNum) && durationNum > 0
      ? Math.round(durationNum * 1000)
      : undefined;
    return { startMs, ...(durationMs !== undefined ? { durationMs } : {}) };
  }

  const mutationContext = (): BuffPickerMutationContext => ({
    draft: draft.value,
    current: current.value,
    intervals: props.intervals,
    actorId: props.actorId,
    choices: props.choices,
    changes: changes.value,
    initialCheckedIds,
    hitFacts: props.hitFacts,
  });

  function fieldValue(field: BuffPickerField): string | number | boolean {
    const preset = calculatorFactPreset(field, props.actorId).value;
    const val = buffFieldDraftValue(field, current.value, props.choices, props.actorId, preset);
    return val == null || val === '' ? (field.key === 'hpRatio' ? Number(preset) * 100 : preset) : val;
  }

  function setField(card: CalculatorBuffCard, field: BuffPickerField, event: Event) {
    const input = event.target as HTMLInputElement;
    const raw = input.value;
    const type = field.type;
    const value: Value = raw === '' ? calculatorFactPreset(field, props.actorId)
      : type.kind === 'quantity' ? { ...type, value: Number(raw) / (field.key === 'hpRatio' ? 100 : 1) }
        : type.kind === 'boolean' ? { kind: 'boolean', value: raw === 'true' }
          : { kind: 'enum', value: raw };
    applyBuffCardFieldValue(card, field, value, mutationContext());
    if (raw === '') input.value = String(fieldValue(field));
  }

  function setCountField(card: CalculatorBuffCard, field: BuffPickerField, nextValue: number) {
    if (field.type.kind === 'quantity') {
      applyBuffCardFieldValue(card, field, { ...field.type, value: nextValue }, mutationContext());
    }
  }

  const selectTier = (card: CalculatorBuffCard, tier: BuffCardTier) => applyBuffCardTier(card, tier, mutationContext());
  const isUnlocked = (card: CalculatorBuffCard) => unlockedCards.value.has(card.key);

  function clearUnlocked(key: string) {
    if (!unlockedCards.value.has(key)) return;
    const next = new Set(unlockedCards.value);
    next.delete(key);
    unlockedCards.value = next;
  }

  function toggleCard(card: CalculatorBuffCard, checked: boolean) {
    clearUnlocked(card.key);
    applyBuffCardToggle(card, checked, mutationContext());
  }

  function handleLockClick(card: CalculatorBuffCard) {
    if (!unlockedCards.value.has(card.key)) {
      const next = new Set(unlockedCards.value);
      next.add(card.key);
      unlockedCards.value = next;
      return;
    }
    toggleCard(card, false);
  }

  function cardNoteWithHints(card: CalculatorBuffCard): string | undefined {
    const parts: string[] = [];
    if (card.note) parts.push(card.note);
    const hp = card.primary.controls.hp;
    const curHp = hp ? calculatorFactValue(current.value, 'hpRatio', card.primary.ownerId, hp.subject) : undefined;
    if (!props.readonly && hp && !hpMatches(hp, curHp) && !card.checked) {
      parts.push(`勾选自动设为 ${Math.round(hp.preset * 100)}% 生命`);
    }
    return parts.length ? parts.join('，') : undefined;
  }

  const resolveApplyPayload = () => ({
    selected: resolveBuffSelection(props.choices, draft.value, props.intervals, props.actorId, changes.value),
    draft: draft.value,
  });

  return {
    isTimelineMode,
    ...filters,
    startSec,
    customDurationSec,
    originOptions,
    scopeOptions,
    shortcuts,
    groupFilterOptions,
    activeCount,
    visibleCalcGroups,
    visibleTimelineGroups,
    visibleTotalCount,
    isTimelineItemActive,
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
  };
}
