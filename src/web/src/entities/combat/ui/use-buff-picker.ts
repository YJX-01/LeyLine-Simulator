import {
  calculatorFactPreset,
  calculatorFactValue,
  clonePlain,
  hpMatches,
  resolveBuffSelection,
  withCurrentConditions,
  type BuffRecipientScope,
  type CalculatorFactField,
  type CalculatorFactSetting,
} from '@leyline/engine';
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
  emptyDamageRequest,
  isRatioBuffFact,
  type BuffCardTier,
  type BuffDurationFilter,
  type BuffOriginFilter,
  type BuffPickerMutationContext,
  type CalculatorBuff,
  type CalculatorBuffCard,
  type CalculatorBuffGroup,
  type QuickBuffOption,
} from '..';
import {
  BUFF_LOCK_STATE_OPTIONS,
  BUFF_REVERSE_FILTER_OPTIONS,
  useReverseBuffConstraints,
  type BuffConstraint,
  type BuffLockState,
  type BuffReverseStateFilter,
} from './use-reverse-buff-constraints';

export {
  BUFF_LOCK_STATE_OPTIONS,
  BUFF_REVERSE_FILTER_OPTIONS,
  type BuffConstraint,
  type BuffLockState,
  type BuffReverseStateFilter,
};

export type BuffPickerActiveStateFilter = 'all' | 'active' | 'inactive';

type BuffPickerField = CalculatorBuffCard['fields'][number];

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

interface CalculatorBuffPickerInput {
  mode: 'calculator';
  readonly: boolean;
  activeOnly: boolean;
  choices: CalculatorBuff[];
  damage?: DamageRequest;
  actorId: string;
  actorNames: ReadonlyMap<string, string>;
  intervals: CombatConditions;
  fields: (CalculatorFactField & { label: string })[];
  hitFacts: CalculatorFactSetting[];
  mainPageFactKeys: Set<string>;
  realResult?: DamageResult;
  actorPanels?: ReadonlyMap<string, AttributePanel>;
}

interface TimelineBuffPickerInput {
  mode: 'timeline';
  timelineChoices: readonly QuickBuffOption[];
  activeActorId: string;
  preferGlobal: boolean;
  cursorMs: number;
  activeBuffKeys: ReadonlySet<string>;
}

interface ReverseBuffPickerInput {
  mode: 'reverse';
  groups: readonly CalculatorBuffGroup[];
  actorId: string;
  constraints: Readonly<Record<string, BuffConstraint>>;
  linkedCards?: (allCards: readonly CalculatorBuffCard[], card: CalculatorBuffCard) => CalculatorBuffCard[];
}

type BuffPickerSource = CalculatorBuffPickerInput | TimelineBuffPickerInput | ReverseBuffPickerInput;

const timelineItemOrigin = (item: QuickBuffOption): BuffOriginFilter =>
  item.display.originKind === 'public'
    ? 'public'
    : item.display.originKind === 'set'
      ? 'artifact'
      : item.display.originKind;

const timelineItemDuration = (item: QuickBuffOption): BuffDurationFilter =>
  item.triggerKind === 'event' ? 'timed' : 'permanent';

export function timelineOriginTone(item: QuickBuffOption) {
  const category = item.display.originKind === 'public'
    ? (item.globalKind ?? 'scene')
    : item.display.originKind === 'set'
      ? 'artifact'
      : item.display.originKind;
  return buffOriginTone({ category, originTag: item.display.originTag, icon: item.display.icon });
}

export function timelineValueTone(item: QuickBuffOption) {
  return buffValueTone({ target: item.display.target, modifiers: [], effectParts: item.display.effectParts }, true);
}

