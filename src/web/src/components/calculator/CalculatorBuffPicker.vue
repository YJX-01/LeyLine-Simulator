<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue';
import type { AttributePanel, CombatConditions, DamageRequest, DamageResult, FactSubject, Value } from '@leyline/schema';
import {
  buffConditionsMet,
  buffFieldDraftValue,
  buildCalculatorBuffCards,
  calculatorFactPreset,
  calculatorFactValue,
  disableCalculatorBuff,
  enableCalculatorBuff,
  hpMatches,
  resolveBuffSelection,
  setCalculatorFact,
  withCurrentConditions,
  type BuffCardTier,
  type CalculatorBuff,
  type CalculatorBuffCard,
  type CalculatorFactField,
  type CalculatorFactSetting,
} from '../../domain/calculator';
import CalculatorBuffCardItem from './CalculatorBuffCard.vue';
import LibraryToolbar from '../library/LibraryToolbar.vue';
import WorkbenchDialog from '../ui/WorkbenchDialog.vue';

const props = defineProps<{
  choices: CalculatorBuff[];
  damage: DamageRequest;
  actorId: string;
  actorNames: ReadonlyMap<string, string>;
  intervals: CombatConditions;
  fields: (CalculatorFactField & { label: string })[];
  hitFacts: CalculatorFactSetting[];
  mainPageFactKeys: Set<string>;
  realResult?: DamageResult;
  actorPanels?: ReadonlyMap<string, AttributePanel>;
}>();

const emit = defineEmits<{
  apply: [changes: Map<string, boolean>, damage: DamageRequest];
  close: [];
}>();

const panelId = useId();
const changes = ref(new Map<string, boolean>());
const unlockedCards = ref(new Set<string>());
const draft = ref<DamageRequest>(JSON.parse(JSON.stringify(props.damage)));
const current = computed(() => withCurrentConditions(draft.value, props.intervals, props.actorId));
const query = ref('');
const term = computed(() => query.value.trim().toLowerCase());
const selectedGroups = ref<string[]>([]);
const browsing = ref(new Map<string, boolean>());
const searching = ref(new Map<string, boolean>());
const filteredExpanded = ref(new Map<string, boolean>());
watch(term, () => searching.value.clear());

const initialCheckedIds = new Set(props.choices.filter(item => item.checked).map(item => item.id));

type Field = typeof props.fields[number];
const isMainPageField = (field: Field) => Boolean(props.mainPageFactKeys.has(field.key)
  && (field.subject?.kind === 'event' || (field.subject?.kind === 'actor' && field.subject.id === props.actorId)));
const eligibleFields = computed(() => props.fields.filter(field => !isMainPageField(field)));

