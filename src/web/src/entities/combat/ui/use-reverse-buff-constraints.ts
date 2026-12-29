import {
  calculatorFactPreset,
  calculatorFieldKey,
} from '@leyline/engine';
import { computed, ref } from 'vue';
import type { Value } from '@leyline/schema';
import {
  filterEditableBuffFields,
  formatCompactFactLabel,
  isBuffCardLocked,
  isRatioBuffFact,
  type BuffCardTier,
  type CalculatorBuffCard,
  type CalculatorBuffGroup,
} from '..';
import { unwrapReactivePlain } from '../../../shared/lib/clone-reactive';

export type BuffLockState = 'unknown' | 'on' | 'off';
export type BuffReverseStateFilter = 'all' | BuffLockState;

export interface BuffConstraint {
  cardKey: string;
  state: BuffLockState;
  activeTierId?: string;
  factOverrides?: Record<string, Value>;
}

type BuffPickerField = CalculatorBuffCard['fields'][number];

export const BUFF_LOCK_STATE_OPTIONS: { value: BuffLockState; label: string }[] = [
  { value: 'unknown', label: '未知' },
  { value: 'on', label: '生效' },
  { value: 'off', label: '未生效' },
];

export const BUFF_REVERSE_FILTER_OPTIONS: { value: BuffReverseStateFilter; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'on', label: '生效' },
  { value: 'unknown', label: '未知' },
  { value: 'off', label: '未生效' },
];

interface ReverseBuffConstraintsInput {
  groups: readonly CalculatorBuffGroup[];
  actorId: string;
  constraints: Readonly<Record<string, BuffConstraint>>;
  linkedCards?: (allCards: readonly CalculatorBuffCard[], card: CalculatorBuffCard) => CalculatorBuffCard[];
}

function cloneConstraints(source: Readonly<Record<string, BuffConstraint>>): Record<string, BuffConstraint> {
  return unwrapReactivePlain(source) as Record<string, BuffConstraint>;
}

/** Return editable fact fields for a buff card in reverse mode, including cards that start unchecked. */
function editableReverseFields(card: CalculatorBuffCard): BuffPickerField[] {
  if (card.fields.length) return card.fields;
  const stripPrefixes = [card.primary.source, '本击', '队伍'];
  return filterEditableBuffFields(card.primary.controls.fields, [card.primary]).map(field => {
    const isRatio = isRatioBuffFact(field.key, field.type, field.label);
    const formatted = formatCompactFactLabel({
      key: field.key,
      metaLabel: field.label,
      stripPrefixes,
      isRatio,
    });
    return {
      ...field,
      label: field.label ?? field.key,
      displayLabel: formatted.label,
      ...(formatted.tooltip ? { displayTooltip: formatted.tooltip } : {}),
    };
  });
}

/** Reverse-mode buff constraint draft, memoized editable fields, counts, and linked-card mutations. */
export function useReverseBuffConstraints(getInput: () => ReverseBuffConstraintsInput | undefined) {
  const initial = getInput();
  const reverseDraft = ref<Record<string, BuffConstraint>>(
    initial ? cloneConstraints(initial.constraints) : {},
  );

  const reverseGroups = computed(() => getInput()?.groups ?? []);
  const allReverseCards = computed(() => reverseGroups.value.flatMap(group => group.cards));
  const reverseFieldsByCardKey = computed(() => {
    const map = new Map<string, BuffPickerField[]>();
    for (const card of allReverseCards.value) {
      map.set(card.key, editableReverseFields(card));
    }
    return map;
  });

  function reverseEffectiveState(card: CalculatorBuffCard): BuffLockState {
    const existing = reverseDraft.value[card.key];
    return existing ? existing.state : isBuffCardLocked(card) ? 'on' : 'unknown';
  }

  const reverseCounts = computed(() => {
    let on = 0;
    let off = 0;
    let unknown = 0;
    for (const group of reverseGroups.value) {
      for (const card of group.cards) {
        const state = reverseEffectiveState(card);
        if (state === 'on') on++;
        else if (state === 'off') off++;
        else if (card.relevant) unknown++;
      }
    }
    return { on, off, unknown };
  });

  function resolveLinkedReverseCards(card: CalculatorBuffCard): CalculatorBuffCard[] {
    const input = getInput();
    return input?.linkedCards ? input.linkedCards(allReverseCards.value, card) : [card];
  }

  function resetReverseDraft() {
    reverseDraft.value = {};
  }

  function setReverseCardState(card: CalculatorBuffCard, state: BuffLockState) {
    const next = { ...reverseDraft.value };
    for (const target of resolveLinkedReverseCards(card)) {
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
    reverseDraft.value = next;
  }

  function selectReverseTier(card: CalculatorBuffCard, tier: BuffCardTier) {
    const prev = reverseDraft.value[card.key];
    reverseDraft.value = {
      ...reverseDraft.value,
      [card.key]: {
        cardKey: card.key,
        state: 'on',
        activeTierId: tier.id,
        ...(prev?.factOverrides ? { factOverrides: prev.factOverrides } : {}),
      },
    };
  }

  function reverseActiveTierId(card: CalculatorBuffCard): string | undefined {
    return reverseDraft.value[card.key]?.activeTierId ?? card.defaultTierId ?? card.tiers?.at(-1)?.id;
  }

  function readReverseFieldValue(card: CalculatorBuffCard, field: BuffPickerField): string | number | boolean {
    const actorId = getInput()?.actorId ?? '';
    const override = reverseDraft.value[card.key]?.factOverrides?.[calculatorFieldKey(field)];
    const raw = override?.value ?? calculatorFactPreset(field, actorId).value;
    const isRatio = isRatioBuffFact(field.key, field.type, field.displayLabel);
    return isRatio ? Number((Number(raw) * 100).toFixed(2)) : (raw as string | number | boolean);
  }

  function setReverseFieldValue(card: CalculatorBuffCard, field: BuffPickerField, value: Value) {
    const fieldKey = calculatorFieldKey(field);
    const next = { ...reverseDraft.value };
    for (const target of resolveLinkedReverseCards(card)) {
      const prev = next[target.key];
      next[target.key] = {
        cardKey: target.key,
        state: 'on',
        ...(prev?.activeTierId ? { activeTierId: prev.activeTierId } : {}),
        factOverrides: { ...(prev?.factOverrides ?? {}), [fieldKey]: value },
      };
    }
    reverseDraft.value = next;
  }

  function setReverseInputField(card: CalculatorBuffCard, field: BuffPickerField, event: Event) {
    const raw = (event.target as HTMLInputElement | HTMLSelectElement).value;
    if (raw === '') return;
    const isRatio = isRatioBuffFact(field.key, field.type, field.displayLabel);
    const value: Value = field.type.kind === 'quantity'
      ? { ...field.type, value: Number(raw) / (isRatio ? 100 : 1) }
      : field.type.kind === 'boolean'
        ? { kind: 'boolean', value: raw === 'true' }
        : { kind: 'enum', value: raw };
    setReverseFieldValue(card, field, value);
  }

  function setReverseCountField(card: CalculatorBuffCard, field: BuffPickerField, nextValue: number) {
    if (field.type.kind === 'quantity') {
      setReverseFieldValue(card, field, { ...field.type, value: nextValue });
    }
  }

  return {
    reverseGroups,
    reverseDraft,
    reverseFieldsByCardKey,
    reverseCounts,
    reverseEffectiveState,
    reverseActiveTierId,
    resetReverseDraft,
    setReverseCardState,
    selectReverseTier,
    readReverseFieldValue,
    setReverseInputField,
    setReverseCountField,
  };
}