function buildTimelineBuffGroups(
  choices: readonly QuickBuffOption[],
  activeActorId: string,
  preferGlobal: boolean,
) {
  const byGroup = new Map<string, { id: string; label: string; items: QuickBuffOption[] }>();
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

function useBuffPickerFilters(isReverseMode: () => boolean) {
  const query = ref('');
  const term = computed(() => query.value.trim().toLowerCase());
  const selectedGroups = ref<string[]>([]);
  const activeStateFilter = ref<BuffPickerActiveStateFilter>('all');
  const reverseStateFilter = ref<BuffReverseStateFilter>('all');
  const selectedOrigins = ref<BuffOriginFilter[]>([]);
  const selectedDurations = ref<BuffDurationFilter[]>([]);
  const selectedScopes = ref<BuffRecipientScope[]>([]);
  const browsing = ref(new Map<string, boolean>());
  const searching = ref(new Map<string, boolean>());
  const filteredExpanded = ref(new Map<string, boolean>());
  watch(term, () => searching.value.clear());

  const filterCount = computed(() =>
    selectedGroups.value.length
    + Number(isReverseMode() ? reverseStateFilter.value !== 'all' : activeStateFilter.value !== 'all')
    + selectedOrigins.value.length
    + selectedDurations.value.length
    + selectedScopes.value.length,
  );
  const hasActiveFilter = computed(() => Boolean(term.value) || filterCount.value > 0);

  const matchesFilter = (
    state: boolean | BuffLockState,
    origin: BuffOriginFilter,
    duration: BuffDurationFilter,
    scope: BuffRecipientScope | undefined,
    searchText: string,
  ) => (typeof state === 'boolean'
    ? (activeStateFilter.value !== 'active' || state) && (activeStateFilter.value !== 'inactive' || !state)
    : (reverseStateFilter.value === 'all' || state === reverseStateFilter.value))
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
    reverseStateFilter.value = 'all';
    selectedOrigins.value = [];
    selectedDurations.value = [];
    selectedScopes.value = [];
    filteredExpanded.value.clear();
  }

  return {
    query,
    selectedGroups,
    activeStateFilter,
    reverseStateFilter,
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

function freezeInitialCardOrder(
  input: BuffPickerSource,
  current: DamageRequest,
  fields: (CalculatorFactField & { label: string })[],
) {
  if (input.mode !== 'calculator') return new Map<string, number>();
  const initialGroups = buildCalculatorBuffCards({
    choices: input.choices,
    current,
    changes: new Map(),
    fields,
    hitOwnerId: input.actorId,
    actorNames: input.actorNames,
    realResult: input.realResult,
    actorPanels: input.actorPanels,
    readonly: input.readonly,
  });
  const map = new Map<string, number>();
  let index = 0;
  for (const group of initialGroups) {
    for (const card of group.cards) map.set(card.key, index++);
  }
  return map;
}

/** Shared filtering, grouping, ordering, and mutation logic for CalculatorBuffPicker (calculator, timeline, and reverse modes). */
export function useBuffPicker(getSource: () => BuffPickerSource) {
  const isTimelineMode = computed(() => getSource().mode === 'timeline');
  const isReverseMode = computed(() => getSource().mode === 'reverse');
  const filters = useBuffPickerFilters(() => isReverseMode.value);

  const initialSource = getSource();
  const reverse = useReverseBuffConstraints(() => {
    const src = getSource();
    return src.mode === 'reverse' ? src : undefined;
  });
  const initialCursorMs = initialSource.mode === 'timeline' ? initialSource.cursorMs : 0;
  const startSec = ref(Number((initialCursorMs / 1000).toFixed(2)));
  const customDurationSec = ref<number | ''>('');
  watch(() => {
    const src = getSource();
    return src.mode === 'timeline' ? src.cursorMs : 0;
  }, ms => {
    startSec.value = Number((ms / 1000).toFixed(2));
  });

  const changes = ref(new Map<string, boolean>());
  const unlockedCards = ref(new Set<string>());
  const draft = ref<DamageRequest>(
    initialSource.mode === 'calculator' && initialSource.damage ? clonePlain(initialSource.damage) : emptyDamageRequest(),
  );
  watch(() => {
    const src = getSource();
    return src.mode === 'calculator' && src.readonly ? src.damage : undefined;
  }, next => {
    if (next) draft.value = clonePlain(next);
  });
  const current = computed(() => {
    const src = getSource();
    return src.mode === 'calculator'
      ? withCurrentConditions(draft.value, src.intervals, src.actorId)
      : draft.value;
  });
  const initialCheckedIds = new Set(
    initialSource.mode === 'calculator'
      ? initialSource.choices.filter(item => item.checked).map(item => item.id)
      : [],
  );
  const eligibleFields = computed(() => {
    const src = getSource();
    if (src.mode !== 'calculator') return [];
    return src.fields.filter(field => !(
      src.mainPageFactKeys.has(field.key)
      && (field.subject?.kind === 'event' || (field.subject?.kind === 'actor' && field.subject.id === src.actorId))
    ));
  });

  // Freeze card ordering at open so toggling checkboxes never moves cards under the cursor.
  const initialOrder = freezeInitialCardOrder(initialSource, current.value, eligibleFields.value);

  const allCalcGroups = computed(() => {
    const src = getSource();
    if (src.mode !== 'calculator') return [];
    const groups = buildCalculatorBuffCards({
      choices: src.choices,
      current: current.value,
      changes: changes.value,
      fields: eligibleFields.value,
      hitOwnerId: src.actorId,
      actorNames: src.actorNames,
      initialOrder,
      realResult: src.realResult,
      actorPanels: src.actorPanels,
      readonly: src.readonly,
    });
    if (!src.activeOnly) return groups;
    return groups
      .map(group => ({ ...group, cards: group.cards.filter(card => card.checked), defaultExpanded: true }))
      .filter(group => group.cards.length > 0);
  });

  const allTimelineGroups = computed(() => {
    const src = getSource();
    return src.mode === 'timeline' ? buildTimelineBuffGroups(src.timelineChoices, src.activeActorId, src.preferGlobal) : [];
  });
  const isTimelineItemActive = (item: QuickBuffOption) => {
    const src = getSource();
    return src.mode === 'timeline' && src.activeBuffKeys.has(item.key);
  };

  const originOptions = computed<{ value: BuffOriginFilter; label: string }[]>(() => {
    const src = getSource();
    const base: { value: BuffOriginFilter; label: string }[] = [
      { value: 'character', label: '角色' },
      { value: 'weapon', label: '武器' },
      { value: 'artifact', label: '圣遗物' },
    ];
    if (src.mode === 'timeline') {
      if (src.timelineChoices.some(item => item.display.originKind === 'public')) {
        base.push({ value: 'public', label: '共鸣与领域' });
      }
    } else {
      const groups = src.mode === 'reverse' ? reverse.reverseGroups.value : allCalcGroups.value;
      if (groups.some(g => g.cards.some(c => buffCardOrigin(c) === 'public'))) {
        base.push({ value: 'public', label: '共鸣与场景' });
      }
    }
    return base;
  });

  const scopeOptions = computed(() => {
    const src = getSource();
    const present = new Set<BuffRecipientScope>();
    if (src.mode === 'timeline') {
      for (const item of src.timelineChoices) present.add(item.recipientScope);
    } else {
      const groups = src.mode === 'reverse' ? reverse.reverseGroups.value : allCalcGroups.value;
      for (const group of groups) {
        for (const card of group.cards) present.add(card.primary.recipientScope ?? 'owner');
      }
    }
    return SCOPE_ORDER.filter(scope => present.has(scope)).map(scope => ({ value: scope, label: SCOPE_LABELS[scope] }));
  });

  const shortcuts = computed(() =>
    isTimelineMode.value
      ? allTimelineGroups.value.map(group => ({ id: group.id, label: group.label, count: group.items.length }))
      : (isReverseMode.value ? reverse.reverseGroups.value : allCalcGroups.value).map(group => ({ id: group.id, label: group.label, count: group.cards.length })),
  );
  const groupFilterOptions = computed(() => shortcuts.value.map(item => ({ value: item.id, label: item.label })));
  const activeCount = computed(() => {
    const src = getSource();
    return src.mode === 'timeline'
      ? src.timelineChoices.filter(item => src.activeBuffKeys.has(item.key)).length
      : src.mode === 'reverse'
        ? reverse.reverseCounts.value.on
        : allCalcGroups.value.reduce((total, group) => total + group.cards.filter(card => card.checked).length, 0);
  });

  const visibleCalcGroups = computed(() => isTimelineMode.value || isReverseMode.value ? [] : allCalcGroups.value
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

  const visibleReverseGroups = computed(() => !isReverseMode.value ? [] : reverse.reverseGroups.value
    .filter(group => !filters.selectedGroups.value.length || filters.selectedGroups.value.includes(group.id))
    .map(group => ({
      ...group,
      cards: group.cards.filter(card => filters.matchesFilter(
        reverse.reverseEffectiveState(card),
        buffCardOrigin(card),
        buffCardDuration(card),
        card.primary.recipientScope ?? 'owner',
        card.searchText,
      )),
      expanded: filters.isGroupExpanded(group.id, true),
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
      : (isReverseMode.value ? visibleReverseGroups.value : visibleCalcGroups.value).reduce((sum, g) => sum + g.cards.length, 0),
  );

  function parseTimelineInterval() {
    const src = getSource();
    const fallbackMs = src.mode === 'timeline' ? src.cursorMs : 0;
    const startMs = Number.isFinite(startSec.value) && startSec.value >= 0
      ? Math.round(startSec.value * 1000)
      : Math.round(fallbackMs);
    const durationNum = Number(customDurationSec.value);
    const durationMs = customDurationSec.value !== '' && Number.isFinite(durationNum) && durationNum > 0
      ? Math.round(durationNum * 1000)
      : undefined;
    return { startMs, ...(durationMs !== undefined ? { durationMs } : {}) };
  }

  const mutationContext = (): BuffPickerMutationContext | undefined => {
    const src = getSource();
    if (src.mode !== 'calculator') return undefined;
    return {
      draft: draft.value,
      current: current.value,
      intervals: src.intervals,
      actorId: src.actorId,
      choices: src.choices,
      changes: changes.value,
      initialCheckedIds,
      hitFacts: src.hitFacts,
    };
  };

  function fieldValue(field: BuffPickerField): string | number | boolean {
    const src = getSource();
    if (src.mode !== 'calculator') return '';
    const preset = calculatorFactPreset(field, src.actorId).value;
    const isRatio = isRatioBuffFact(field.key, field.type, field.displayLabel);
    const val = buffFieldDraftValue(field, current.value, src.choices, src.actorId, preset);
    return val == null || val === '' ? (isRatio ? Number((Number(preset) * 100).toFixed(2)) : preset) : val;
  }

  function setField(card: CalculatorBuffCard, field: BuffPickerField, event: Event) {
    const src = getSource();
    const ctx = mutationContext();
    if (src.mode !== 'calculator' || !ctx) return;
    const input = event.target as HTMLInputElement;
    const raw = input.value;
    const type = field.type;
    const isRatio = isRatioBuffFact(field.key, field.type, field.displayLabel);
    const value: Value = raw === '' ? calculatorFactPreset(field, src.actorId)
      : type.kind === 'quantity' ? { ...type, value: Number(raw) / (isRatio ? 100 : 1) }
        : type.kind === 'boolean' ? { kind: 'boolean', value: raw === 'true' }
          : { kind: 'enum', value: raw };
    applyBuffCardFieldValue(card, field, value, ctx);
    if (raw === '') input.value = String(fieldValue(field));
  }

  function setCountField(card: CalculatorBuffCard, field: BuffPickerField, nextValue: number) {
    const ctx = mutationContext();
    if (ctx && field.type.kind === 'quantity') {
      applyBuffCardFieldValue(card, field, { ...field.type, value: nextValue }, ctx);
    }
  }

  const selectTier = (card: CalculatorBuffCard, tier: BuffCardTier) => {
    const ctx = mutationContext();
    if (ctx) applyBuffCardTier(card, tier, ctx);
  };
  const isUnlocked = (card: CalculatorBuffCard) => unlockedCards.value.has(card.key);

  function clearUnlocked(key: string) {
    if (!unlockedCards.value.has(key)) return;
    const next = new Set(unlockedCards.value);
    next.delete(key);
    unlockedCards.value = next;
  }

  function toggleCard(card: CalculatorBuffCard, checked: boolean) {
    const ctx = mutationContext();
    if (!ctx) return;
    clearUnlocked(card.key);
    applyBuffCardToggle(card, checked, ctx);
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
    const src = getSource();
    const parts: string[] = [];
    if (card.note) parts.push(card.note);
    const hp = card.primary.controls.hp;
    const curHp = hp ? calculatorFactValue(current.value, 'hpRatio', card.primary.ownerId, hp.subject) : undefined;
    if (src.mode === 'calculator' && !src.readonly && hp && !hpMatches(hp, curHp) && !card.checked) {
      parts.push(`勾选自动设为 ${Math.round(hp.preset * 100)}% 生命`);
    }
    return parts.length ? parts.join('，') : undefined;
  }

  const resolveApplyPayload = () => {
    const src = getSource();
    return {
      selected: src.mode === 'calculator'
        ? resolveBuffSelection(src.choices, draft.value, src.intervals, src.actorId, changes.value)
        : new Map<string, boolean>(),
      draft: draft.value,
    };
  };

  return {
    isTimelineMode,
    isReverseMode,
    ...filters,
    startSec,
    customDurationSec,
    originOptions,
    scopeOptions,
    shortcuts,
    groupFilterOptions,
    activeCount,
    reverseCounts: reverse.reverseCounts,
    visibleCalcGroups,
    visibleReverseGroups,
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
    reverseDraft: reverse.reverseDraft,
    reverseFieldsByCardKey: reverse.reverseFieldsByCardKey,
    reverseEffectiveState: reverse.reverseEffectiveState,
    reverseActiveTierId: reverse.reverseActiveTierId,
    resetReverseDraft: reverse.resetReverseDraft,
    setReverseCardState: reverse.setReverseCardState,
    selectReverseTier: reverse.selectReverseTier,
    readReverseFieldValue: reverse.readReverseFieldValue,
    setReverseInputField: reverse.setReverseInputField,
    setReverseCountField: reverse.setReverseCountField,
  };
}
