<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue';
import type { AttributePanel, CombatConditions, DamageRequest, DamageResult, FactSubject, Value } from '@leyline/schema';
import {
  buffConditionsMet,
  buffFieldDraftValue,
  buildCalculatorBuffCards,
  disableCalculatorBuff,
  enableCalculatorBuff,
  resolveBuffSelection,
  type BuffCardTier,
  type CalculatorBuff,
  type CalculatorBuffCard,
} from '../domain/calculator/buffs';
import {
  calculatorFactPreset,
  calculatorFactValue,
  hpMatches,
  setCalculatorFact,
  withCurrentConditions,
  type CalculatorFactField,
  type CalculatorFactSetting,
} from '../domain/calculator/conditions';
import {
  buffOriginTone,
  buffScopeInfo,
  buffValueTone,
} from '../domain/calculator/tones';
import CalculatorChoiceCard from './CalculatorChoiceCard.vue';
import GameIcon from './GameIcon.vue';
import LibraryToolbar from './LibraryToolbar.vue';
import NumberStepper from './NumberStepper.vue';
import WorkbenchDialog from './WorkbenchDialog.vue';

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

const enumLabels: Record<string, string> = {
  none: '无',
  left: '左手',
  right: '右手',
  'stellar-conduct': '星超导',
  'stellar-swirl': '星扩散',
  burning: '燃烧',
  burgeon: '烈绽放',
  other: '其他',
  'world-or-room': '大世界或普通室内',
  domain: '秘境',
  'trounce-domain': '征讨领域',
  'spiral-abyss': '深境螺旋',
  'other-scene': '其他场景',
  'other-movement': '其他移动状态',
  gliding: '滑翔',
  'underwater-sprint': '水下冲刺',
};

const factMaximums: Record<string, number> = {
  'vesna.disciplineStacks': 6,
  'world.timeMinutes': 1439,
};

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

function fieldValue(field: Field) {
  const preset = calculatorFactPreset(field, props.actorId).value;
  const val = buffFieldDraftValue(field, current.value, props.choices, props.actorId, preset);
  if (val == null || val === '') return field.key === 'hpRatio' ? Number(preset) * 100 : preset;
  return val;
}

function isCountField(field: Field) {
  return field.type.kind === 'quantity' && field.type.unit === 'count';
}

function fieldMax(card: CalculatorBuffCard, field: Field): number | undefined {
  if (field.key === 'hpRatio') return 100;
  if (card.primary.stacks?.key === field.key) return card.primary.stacks.max;
  const scopedMax = card.primary.fieldMaxes?.[fieldId(field)];
  if (scopedMax !== undefined) return scopedMax;
  return factMaximums[field.key];
}

