<script setup lang="ts">
import { computed, ref, toRaw, useId } from 'vue';
import type { Value } from '@leyline/schema';
import {
  buffDisplayName,
  buffOriginTone,
  buffScopeInfo,
  buffValueTone,
  calculatorFactPreset,
  calculatorFieldKey,
  derivedTeamFactKeys,
  isBuffCardLocked,
  resolveCalculatorFactMax,
  type BuffCardTier,
  type CalculatorBuffCard,
  type CalculatorBuffGroup,
  type CalculatorFactField,
} from '../../domain/calculator';
import { linkedBuffCards } from '../../domain/analysis/reverse-damage';
import type { ReverseBuffConstraint, ReverseBuffLockState } from '../../domain/analysis/types';
import { buffEnumLabel } from '../../domain/shared/workbench-labels';
import CalculatorChoiceCard from '../calculator/CalculatorChoiceCard.vue';
import LibraryEmptyState from '../library/LibraryEmptyState.vue';
import LibraryToolbar from '../library/LibraryToolbar.vue';
import ChoiceGroup from '../ui/ChoiceGroup.vue';
import GameIcon from '../ui/GameIcon.vue';
import NumberStepper from '../ui/NumberStepper.vue';
import WorkbenchDialog from '../ui/WorkbenchDialog.vue';

const props = defineProps<{
  groups: readonly CalculatorBuffGroup[];
  actorId: string;
  constraints: Readonly<Record<string, ReverseBuffConstraint>>;
}>();

const emit = defineEmits<{
  apply: [constraints: Record<string, ReverseBuffConstraint>];
  close: [];
}>();

type EditableField = CalculatorFactField & { displayLabel: string };
const panelId = useId();
const query = ref('');
const term = computed(() => query.value.trim().toLowerCase());
const selectedGroupIds = ref<string[]>([]);
const stateFilter = ref<'all' | ReverseBuffLockState>('all');
const collapsedGroups = ref(new Set<string>());
const draft = ref<Record<string, ReverseBuffConstraint>>(
  Object.fromEntries(
    Object.entries(toRaw(props.constraints)).map(([k, v]) => {
      const raw = toRaw(v);
      return [k, { ...raw, ...(raw.factOverrides ? { factOverrides: structuredClone(toRaw(raw.factOverrides)) } : {}) }];
    }),
  ),
);

const stateOptions: { value: ReverseBuffLockState; label: string }[] = [
  { value: 'unknown', label: '未知' },
  { value: 'on', label: '生效' },
  { value: 'off', label: '未生效' },
];

function effectiveState(card: CalculatorBuffCard): ReverseBuffLockState {
  const existing = draft.value[card.key];
  return existing ? existing.state : isBuffCardLocked(card) ? 'on' : 'unknown';
}

const allCards = computed(() => props.groups.flatMap(g => g.cards));

function setCardState(card: CalculatorBuffCard, state: ReverseBuffLockState) {
  const next = { ...draft.value };
  for (const target of linkedBuffCards(allCards.value, card)) {
    const targetLocked = isBuffCardLocked(target);
    if (state === 'unknown' && !targetLocked) {
      delete next[target.key];
    } else if (state === 'on' && targetLocked && !next[target.key]?.activeTierId && !next[target.key]?.factOverrides) {
      delete next[target.key];
    } else {
      const prev = next[target.key];
      next[target.key] = {
        cardKey: target.key,
        state,
        ...(state === 'on'
          ? {
            activeTierId: prev?.activeTierId ?? target.defaultTierId ?? target.tiers?.at(-1)?.id,
            ...(prev?.factOverrides ? { factOverrides: prev.factOverrides } : {}),
          }
          : {}),
      };
    }
  }
  draft.value = next;
}

function selectTier(card: CalculatorBuffCard, tier: BuffCardTier) {
  const prev = draft.value[card.key];
  draft.value = {
    ...draft.value,
    [card.key]: { cardKey: card.key, state: 'on', activeTierId: tier.id, ...(prev?.factOverrides ? { factOverrides: prev.factOverrides } : {}) },
  };
}

function activeTierId(card: CalculatorBuffCard): string | undefined {
  return draft.value[card.key]?.activeTierId ?? card.defaultTierId ?? card.tiers?.at(-1)?.id;
}

