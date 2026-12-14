import type { AttributePanel, CombatConditions, DamageRequest, DamageResult, FactSubject, Value } from '@leyline/schema';
import { calculatorFactValue, derivedTeamFactKeys, setCalculatorFact, withCurrentConditions, type CalculatorFactField, type CalculatorFactSetting } from '../hits';
import { stripRichText } from '../../shared/rich-text';
import { resolveAutoValue } from './card-auto-scale';
import {
  buildAdditiveCountTiers,
  buildExclusiveCountTiers,
  cleanCardFieldLabel,
  compactTierValue,
  detectTierCountReq,
  isFieldControlledByToggle,
  subjectKey,
  type BuffCardTier,
  type BuffFieldWithLabel,
} from './card-tiers';
import { buffConditionsMet, calculatorBuffChecked, calculatorFieldKey, disableCalculatorBuff, enableCalculatorBuff } from './controls';
import { buffDisplayName } from './labels';
import type { BuffRecipientScope, CalculatorBuff } from './types';

export type { BuffCardTier, BuffFieldWithLabel };

export interface CalculatorBuffCard {
  key: string;
  primary: CalculatorBuff;
  items: CalculatorBuff[];
  relevant: boolean;
  checked: boolean;
  inherent: boolean;
  locked: boolean;
  disabled: boolean;
  title: string;
  source: string;
  originTag?: string;
  recipientScope: BuffRecipientScope;
  note?: string;
  valueText: string;
  tiers?: BuffCardTier[];
  activeTierId?: string;
  defaultTierId?: string;
  autoReadouts?: { label: string; value: string }[];
  fields: (CalculatorFactField & { label: string; displayLabel: string })[];
  searchText: string;
}

export interface CalculatorBuffGroup {
  id: string;
  label: string;
  defaultExpanded: boolean;
  cards: CalculatorBuffCard[];
}

const fieldId = calculatorFieldKey;

function makeCardSearchText(card: Omit<CalculatorBuffCard, 'searchText'>): string {
  return [
    card.title,
    card.primary.name,
    card.primary.alias,
    card.primary.code,
    card.source,
    card.originTag,
    card.note ? stripRichText(card.note) : '',
    card.valueText,
    ...(card.tiers?.flatMap(t => [t.label, t.summary]) ?? []),
  ].filter(Boolean).join(' ').toLowerCase();
}

/**
 * Group, merge tiered equipment/set effects into single cards, filter redundant boolean toggles,
 * and partition cards into source groups (relevant first, non-relevant dimmed at the end).
 */