// Freeze card ordering at picker open so toggling checkboxes never moves cards under the user's cursor.
const initialOrder = (() => {
  const initialGroups = buildCalculatorBuffCards({
    choices: props.choices,
    current: current.value,
    changes: new Map(),
    fields: eligibleFields.value,
    hitOwnerId: props.actorId,
    actorNames: props.actorNames,
    realResult: props.realResult,
    actorPanels: props.actorPanels,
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

const allGroups = computed(() => buildCalculatorBuffCards({
  choices: props.choices,
  current: current.value,
  changes: changes.value,
  fields: eligibleFields.value,
  hitOwnerId: props.actorId,
  actorNames: props.actorNames,
  initialOrder,
  realResult: props.realResult,
  actorPanels: props.actorPanels,
}));

const shortcuts = computed(() => allGroups.value.map(group => ({
  id: group.id,
  label: group.label,
  count: group.cards.length,
})));

const visibleGroups = computed(() => {
  const activeFilter = selectedGroups.value.length > 0;
  return allGroups.value
    .filter(group => !activeFilter || selectedGroups.value.includes(group.id))
    .map(group => {
      const cards = term.value
        ? group.cards.filter(card => card.searchText.includes(term.value))
        : group.cards;
      const expanded = activeFilter
        ? (filteredExpanded.value.get(group.id) ?? true)
        : term.value
          ? (searching.value.get(group.id) ?? true)
          : (browsing.value.get(group.id) ?? group.defaultExpanded);
      return { ...group, cards, expanded };
    })
    .filter(group => group.cards.length > 0);
});

const activeCount = computed(() =>
  allGroups.value.reduce((total, group) => total + group.cards.filter(card => card.checked).length, 0),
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

function toggleGroup(id: string, expanded: boolean) {
  (selectedGroups.value.length ? filteredExpanded.value : term.value ? searching.value : browsing.value).set(id, !expanded);
}

function fieldId(field: { key: string; subject?: FactSubject }) {
  return JSON.stringify([field.subject, field.key]);
}

function fieldValue(field: Field): string | number | boolean {
  const preset = calculatorFactPreset(field, props.actorId).value;
  const val = buffFieldDraftValue(field, current.value, props.choices, props.actorId, preset);
  if (val == null || val === '') return field.key === 'hpRatio' ? Number(preset) * 100 : preset;
  return val;
}

function applyFieldValue(card: CalculatorBuffCard, field: Field, value: Value) {
  setCalculatorFact(draft.value, { ...field, value }, props.actorId);

  for (const choice of props.choices) {
    if (!choice.fields.some(entry => fieldId(entry) === fieldId(field))) continue;
    const met = buffConditionsMet(choice, current.value);
    const isToggle = choice.toggleFact === field.key
      && JSON.stringify(choice.toggleSubject ?? { kind: 'actor', id: choice.ownerId }) === JSON.stringify(field.subject ?? { kind: 'actor', id: choice.ownerId });
    if (isToggle && !choice.triggerSkill && !choice.confirmTrigger && !choice.disabled && (!choice.explicit || !met && (changes.value.get(choice.id) ?? choice.checked))) {
      changes.value.set(choice.id, met);
    } else if (!met && changes.value.get(choice.id) === true) {
      changes.value.delete(choice.id);
    } else if (met && !choice.explicit && !choice.triggerSkill && !choice.confirmTrigger && !choice.disabled && !choice.checked && !changes.value.has(choice.id)) {
      if (card.items.some(item => item.id === choice.id)) changes.value.set(choice.id, true);
    }
  }
}

function setField(card: CalculatorBuffCard, field: Field, event: Event) {
  const raw = (event.target as HTMLInputElement).value;
  const type = field.type;
  const value: Value = raw === '' ? calculatorFactPreset(field, props.actorId)
    : type.kind === 'quantity' ? { ...type, value: Number(raw) / (field.key === 'hpRatio' ? 100 : 1) }
    : type.kind === 'boolean' ? { kind: 'boolean', value: raw === 'true' }
    : { kind: 'enum', value: raw };
  applyFieldValue(card, field, value);
  if (raw === '') (event.target as HTMLInputElement).value = String(fieldValue(field));
}

function setCountField(card: CalculatorBuffCard, field: Field, nextValue: number) {
  if (field.type.kind !== 'quantity') return;
  applyFieldValue(card, field, { ...field.type, value: nextValue });
}

function selectTier(card: CalculatorBuffCard, tier: BuffCardTier) {
  const excludedIds = new Set(card.items.map(item => item.id));
  for (const inactive of tier.inactiveItems) {
    changes.value.set(inactive.id, false);
  }
  for (const active of tier.activeItems) {
    enableCalculatorBuff(active, draft.value, props.intervals, props.actorId);
    changes.value.set(active.id, true);
  }
  for (const setting of tier.facts) {
    setCalculatorFact(draft.value, setting, card.primary.ownerId);
  }
  const tierFactIds = new Set(
    tier.facts.map(setting => fieldId({ key: setting.key, subject: setting.subject ?? { kind: 'actor', id: card.primary.ownerId } })),
  );
  for (const choice of props.choices) {
    if (card.items.some(item => item.id === choice.id)) continue;
    if (!choice.fields.some(entry => tierFactIds.has(fieldId(entry)))) continue;
    if (!buffConditionsMet(choice, current.value) && changes.value.get(choice.id) === true) {
      changes.value.delete(choice.id);
    }
  }
  for (const inactive of tier.inactiveItems) {
    if (!tier.facts.some(fact => fact.key === inactive.toggleFact)) {
      disableCalculatorBuff(inactive, draft.value, props.intervals, props.actorId, props.choices, changes.value, initialCheckedIds, props.hitFacts, excludedIds);
    }
  }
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
  if (checked) {
    if (card.tiers?.length) {
      const targetTier = card.tiers.find(t => t.id === card.defaultTierId) ?? card.tiers[0];
      selectTier(card, targetTier);
      return;
    }
    enableCalculatorBuff(card.primary, draft.value, props.intervals, props.actorId);
    changes.value.set(card.primary.id, true);
    return;
  }

  const excludedIds = new Set(card.items.map(item => item.id));
  for (const item of card.items) {
    changes.value.set(item.id, false);
  }
  for (const item of card.items) {
    disableCalculatorBuff(item, draft.value, props.intervals, props.actorId, props.choices, changes.value, initialCheckedIds, props.hitFacts, excludedIds);
  }
}

function cardNoteWithHints(card: CalculatorBuffCard): string | undefined {
  const parts: string[] = [];
  if (card.note) parts.push(card.note);
  const hp = card.primary.hp;
  if (hp && !hpMatches(hp, calculatorFactValue(current.value, 'hpRatio', card.primary.ownerId, hp.subject)) && !card.checked) {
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
  <WorkbenchDialog title="选择增益" center-title sticky-footer @close="emit('close')">
    <div class="buff-picker">
      <LibraryToolbar v-model="query" search-only label="搜索增益" placeholder="搜索增益名称、别名、来源或效果…" />
      <div v-if="shortcuts.length" class="buff-shortcuts" role="group" aria-label="快捷定位增益来源">
        <button type="button" :aria-pressed="!selectedGroups.length" @click="selectAllGroups">全部</button>
        <button v-for="item in shortcuts" :key="item.id" type="button" :data-group="item.id" :aria-pressed="selectedGroups.includes(item.id)" @click="toggleShortcut(item.id)">
          {{ item.label }} <span class="shortcut-count">{{ item.count }}</span>
        </button>
      </div>
      <section v-for="group in visibleGroups" :key="group.id" :aria-label="group.label" class="buff-group">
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
      <div v-if="!visibleGroups.length" class="empty-state">
        <p class="empty">{{ query ? '没有匹配的增益' : '当前配装与伤害没有可选增益' }}</p>
        <button v-if="selectedGroups.length" type="button" class="ui-action soft" data-size="md" @click="selectAllGroups">查看全部增益</button>
      </div>
    </div>
    <template #footer>
      <div class="buff-actions">
        <span class="buff-footer-count">已启用 {{ activeCount }} 项</span>
        <button type="button" class="ui-action" data-accent="anemo" @click="apply">应用增益</button>
      </div>
    </template>
  </WorkbenchDialog>
</template>

<style scoped>
.buff-picker { display: grid; gap: 10px; }
.buff-shortcuts { display: flex; flex-wrap: wrap; gap: 8px; min-width: 0; }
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
.shortcut-count { font-size: var(--font-body); font-weight: 600; opacity: 0.85; font-variant-numeric: tabular-nums; }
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
.count { color: var(--muted); font-size: 15px; font-variant-numeric: tabular-nums; }
.buff-options {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 310px), 1fr));
  align-items: stretch;
  gap: 12px;
  padding: 4px 0 10px;
}
.empty-state { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
.empty { color: var(--muted); }
.buff-actions {
  display: flex;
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
</style>
