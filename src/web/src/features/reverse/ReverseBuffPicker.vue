<script setup lang="ts">
import {
  calculatorFactPreset,
  calculatorFieldKey,
  derivedTeamFactKeys,
  resolveCalculatorFactMax,
  type CalculatorFactField,
} from '@leyline/engine';
import { computed, ref, toRaw } from 'vue';
import type { Value } from '@leyline/schema';
import {
  buffDisplayName,
  buffOriginTone,
  buffScopeInfo,
  buffValueTone,
  isBuffCardLocked,
  type BuffCardTier,
  type CalculatorBuffCard,
  type CalculatorBuffGroup,
} from '../../domain/calculator';
import { linkedBuffCards } from './reverse-damage';
import type { ReverseBuffConstraint, ReverseBuffLockState } from '../../domain/analysis/types';
import { buffEnumLabel } from '../../domain/shared/workbench-labels';
import { unwrapReactivePlain } from '../../composables/ui/clone-reactive';
import '../../styles/domain-calculator.css';
import CalculatorChoiceCard from '../../components/calculator/CalculatorChoiceCard.vue';
import ChoiceGroup from '../../components/ui/ChoiceGroup.vue';
import GameIcon from '../../components/ui/GameIcon.vue';
import GroupedPickerDialog from '../../components/ui/GroupedPickerDialog.vue';
import NumberStepper from '../../components/ui/NumberStepper.vue';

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
const query = ref('');
const term = computed(() => query.value.trim().toLowerCase());
const selectedGroupIds = ref<string[]>([]);
const stateFilter = ref<'all' | ReverseBuffLockState>('all');
const draft = ref<Record<string, ReverseBuffConstraint>>(
  Object.fromEntries(
    Object.entries(toRaw(props.constraints)).map(([key, value]) => {
      const raw = toRaw(value);
      return [key, {
        ...raw,
        ...(raw.factOverrides ? { factOverrides: unwrapReactivePlain(raw.factOverrides) } : {}),
      }];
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
    [card.key]: {
      cardKey: card.key,
      state: 'on',
      activeTierId: tier.id,
      ...(prev?.factOverrides ? { factOverrides: prev.factOverrides } : {}),
    },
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
  for (const group of props.groups) {
    for (const card of group.cards) {
      const state = effectiveState(card);
      if (state === 'on') on++;
      else if (state === 'off') off++;
      else if (card.relevant) unknown++;
    }
  }
  return { on, off, unknown };
});

const visibleGroups = computed(() =>
  props.groups
    .filter(g => !selectedGroupIds.value.length || selectedGroupIds.value.includes(g.id))
    .map(g => {
      const items = g.cards.filter(c =>
        (stateFilter.value === 'all' || effectiveState(c) === stateFilter.value)
        && (!term.value || c.searchText.includes(term.value)),
      );
      return { id: g.id, label: g.label, items, count: items.length };
    })
    .filter(g => g.items.length > 0),
);

function toggleGroupShortcut(id: string) {
  selectedGroupIds.value = selectedGroupIds.value.includes(id)
    ? selectedGroupIds.value.filter(entry => entry !== id)
    : [...selectedGroupIds.value, id];
}

function clearFilters() {
  selectedGroupIds.value = [];
  stateFilter.value = 'all';
}

function cardValueTone(card: CalculatorBuffCard) {
  return buffValueTone(
    {
      target: card.primary.target,
      modifiers: card.items.flatMap(i => i.modifiers),
      effectParts: card.items.flatMap(i => i.effectParts ?? []),
    },
    card.relevant,
  );
}
</script>

<template>
  <GroupedPickerDialog
    v-model:search="query"
    title="增益约束"
    sticky-footer
    root-class="an-reverse-buff-picker"
    shortcuts-class="buff-shortcuts"
    shortcuts-label="筛选增益状态与来源"
    group-class="buff-group"
    grid-class="buff-options"
    search-label="搜索增益"
    search-placeholder="搜索增益名称、来源或效果…"
    :groups="visibleGroups"
    empty-title="当前队伍暂无可选增益"
    empty-filtered-title="没有匹配的增益"
    :has-active-filter="Boolean(term) || selectedGroupIds.length > 0 || stateFilter !== 'all'"
    @clear-empty="clearFilters"
    @close="emit('close')"
  >
    <template #header-leading>
      <button type="button" class="ui-action soft" data-size="md" @click="draft = {}">全部重置</button>
    </template>

    <template #shortcuts>
      <button
        type="button"
        :aria-pressed="!selectedGroupIds.length && stateFilter === 'all'"
        @click="clearFilters"
      >全部</button>
      <button
        type="button"
        class="state-shortcut"
        data-state="on"
        :aria-pressed="stateFilter === 'on'"
        @click="stateFilter = stateFilter === 'on' ? 'all' : 'on'"
      >生效 <span class="shortcut-count">{{ counts.on }}</span></button>
      <button
        type="button"
        class="state-shortcut"
        data-state="unknown"
        data-tone="hydro"
        :aria-pressed="stateFilter === 'unknown'"
        @click="stateFilter = stateFilter === 'unknown' ? 'all' : 'unknown'"
      >未知 <span class="shortcut-count">{{ counts.unknown }}</span></button>
      <button
        type="button"
        class="state-shortcut"
        data-state="off"
        data-tone="pyro"
        :aria-pressed="stateFilter === 'off'"
        @click="stateFilter = stateFilter === 'off' ? 'all' : 'off'"
      >未生效 <span class="shortcut-count">{{ counts.off }}</span></button>
      <button
        v-for="group in groups"
        :key="group.id"
        type="button"
        :aria-pressed="selectedGroupIds.includes(group.id)"
        @click="toggleGroupShortcut(group.id)"
      >{{ group.label }} <span class="shortcut-count">{{ group.cards.length }}</span></button>
    </template>

    <template #group-body="{ group, panelId }">
      <div
        v-for="card in group.items"
        :key="card.key"
        class="reverse-buff-card"
        :data-state="effectiveState(card)"
        :class="{ muted: !card.relevant }"
      >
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
          <div
            v-if="effectiveState(card) === 'on' && (card.tiers?.length || editableFieldsForCard(card).length)"
            class="reverse-buff-controls"
          >
            <div v-if="card.tiers?.length" class="buff-tiers" role="group" aria-label="生效档位">
              <button
                v-for="tier in card.tiers"
                :key="tier.id"
                type="button"
                class="buff-tier-btn"
                :aria-pressed="activeTierId(card) === tier.id"
                @click="selectTier(card, tier)"
              >{{ tier.label }}</button>
            </div>
            <div v-if="editableFieldsForCard(card).length" class="buff-fields">
              <template v-for="field in editableFieldsForCard(card)" :key="calculatorFieldKey(field)">
                <div v-if="field.type.kind === 'quantity' && field.type.unit === 'count'" class="buff-field">
                  <label :for="`${panelId}-${card.key}-${field.key}`">{{ field.displayLabel }}</label>
                  <NumberStepper
                    :input-id="`${panelId}-${card.key}-${field.key}`"
                    :label="field.displayLabel"
                    :model-value="Number(readFieldValue(card, field)) || 0"
                    :minimum="0"
                    :maximum="fieldMax(card, field)"
                    @update:model-value="field.type.kind === 'quantity' && setFieldValue(card, field, { ...field.type, value: $event })"
                  />
                </div>
                <label v-else class="buff-field">
                  <span>{{ field.displayLabel }}</span>
                  <select
                    v-if="field.type.kind !== 'quantity'"
                    :value="String(readFieldValue(card, field))"
                    @change="onInputField(card, field, $event)"
                  >
                    <template v-if="field.type.kind === 'boolean'">
                      <option value="true">是</option>
                      <option value="false">否</option>
                    </template>
                    <template v-else>
                      <option v-for="val in field.type.values" :key="val" :value="val">{{ buffEnumLabel(val) }}</option>
                    </template>
                  </select>
                  <input
                    v-else
                    type="number"
                    min="0"
                    :max="fieldMax(card, field)"
                    step="any"
                    :value="readFieldValue(card, field)"
                    @change="onInputField(card, field, $event)"
                  >
                </label>
              </template>
            </div>
          </div>
        </div>
      </div>
    </template>

    <template #footer>
      <div class="ui-picker-footer an-reverse-buff-footer">
        <span class="ui-picker-footer-count buff-footer-count">
          生效 {{ counts.on }} 项 未知 {{ counts.unknown }} 项 排除 {{ counts.off }} 项
        </span>
        <button type="button" class="ui-action" data-accent="anemo" @click="emit('apply', draft)">应用约束</button>
      </div>
    </template>
  </GroupedPickerDialog>
</template>