export function buildCalculatorBuffCards(options: {
  choices: readonly CalculatorBuff[];
  current: DamageRequest;
  changes: ReadonlyMap<string, boolean>;
  fields: readonly BuffFieldWithLabel[];
  hitOwnerId: string;
  actorNames: ReadonlyMap<string, string>;
  initialOrder?: ReadonlyMap<string, number>;
  realResult?: DamageResult;
  actorPanels?: ReadonlyMap<string, AttributePanel>;
  readonly?: boolean;
}): CalculatorBuffGroup[] {
  const { choices, current, changes, fields, hitOwnerId, actorNames, initialOrder, realResult, actorPanels, readonly } = options;
  const fieldLookup = new Map<string, BuffFieldWithLabel>(fields.map(field => [fieldId(field), field]));
  const usedIds = new Set<string>();
  const cards: CalculatorBuffCard[] = [];

  const isChecked = (item: CalculatorBuff) => (
    readonly
      ? Boolean(item.checked)
      : calculatorBuffChecked(item, current, changes.get(item.id))
  );

  // 1. Merge Blizzard Strayer 4pc (cryo + frozen) per owner.
  const byOwner = new Map<string, CalculatorBuff[]>();
  for (const item of choices) {
    const list = byOwner.get(item.ownerId) ?? [];
    list.push(item);
    byOwner.set(item.ownerId, list);
  }
  for (const [ownerId, ownerChoices] of byOwner) {
    const cryo = ownerChoices.find(c => c.effect.id === 'blizzardstrayer.cryo');
    const frozen = ownerChoices.find(c => c.effect.id === 'blizzardstrayer.frozen');
    if (!cryo || !frozen) continue;
    usedIds.add(cryo.id);
    usedIds.add(frozen.id);
    const cryoOn = isChecked(cryo);
    const frozenOn = isChecked(frozen);
    const checked = cryoOn || frozenOn;
    const activeTierId = frozenOn ? 'frozen' : cryoOn ? 'cryo' : undefined;
    const tiers: BuffCardTier[] = [
      {
        id: 'cryo',
        label: '冰附着 +20%',
        summary: '暴击率 +20%',
        activeItems: [cryo],
        inactiveItems: [frozen],
        facts: [
          { key: 'aura.cryo', subject: { kind: 'target', id: 'target' }, value: { kind: 'boolean', value: true } },
          { key: 'aura.frozen', subject: { kind: 'target', id: 'target' }, value: { kind: 'boolean', value: false } },
        ],
      },
      {
        id: 'frozen',
        label: '冻结 +40%',
        summary: '暴击率 +40%',
        activeItems: [cryo, frozen],
        inactiveItems: [],
        facts: [
          { key: 'aura.frozen', subject: { kind: 'target', id: 'target' }, value: { kind: 'boolean', value: true } },
        ],
      },
    ];
    const valueText = activeTierId === 'frozen' ? '暴击率 +40%' : activeTierId === 'cryo' ? '暴击率 +20%' : '暴击率 +20%（冻结 +40%）';
    const cardBase: Omit<CalculatorBuffCard, 'searchText'> = {
      key: `tier:${ownerId}:blizzardstrayer`,
      primary: cryo,
      items: [cryo, frozen],
      relevant: Boolean(cryo.relevant || frozen.relevant),
      checked,
      inherent: false,
      locked: false,
      disabled: cryo.disabled && frozen.disabled,
      title: buffDisplayName(cryo),
      source: cryo.source,
      originTag: cryo.originTag ?? '圣遗物',
      recipientScope: cryo.recipientScope ?? 'owner',
      note: cryo.intro || '攻击处于<b>冰附着</b>或<b>冻结</b>状态下的敌人时生效',
      valueText,
      tiers,
      activeTierId,
      defaultTierId: 'frozen',
      fields: [],
    };
    cards.push({ ...cardBase, searchText: makeCardSearchText(cardBase) });
  }

  // 2. Merge shared count-equality tiered buffs (e.g. Mistsplitter, Polar Star, The Widsith, Nahida C4).
  const tierGroups = new Map<string, { item: CalculatorBuff; req: CalculatorFactSetting; count: number }[]>();
  for (const item of choices) {
    if (usedIds.has(item.id)) continue;
    const req = detectTierCountReq(item);
    if (!req) continue;
    const groupKey = `${item.ownerId}|${item.source}|${req.key}|${subjectKey(req.subject, item.ownerId)}`;
    const list = tierGroups.get(groupKey) ?? [];
    list.push({ item, req, count: Number(req.value.value) });
    tierGroups.set(groupKey, list);
  }
  for (const [groupKey, entries] of tierGroups) {
    const distinctCounts = new Set(entries.map(e => e.count));
    if (entries.length < 2 || distinctCounts.size < 2) continue;
    entries.sort((a, b) => a.count - b.count);
    for (const entry of entries) usedIds.add(entry.item.id);

    const primary = entries[0].item;
    const allTargets = new Set(entries.map(e => e.item.target));
    const sameTarget = allTargets.size === 1;
    const reqKey = entries[0].req.key;
    const reqSubject = entries[0].req.subject;

    const tiers: BuffCardTier[] = entries.map(({ item, req, count }) => {
      const compact = compactTierValue(item.description);
      const label = sameTarget && compact !== item.description ? `${count}层 ${compact}` : item.description;
      return {
        id: item.id,
        label,
        summary: item.description,
        activeItems: [item],
        inactiveItems: entries.filter(other => other.item.id !== item.id).map(other => other.item),
        facts: [{ key: req.key, subject: req.subject ?? { kind: 'actor', id: item.ownerId }, value: req.value }],
      };
    });

    const activeEntry = entries.find(({ item }) => isChecked(item));
    const checked = Boolean(activeEntry);
    const activeTierId = activeEntry?.item.id;
    const defaultTierId = ([...entries].reverse().find(({ item }) => item.relevant) ?? entries.at(-1))!.item.id;
    const firstTier = tiers[0];
    const lastTier = tiers.at(-1)!;
    const valueText = activeEntry
      ? activeEntry.item.description
      : sameTarget
        ? `${firstTier.summary}（满层 ${compactTierValue(lastTier.summary)}）`
        : tiers.map(t => t.label).join(' / ');

    const excludedFieldId = JSON.stringify([reqSubject ?? { kind: 'actor', id: primary.ownerId }, reqKey]);
    const cardFields = checked
      ? [...new Map(entries.flatMap(e => e.item.fields).map(f => [fieldId(f), f])).values()]
        .filter(f => !f.fromTrigger && fieldId(f) !== excludedFieldId && !(f.subject?.kind === 'team' && derivedTeamFactKeys.has(f.key)))
        .filter(f => entries.every(e => !isFieldControlledByToggle(e.item, f)))
        .map(f => fieldLookup.get(fieldId(f)))
        .filter((f): f is BuffFieldWithLabel => Boolean(f))
        .map(f => ({ ...f, displayLabel: cleanCardFieldLabel(f, primary.ownerId, actorNames.get(primary.ownerId) ?? primary.source) }))
      : [];

    const cardBase: Omit<CalculatorBuffCard, 'searchText'> = {
      key: `tier:${groupKey}`,
      primary,
      items: entries.map(e => e.item),
      relevant: entries.some(e => e.item.relevant),
      checked,
      inherent: false,
      locked: false,
      disabled: entries.every(e => e.item.disabled),
      title: buffDisplayName(primary),
      source: primary.source,
      originTag: primary.originTag,
      recipientScope: primary.recipientScope ?? 'owner',
      note: primary.intro || primary.autoNote,
      valueText,
      tiers,
      activeTierId,
      defaultTierId,
      fields: cardFields,
    };
    cards.push({ ...cardBase, searchText: makeCardSearchText(cardBase) });
  }

  const buffConditionSig = (item: CalculatorBuff) => JSON.stringify([
    item.toggleFact ?? null,
    item.toggleSubject ?? null,
    item.requirements,
    item.anyRequirements ?? null,
    item.triggerSkill ?? null,
    Boolean(item.confirmTrigger),
  ]);
  const priorityGroups = new Map<string, CalculatorBuff[]>();
  for (const item of choices) {
    if (usedIds.has(item.id) || item.disabled || item.stacking?.retain !== 'highest-priority' || item.stacking.maxStacks !== 1) continue;
    const key = `${item.ownerId}|${item.stacking.group}`;
    const list = priorityGroups.get(key) ?? [];
    list.push(item);
    priorityGroups.set(key, list);
  }

  // 3. Remaining single cards.
  for (const item of choices) {
    if (usedIds.has(item.id)) continue;
    if (item.stacking?.retain === 'highest-priority' && item.stacking.maxStacks === 1) {
      const group = priorityGroups.get(`${item.ownerId}|${item.stacking.group}`);
      const priority = item.priority ?? 0;
      const sig = buffConditionSig(item);
      if (group?.some(other => other.id !== item.id && (other.priority ?? 0) > priority && (isChecked(other) || buffConditionSig(other) === sig))) {
        continue;
      }
    }
    const checked = isChecked(item);
    const ownerName = actorNames.get(item.ownerId) ?? item.source;
    const singleTiers = buildAdditiveCountTiers(item, current, checked) ?? buildExclusiveCountTiers(item, current, checked);
    const cardFields = checked
      ? [...new Map(item.fields.map(f => [fieldId(f), f])).values()]
        .filter(f => !f.fromTrigger && !isFieldControlledByToggle(item, f) && fieldId(f) !== singleTiers?.excludedFieldId && !(f.subject?.kind === 'team' && derivedTeamFactKeys.has(f.key)))
        .map(f => fieldLookup.get(fieldId(f)))
        .filter((f): f is BuffFieldWithLabel => Boolean(f))
        .map(f => ({ ...f, displayLabel: cleanCardFieldLabel(f, item.ownerId, ownerName) }))
      : [];

    const auto = resolveAutoValue(item, realResult, actorPanels?.get(item.ownerId), current);
    const cardBase: Omit<CalculatorBuffCard, 'searchText'> = {
      key: item.id,
      primary: item,
      items: [item],
      relevant: Boolean(item.relevant),
      checked,
      inherent: Boolean(item.inherent && cardFields.length === 0 && !singleTiers),
      locked: Boolean(item.inherent && checked && cardFields.length === 0 && !singleTiers),
      disabled: item.disabled,
      title: buffDisplayName(item),
      source: item.source,
      originTag: item.originTag,
      recipientScope: item.recipientScope ?? 'owner',
      note: item.intro || item.autoNote,
      valueText: singleTiers?.valueText ?? auto.valueText ?? item.description,
      ...(singleTiers ? {
        tiers: singleTiers.tiers,
        activeTierId: singleTiers.activeTierId,
        defaultTierId: singleTiers.defaultTierId,
      } : {}),
      autoReadouts: checked && auto.readouts.length ? auto.readouts : undefined,
      fields: cardFields,
    };
    cards.push({ ...cardBase, searchText: makeCardSearchText(cardBase) });
  }

  // Stable order: preserve initial UI order while open; otherwise relevant first, then checked.
  cards.sort((a, b) => {
    const aOrder = initialOrder?.get(a.key);
    const bOrder = initialOrder?.get(b.key);
    if (aOrder !== undefined && bOrder !== undefined) return aOrder - bOrder;
    if (aOrder !== undefined) return -1;
    if (bOrder !== undefined) return 1;
    return Number(Boolean(b.relevant)) - Number(Boolean(a.relevant))
      || Number(Boolean(b.primary.checked)) - Number(Boolean(a.primary.checked));
  });

  // 4. Partition into source groups (hit owner, teammates, resonance/gleam/scene).
  const groups: CalculatorBuffGroup[] = [];
  const isPublicCategory = (card: CalculatorBuffCard) =>
    ['resonance', 'gleam', 'scene'].includes(card.primary.category ?? '');

  const hitOwnerCards = cards.filter(card => card.primary.ownerId === hitOwnerId && !isPublicCategory(card));
  if (hitOwnerCards.length) {
    groups.push({
      id: `actor:${hitOwnerId}`,
      label: actorNames.get(hitOwnerId) ?? hitOwnerCards[0].source,
      defaultExpanded: true,
      cards: hitOwnerCards,
    });
  }

  const teammateGroups = new Map<string, CalculatorBuffCard[]>();
  for (const card of cards) {
    if (card.primary.ownerId === hitOwnerId || isPublicCategory(card)) continue;
    const list = teammateGroups.get(card.primary.ownerId) ?? [];
    list.push(card);
    teammateGroups.set(card.primary.ownerId, list);
  }
  for (const [ownerId, ownerCards] of teammateGroups) {
    groups.push({
      id: `actor:${ownerId}`,
      label: actorNames.get(ownerId) ?? ownerCards[0].source,
      defaultExpanded: ownerCards.some(card => card.relevant),
      cards: ownerCards,
    });
  }

  const publicCards = cards.filter(isPublicCategory);
  if (publicCards.length) {
    groups.push({
      id: 'public',
      label: '共鸣与场景',
      defaultExpanded: publicCards.some(card => card.relevant),
      cards: publicCards,
    });
  }

  return groups;
}