function fieldInputId(card: CalculatorBuffCard, field: Field) {
  return `${panelId}-field-${card.key}-${fieldId(field)}`;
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

function cardScope(card: CalculatorBuffCard) {
  return buffScopeInfo(card.recipientScope);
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

function checkboxLabel(card: CalculatorBuffCard): string {
  return [card.source, card.title, card.valueText].filter(Boolean).join(' / ');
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
          <div v-for="card in group.cards" :key="card.key" class="buff-entry" data-card-action="select" :class="{ chosen: card.checked, muted: !card.relevant }">
            <label class="card-action-trigger">
              <CalculatorChoiceCard
                :name="card.primary.name"
                :alias="card.primary.alias"
                :code="card.primary.code"
                :origin-tag="card.originTag"
                :origin-tone="card.relevant ? buffOriginTone(card.primary) : 'neutral'"
                :portrait-tone="card.relevant ? buffOriginTone(card.primary) : 'neutral'"
                :source="card.source"
                :scope-tag="cardScope(card)?.label"
                :scope-tone="card.relevant ? cardScope(card)?.tone : 'neutral'"
                :note="cardNoteWithHints(card)"
                :note-tone="card.relevant ? buffValueTone(card.primary, true) : 'neutral'"
                :value="card.valueText"
                :value-tone="buffValueTone(card.primary, card.relevant)"
                :muted="!card.relevant"
              >
                <template #icon>
                  <GameIcon
                    :kind="card.primary.icon.kind"
                    :id="card.primary.icon.id"
                    :monochrome="card.primary.icon.kind === 'constellations' || card.primary.icon.kind === 'buffs'"
                    :size="card.primary.icon.kind === 'elements' ? 28 : 38"
                  >
                    <template #fallback><GameIcon kind="stats" id="elementalMastery" :size="30" /></template>
                  </GameIcon>
                </template>
              </CalculatorChoiceCard>
              <button
                v-if="card.locked"
                type="button"
                class="buff-lock-icon"
                :class="{ 'is-unlocked': isUnlocked(card) }"
                :aria-label="isUnlocked(card) ? `${checkboxLabel(card)}：已解锁，再次点击取消生效` : `${checkboxLabel(card)}：固有生效，点击解锁`"
                :title="isUnlocked(card) ? '已解锁，再次点击取消生效' : '固有生效，点击解锁'"
                @click="handleLockClick(card)"
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <rect x="5" y="11" width="14" height="10" rx="2" />
                  <path v-if="isUnlocked(card)" d="M8 11V7a4 4 0 0 1 7.6-1.7" />
                  <path v-else d="M8 11V7a4 4 0 0 1 8 0v4" />
                </svg>
              </button>
              <input
                v-else
                type="checkbox"
                class="buff-check-input"
                :aria-label="checkboxLabel(card)"
                :checked="card.checked"
                @change="toggleCard(card, ($event.target as HTMLInputElement).checked)"
              >
            </label>
            <div v-if="card.checked && (card.tiers?.length || card.fields.length || card.autoReadouts?.length)" class="buff-controls">
              <div v-if="card.tiers?.length" class="buff-tiers" role="group" aria-label="生效档位">
                <button
                  v-for="tier in card.tiers"
                  :key="tier.id"
                  type="button"
                  class="buff-tier-btn"
                  :aria-pressed="card.activeTierId === tier.id"
                  @click="selectTier(card, tier)"
                >{{ tier.label }}</button>
              </div>
              <div v-if="card.autoReadouts?.length" class="buff-auto-readouts">
                <div v-for="item in card.autoReadouts" :key="item.label" class="buff-auto-readout">
                  <span class="auto-label">{{ item.label }}</span>
                  <strong class="auto-val">{{ item.value }}</strong>
                </div>
              </div>
              <div v-if="card.fields.length" class="buff-fields">
                <template v-for="field in card.fields" :key="fieldId(field)">
                  <div v-if="isCountField(field)" class="buff-field">
                    <label :for="fieldInputId(card, field)">{{ field.displayLabel }}</label>
                    <NumberStepper
                      :input-id="fieldInputId(card, field)"
                      :label="field.displayLabel"
                      :model-value="Number(fieldValue(field)) || 0"
                      :minimum="0"
                      :maximum="fieldMax(card, field)"
                      @update:model-value="setCountField(card, field, $event)"
                    />
                  </div>
                  <label v-else class="buff-field">
                    <span>{{ field.displayLabel }}</span>
                    <select v-if="field.type.kind !== 'quantity'" :value="String(fieldValue(field))" @change="setField(card, field, $event)">
                      <template v-if="field.type.kind === 'boolean'"><option value="true">是</option><option value="false">否</option></template>
                      <template v-else><option v-for="value in field.type.values" :key="value" :value="value">{{ enumLabels[value] ?? value }}</option></template>
                    </select>
                    <input
                      v-else
                      type="number"
                      min="0"
                      :max="fieldMax(card, field)"
                      step="any"
                      :value="fieldValue(field)"
                      @input="($event.target as HTMLInputElement).value && setField(card, field, $event)"
                      @change="setField(card, field, $event)"
                    >
                  </label>
                </template>
              </div>
            </div>
          </div>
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
.buff-entry {
  display: flex;
  flex-direction: column;
  min-width: 0;
  height: 100%;
  background: var(--surface-raised);
}
.buff-entry.muted {
  background: color-mix(in srgb, var(--neutral-canvas) 72%, var(--surface-raised));
  --card-rest-edge: color-mix(in srgb, var(--line) 75%, transparent);
}
.buff-entry.chosen {
  --card-rest-edge: var(--element-hydro-primary);
}
.buff-entry .card-action-trigger {
  flex: 1 0 auto;
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: start;
  gap: 10px;
  padding: 12px;
  cursor: pointer;
}
button.buff-lock-icon {
  flex: none;
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  min-height: 20px;
  margin-top: 2px;
  padding: 0;
  border: 1px solid color-mix(in srgb, var(--element-geo-primary) 42%, var(--line));
  border-radius: 6px;
  background: color-mix(in srgb, var(--element-geo-light) 55%, var(--surface-raised));
  color: var(--element-geo-deep);
  cursor: pointer;
}
.buff-entry.muted button.buff-lock-icon {
  border-color: var(--line);
  background: var(--neutral-canvas);
  color: var(--muted);
}
button.buff-lock-icon.is-unlocked {
  border-color: var(--element-hydro-deep);
  background: var(--element-hydro-light);
  color: var(--element-hydro-deep);
}
button.buff-lock-icon svg {
  width: 13px;
  height: 13px;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.buff-check-input {
  appearance: none;
  -webkit-appearance: none;
  flex: none;
  width: 20px;
  height: 20px;
  min-height: 20px;
  margin-top: 2px;
  padding: 0;
  border: 1.5px solid var(--muted);
  border-radius: 6px;
  background: var(--surface-raised);
  cursor: pointer;
  display: grid;
  place-items: center;
}
.buff-check-input:checked {
  border-color: var(--element-hydro-deep);
  background: var(--element-hydro-deep);
}
.buff-check-input:checked::after {
  content: '';
  width: 5px;
  height: 9px;
  border: solid #fff;
  border-width: 0 2px 2px 0;
  transform: rotate(42deg) translate(-1px, -1px);
}
.buff-controls {
  display: grid;
  gap: 8px;
  padding: 10px 12px 12px;
  border-top: 1px solid color-mix(in srgb, var(--line) 85%, transparent);
  background: color-mix(in srgb, var(--surface-raised) 82%, transparent);
  border-radius: 0 0 9px 9px;
}
.buff-tiers {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.buff-tier-btn {
  height: var(--control-height-md);
  min-height: var(--control-height-md);
  padding: 0 10px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface-raised);
  color: var(--muted);
  font-size: var(--font-body);
  font-weight: 700;
}
.buff-tier-btn[aria-pressed=true] {
  background: var(--element-hydro-deep);
  border-color: var(--element-hydro-deep);
  color: #fff;
}
.buff-auto-readouts {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.buff-auto-readout {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: var(--control-height-md);
  padding: 2px 10px;
  border: 1px solid color-mix(in srgb, var(--line) 85%, transparent);
  border-radius: var(--control-radius);
  background: var(--neutral-canvas);
  font-size: var(--font-body);
  line-height: 1.3;
}
.buff-auto-readout .auto-label {
  color: var(--muted);
}
.buff-auto-readout .auto-val {
  color: var(--ink);
  font-variant-numeric: tabular-nums;
}
.buff-fields {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 190px), 1fr));
  gap: 8px;
}
.buff-fields .buff-field {
  display: grid;
  align-content: start;
  gap: 4px;
  min-width: 0;
  font-size: var(--font-body);
  color: var(--ink);
}
.buff-fields .buff-field > label {
  display: block;
  font-size: var(--font-body);
  color: var(--ink);
}
.buff-fields :is(input, select) {
  width: 100%;
  min-width: 0;
  height: var(--control-height-md);
  min-height: var(--control-height-md);
  font-size: var(--font-body);
}
.buff-fields :deep(.number-stepper) {
  --control-height: var(--control-height-md);
  --control-font-size: var(--font-body);
  --control-font-weight: 700;
  width: 100%;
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