function editableFieldsForCard(card: CalculatorBuffCard): EditableField[] {
  if (card.fields.length) return card.fields;
  const seen = new Set<string>();
  const out: EditableField[] = [];
  for (const field of card.primary.controls.fields) {
    if (field.fromTrigger) continue;
    if (field.subject?.kind === 'team' && derivedTeamFactKeys.has(field.key)) continue;
    if (card.primary.controls.toggleFact && field.key === card.primary.controls.toggleFact) continue;
    const key = calculatorFieldKey(field);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ...field, displayLabel: field.key === 'hpRatio' ? '生命比例（%）' : (field.label ?? field.key) });
  }
  return out;
}

function readFieldValue(card: CalculatorBuffCard, field: EditableField): string | number | boolean {
  const override = draft.value[card.key]?.factOverrides?.[calculatorFieldKey(field)];
  const raw = override?.value ?? calculatorFactPreset(field, props.actorId).value;
  return field.key === 'hpRatio' ? Number(raw) * 100 : (raw as string | number | boolean);
}

function setFieldValue(card: CalculatorBuffCard, field: EditableField, value: Value) {
  const fieldKey = calculatorFieldKey(field);
  const next = { ...draft.value };
  for (const target of linkedBuffCards(allCards.value, card)) {
    const prev = next[target.key];
    next[target.key] = {
      cardKey: target.key,
      state: 'on',
      ...(prev?.activeTierId ? { activeTierId: prev.activeTierId } : {}),
      factOverrides: { ...(prev?.factOverrides ?? {}), [fieldKey]: value },
    };
  }
  draft.value = next;
}

function onInputField(card: CalculatorBuffCard, field: EditableField, event: Event) {
  const raw = (event.target as HTMLInputElement | HTMLSelectElement).value;
  if (raw === '') return;
  const value: Value = field.type.kind === 'quantity'
    ? { ...field.type, value: Number(raw) / (field.key === 'hpRatio' ? 100 : 1) }
    : field.type.kind === 'boolean'
      ? { kind: 'boolean', value: raw === 'true' }
      : { kind: 'enum', value: raw };
  setFieldValue(card, field, value);
}

function fieldMax(card: CalculatorBuffCard, field: EditableField): number | undefined {
  if (field.key === 'hpRatio') return 100;
  return resolveCalculatorFactMax(card.primary, field);
}

const counts = computed(() => {
  let on = 0;
  let off = 0;
  let unknown = 0;
  for (const g of props.groups) {
    for (const c of g.cards) {
      const st = effectiveState(c);
      if (st === 'on') on++;
      else if (st === 'off') off++;
      else if (c.relevant) unknown++;
    }
  }
  return { on, off, unknown };
});

const visibleGroups = computed(() =>
  props.groups
    .filter(g => !selectedGroupIds.value.length || selectedGroupIds.value.includes(g.id))
    .map(g => ({
      ...g,
      cards: g.cards.filter(c => (stateFilter.value === 'all' || effectiveState(c) === stateFilter.value) && (!term.value || c.searchText.includes(term.value))),
      expanded: !collapsedGroups.value.has(g.id),
    }))
    .filter(g => g.cards.length > 0),
);

const visibleTotal = computed(() => visibleGroups.value.reduce((sum, g) => sum + g.cards.length, 0));

function toggleGroupShortcut(id: string) {
  selectedGroupIds.value = selectedGroupIds.value.includes(id)
    ? selectedGroupIds.value.filter(e => e !== id)
    : [...selectedGroupIds.value, id];
}