/** Check whether a card's numeric/enum value is currently active in draft damage. */
export function buffFieldDraftValue(
  field: BuffFieldWithLabel,
  current: DamageRequest,
  choices: readonly CalculatorBuff[],
  actorId: string,
  presetValue: string | number | boolean,
): string | number | boolean {
  const local = calculatorFactValue(current, field.key, actorId, field.subject);
  const owner = field.subject?.kind === 'actor' ? field.subject.id : undefined;
  const derived = owner && choices.find(choice => choice.ownerId === owner && choice.derivedFacts?.[field.key])?.derivedFacts?.[field.key]?.value;
  const value = local ?? field.inherited?.value ?? (derived ? derived.value : presetValue);
  return field.key === 'hpRatio' ? Number(value) * 100 : value;
}

export type BuffOriginFilter = 'character' | 'weapon' | 'artifact' | 'public';
export type BuffDurationFilter = 'timed' | 'permanent';

export function buffCardOrigin(card: CalculatorBuffCard): BuffOriginFilter {
  const cat = card.primary.category;
  if (cat === 'weapon') return 'weapon';
  if (cat === 'artifact') return 'artifact';
  if (cat === 'resonance' || cat === 'gleam' || cat === 'scene') return 'public';
  return 'character';
}

export function buffCardDuration(card: CalculatorBuffCard): BuffDurationFilter {
  return card.primary.timing || card.primary.triggerSkill || card.primary.confirmTrigger
    ? 'timed'
    : 'permanent';
}

export interface BuffPickerMutationContext {
  draft: DamageRequest;
  current: DamageRequest;
  intervals: CombatConditions;
  actorId: string;
  choices: readonly CalculatorBuff[];
  changes: Map<string, boolean>;
  initialCheckedIds: ReadonlySet<string>;
  hitFacts: readonly CalculatorFactSetting[];
}

export function applyBuffCardFieldValue(
  card: CalculatorBuffCard,
  field: Pick<CalculatorFactField, 'key' | 'subject'>,
  value: Value,
  ctx: Pick<BuffPickerMutationContext, 'draft' | 'current' | 'actorId' | 'choices' | 'changes'> & Partial<Pick<BuffPickerMutationContext, 'intervals'>>,
): void {
  const defaultOwner = card.primary.ownerId || ctx.actorId;
  setCalculatorFact(ctx.draft, { ...field, value }, defaultOwner);
  const latest = ctx.intervals ? withCurrentConditions(ctx.draft, ctx.intervals, ctx.actorId) : ctx.current;
  const targetFieldKey = calculatorFieldKey(field);
  for (const choice of ctx.choices) {
    if (!choice.fields.some(entry => calculatorFieldKey(entry) === targetFieldKey)) continue;
    const met = buffConditionsMet(choice, latest);
    const isToggle = choice.toggleFact === field.key
      && JSON.stringify(choice.toggleSubject ?? { kind: 'actor', id: choice.ownerId }) === JSON.stringify(field.subject ?? { kind: 'actor', id: choice.ownerId });
    if (isToggle && !choice.triggerSkill && !choice.confirmTrigger && !choice.disabled && (!choice.explicit || !met && (ctx.changes.get(choice.id) ?? choice.checked))) {
      ctx.changes.set(choice.id, met);
    } else if (!met && ctx.changes.get(choice.id) === true) {
      ctx.changes.delete(choice.id);
    } else if (met && !choice.explicit && !choice.triggerSkill && !choice.confirmTrigger && !choice.disabled && !choice.checked && !ctx.changes.has(choice.id)) {
      if (card.items.some(item => item.id === choice.id)) ctx.changes.set(choice.id, true);
    }
  }
}