function toggleGroupExpanded(id: string) {
  const next = new Set(collapsedGroups.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  collapsedGroups.value = next;
}

function cardValueTone(card: CalculatorBuffCard) {
  return buffValueTone(
    { target: card.primary.target, modifiers: card.items.flatMap(i => i.modifiers), effectParts: card.items.flatMap(i => i.effectParts ?? []) },
    card.relevant,
  );
}
</script>

<template>
  <WorkbenchDialog title="增益约束" center-title sticky-footer @close="emit('close')">
    <template #header-leading>
      <button type="button" class="ui-action soft" data-size="md" @click="draft = {}">全部重置</button>
    </template>

    <div class="reverse-buff-picker">
      <LibraryToolbar v-model="query" hide-sort hide-filter label="搜索增益" placeholder="搜索增益名称、来源或效果…" />

      <div class="buff-shortcuts" role="group" aria-label="筛选增益状态与来源">
        <button type="button" :aria-pressed="!selectedGroupIds.length && stateFilter === 'all'" @click="selectedGroupIds = []; stateFilter = 'all'">全部</button>
        <button type="button" class="state-shortcut" data-state="on" :aria-pressed="stateFilter === 'on'" @click="stateFilter = stateFilter === 'on' ? 'all' : 'on'">生效 <span class="shortcut-count">{{ counts.on }}</span></button>
        <button type="button" class="state-shortcut" data-state="unknown" :aria-pressed="stateFilter === 'unknown'" @click="stateFilter = stateFilter === 'unknown' ? 'all' : 'unknown'">未知 <span class="shortcut-count">{{ counts.unknown }}</span></button>
        <button type="button" class="state-shortcut" data-state="off" :aria-pressed="stateFilter === 'off'" @click="stateFilter = stateFilter === 'off' ? 'all' : 'off'">未生效 <span class="shortcut-count">{{ counts.off }}</span></button>
        <button v-for="group in groups" :key="group.id" type="button" :aria-pressed="selectedGroupIds.includes(group.id)" @click="toggleGroupShortcut(group.id)">{{ group.label }} <span class="shortcut-count">{{ group.cards.length }}</span></button>
      </div>

      <section v-for="group in visibleGroups" :key="group.id" :aria-label="group.label" class="buff-group">
        <h3>
          <button class="group-toggle" type="button" :aria-expanded="group.expanded" :aria-controls="`${panelId}-${group.id}`" @click="toggleGroupExpanded(group.id)">
            <span class="chevron" aria-hidden="true" />
            {{ group.label }} <span class="count">{{ group.cards.length }}</span>
          </button>
        </h3>
        <div v-show="group.expanded" :id="`${panelId}-${group.id}`" class="buff-options">
          <div v-for="card in group.cards" :key="card.key" class="reverse-buff-card" :data-state="effectiveState(card)" :class="{ muted: !card.relevant }">
            <div class="reverse-buff-head">
              <CalculatorChoiceCard
                :name="card.primary.name"
                :alias="card.primary.alias"
                :code="card.primary.code"
                :origin-tag="card.primary.originTag"
                :origin-tone="card.relevant ? buffOriginTone(card.primary) : 'neutral'"
                :portrait-tone="card.relevant ? buffOriginTone(card.primary) : 'neutral'"
                :source="card.primary.source"
                :scope-tag="buffScopeInfo(card.primary.recipientScope ?? 'owner')?.label"
                :scope-tone="card.relevant ? buffScopeInfo(card.primary.recipientScope ?? 'owner')?.tone : 'neutral'"
                :note="card.note"
                :note-tone="card.relevant ? cardValueTone(card) : 'neutral'"
                :value="card.valueText"
                :value-tone="cardValueTone(card)"
                :muted="!card.relevant"
              >
                <template #icon>
                  <GameIcon :kind="card.primary.icon.kind" :id="card.primary.icon.id" :monochrome="card.primary.icon.kind === 'constellations' || card.primary.icon.kind === 'buffs'" :size="card.primary.icon.kind === 'elements' ? 28 : 38">
                    <template #fallback><GameIcon kind="stats" id="elementalMastery" :size="30" /></template>
                  </GameIcon>
                </template>
              </CalculatorChoiceCard>
            </div>
            <div class="reverse-buff-footer">
              <ChoiceGroup
                joined
                small
                :tone="effectiveState(card) === 'on' ? 'anemo' : effectiveState(card) === 'off' ? 'electro' : 'hydro'"
                :label="`${buffDisplayName(card.primary)}状态`"
                :model-value="effectiveState(card)"
                :options="stateOptions"
                @update:model-value="setCardState(card, $event as ReverseBuffLockState)"
              />
              <div v-if="effectiveState(card) === 'on' && (card.tiers?.length || editableFieldsForCard(card).length)" class="reverse-buff-controls">
                <div v-if="card.tiers?.length" class="buff-tiers" role="group" aria-label="生效档位">
                  <button v-for="tier in card.tiers" :key="tier.id" type="button" class="buff-tier-btn" :aria-pressed="activeTierId(card) === tier.id" @click="selectTier(card, tier)">{{ tier.label }}</button>
                </div>
                <div v-if="editableFieldsForCard(card).length" class="buff-fields">
                  <template v-for="field in editableFieldsForCard(card)" :key="calculatorFieldKey(field)">
                    <div v-if="field.type.kind === 'quantity' && field.type.unit === 'count'" class="buff-field">
                      <label :for="`${panelId}-${card.key}-${field.key}`">{{ field.displayLabel }}</label>
                      <NumberStepper :input-id="`${panelId}-${card.key}-${field.key}`" :label="field.displayLabel" :model-value="Number(readFieldValue(card, field)) || 0" :minimum="0" :maximum="fieldMax(card, field)" @update:model-value="field.type.kind === 'quantity' && setFieldValue(card, field, { ...field.type, value: $event })" />
                    </div>
                    <label v-else class="buff-field">
                      <span>{{ field.displayLabel }}</span>
                      <select v-if="field.type.kind !== 'quantity'" :value="String(readFieldValue(card, field))" @change="onInputField(card, field, $event)">
                        <template v-if="field.type.kind === 'boolean'"><option value="true">是</option><option value="false">否</option></template>
                        <template v-else><option v-for="val in field.type.values" :key="val" :value="val">{{ buffEnumLabel(val) }}</option></template>
                      </select>
                      <input v-else type="number" min="0" :max="fieldMax(card, field)" step="any" :value="readFieldValue(card, field)" @change="onInputField(card, field, $event)">
                    </label>
                  </template>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      <LibraryEmptyState v-if="!visibleTotal" title="当前队伍暂无可选增益" filtered-title="没有匹配的增益" :filtered="Boolean(term) || selectedGroupIds.length > 0 || stateFilter !== 'all'" @clear="query = ''; selectedGroupIds = []; stateFilter = 'all'" />
    </div>

    <template #footer>
      <div class="buff-actions">
        <span class="buff-footer-count">生效 {{ counts.on }} 项 未知 {{ counts.unknown }} 项 排除 {{ counts.off }} 项</span>
        <button type="button" class="ui-action" data-accent="anemo" @click="emit('apply', draft)">应用约束</button>
      </div>
    </template>
  </WorkbenchDialog>
</template>

<style scoped>
.reverse-buff-picker { display: grid; gap: 10px; }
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
.buff-shortcuts button.state-shortcut[data-state='unknown'][aria-pressed=true] {
  color: var(--element-hydro-deep);
  background: var(--element-hydro-light);
  border-color: var(--element-hydro-primary);
}
.buff-shortcuts button.state-shortcut[data-state='off'][aria-pressed=true] {
  color: var(--element-pyro-deep);
  background: var(--element-pyro-light);
  border-color: var(--element-pyro-primary);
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
.reverse-buff-card {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  min-width: 0;
  border: 1px solid var(--line);
  border-top: 3px solid var(--line);
  border-radius: 10px;
  background: var(--surface-raised);
  overflow: hidden;
}
.reverse-buff-card[data-state='on'] { border-top-color: var(--element-anemo-primary); }
.reverse-buff-card[data-state='off'] { border-top-color: var(--element-pyro-primary); opacity: 0.78; }
.reverse-buff-card[data-state='unknown'] { border-top-color: var(--element-hydro-primary); }
.reverse-buff-card.muted { background: color-mix(in srgb, var(--neutral-canvas) 72%, var(--surface-raised)); }
.reverse-buff-head { padding: 12px; }
.reverse-buff-footer {
  display: grid;
  gap: 8px;
  padding: 8px 12px 10px;
  border-top: 1px solid color-mix(in srgb, var(--line) 85%, transparent);
  background: color-mix(in srgb, var(--surface) 75%, var(--surface-raised));
}
.reverse-buff-controls { display: grid; gap: 8px; }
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
  background: var(--element-anemo-deep);
  border-color: var(--element-anemo-deep);
  color: #fff;
}
.buff-fields {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 160px), 1fr));
  gap: 8px;
}
.buff-field {
  display: grid;
  align-content: start;
  gap: 4px;
  min-width: 0;
  font-size: var(--font-body);
  color: var(--ink);
}
.buff-field :is(input, select) {
  width: 100%;
  min-width: 0;
  height: var(--control-height-md);
  font-size: var(--font-body);
}
.buff-field :deep(.number-stepper) {
  --control-height: var(--control-height-md);
  --control-font-size: var(--font-body);
  --control-font-weight: 700;
  width: 100%;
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
</style>