export function applyBuffCardTier(
  card: CalculatorBuffCard,
  tier: BuffCardTier,
  ctx: BuffPickerMutationContext,
): void {
  const excludedIds = new Set(card.items.map(item => item.id));
  for (const inactive of tier.inactiveItems) ctx.changes.set(inactive.id, false);
  for (const active of tier.activeItems) {
    enableCalculatorBuff(active, ctx.draft, ctx.intervals, ctx.actorId);
    ctx.changes.set(active.id, true);
  }
  for (const setting of tier.facts) setCalculatorFact(ctx.draft, setting, card.primary.ownerId);
  const latest = withCurrentConditions(ctx.draft, ctx.intervals, ctx.actorId);
  const tierFactIds = new Set(
    tier.facts.map(setting => calculatorFieldKey({ key: setting.key, subject: setting.subject ?? { kind: 'actor', id: card.primary.ownerId } })),
  );
  for (const choice of ctx.choices) {
    if (card.items.some(item => item.id === choice.id)) continue;
    if (!choice.fields.some(entry => tierFactIds.has(calculatorFieldKey(entry)))) continue;
    if (!buffConditionsMet(choice, latest) && ctx.changes.get(choice.id) === true) ctx.changes.delete(choice.id);
  }
  for (const inactive of tier.inactiveItems) {
    if (!tier.facts.some(fact => fact.key === inactive.toggleFact)) {
      disableCalculatorBuff(inactive, ctx.draft, ctx.intervals, ctx.actorId, ctx.choices, ctx.changes, ctx.initialCheckedIds, ctx.hitFacts, excludedIds);
    }
  }
}

export function applyBuffCardToggle(
  card: CalculatorBuffCard,
  checked: boolean,
  ctx: BuffPickerMutationContext,
): void {
  if (checked) {
    if (card.tiers?.length) {
      const targetTier = card.tiers.find(t => t.id === card.defaultTierId) ?? card.tiers[0];
      applyBuffCardTier(card, targetTier, ctx);
      return;
    }
    enableCalculatorBuff(card.primary, ctx.draft, ctx.intervals, ctx.actorId);
    ctx.changes.set(card.primary.id, true);
    return;
  }
  const excludedIds = new Set(card.items.map(item => item.id));
  for (const item of card.items) ctx.changes.set(item.id, false);
  for (const item of card.items) {
    disableCalculatorBuff(item, ctx.draft, ctx.intervals, ctx.actorId, ctx.choices, ctx.changes, ctx.initialCheckedIds, ctx.hitFacts, excludedIds);
  }
}
