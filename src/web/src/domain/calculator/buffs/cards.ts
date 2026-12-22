import type {
  AttributePanel,
  CombatConditions,
  DamageRequest,
  DamageResult,
  FactSubject,
  Value,
} from '@leyline/schema';
import {
  calculatorFactValue,
  derivedTeamFactKeys,
  setCalculatorFact,
  withCurrentConditions,
  type CalculatorFactField,
  type CalculatorFactSetting,
} from '../hits';
import { stripRichText } from '../../shared/rich-text';
import {
  buffConditionsMet,
  buffFactValue,
  calculatorBuffChecked,
  calculatorFieldKey,
  disableCalculatorBuff,
  enableCalculatorBuff,
  nullSourceInstanceId,
} from './controls';
import { formatBuffTargetAmount, formatMergedEffectParts } from './describe';
import { buffDisplayName, buffStatLabel } from './labels';
import type { BuffAutoScale, CalculatorBuff } from './types';

export type BuffFieldWithLabel = CalculatorFactField & { label: string };
export type BuffOriginFilter = 'character' | 'weapon' | 'artifact' | 'public';
export type BuffDurationFilter = 'timed' | 'permanent';

export interface BuffCardTier {
  id: string;
  label: string;
  summary: string;
  activeItems: CalculatorBuff[];
  inactiveItems: CalculatorBuff[];
  facts: CalculatorFactSetting[];
}

export interface CalculatorBuffCard {
  key: string;
  primary: CalculatorBuff;
  items: CalculatorBuff[];
  relevant: boolean;
  checked: boolean;
  inherent: boolean;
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

const fieldId = calculatorFieldKey;
const subjectKey = (subject: FactSubject | undefined, ownerId: string) =>
  JSON.stringify(subject ?? { kind: 'actor', id: ownerId });
const fmtAutoNum = (value: number, maximumFractionDigits = 2) =>
  value.toLocaleString('zh-CN', { useGrouping: false, maximumFractionDigits });

const autoReadoutLabels: Record<BuffAutoScale['statKey'], string> = {
  whiteAttack: '基础攻击力',
  whiteHp: '基础生命值',
  whiteDefense: '基础防御力',
  attack: '当前攻击力',
  hp: '当前生命值',
  defense: '当前防御力',
  elementalMastery: '当前元素精通',
  energyRecharge: '当前充能效率',
};

function readPanelStat(panel: AttributePanel | undefined, statKey: BuffAutoScale['statKey']): number | undefined {
  if (!panel) return undefined;
  const raw = statKey === 'whiteAttack'
    ? panel.baseStats?.attack
    : statKey === 'whiteHp'
      ? panel.baseStats?.hp
      : statKey === 'whiteDefense'
        ? panel.baseStats?.defense
        : panel.stats[statKey];
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : undefined;
}

function computeAutoScaleValue(
  autoScale: BuffAutoScale,
  statValue: number,
  current?: DamageRequest,
  ownerId = '',
): number {
  if (autoScale.kind === 'product') {
    const cond = autoScale.conditionalRate;
    const val = cond && current ? calculatorFactValue(current, cond.factKey, ownerId) : undefined;
    const matched = cond && typeof val === 'number' && (
      cond.relation === 'lt'
        ? val < cond.threshold
        : cond.relation === 'lte'
          ? val <= cond.threshold
          : cond.relation === 'gt'
            ? val > cond.threshold
            : cond.relation === 'gte'
              ? val >= cond.threshold
              : val === cond.threshold
    );
    return statValue * (autoScale.rate + (matched ? cond.extraRate : 0));
  }
  const delta = Math.max(0, statValue - (autoScale.threshold ?? 0));
  const raw = (autoScale.offset ?? 0) + (delta / (autoScale.per ?? 1)) * autoScale.rate;
  if (autoScale.cap === undefined) return raw;
  return autoScale.rate >= 0 ? Math.min(raw, autoScale.cap) : Math.max(raw, autoScale.cap);
}

function formatAutoEffectSegment(
  target: string,
  value: number,
  isMultiplier: boolean,
  isPercent: boolean,
  cap?: number,
): string {
  const statLabel = buffStatLabel(target.replace(/^attribute\./, ''));
  const atCap = cap !== undefined && Math.abs(value - cap) < 1e-6;
  if (isMultiplier) {
    const capSuffix = cap !== undefined
      ? (atCap ? '（已达上限）' : `（上限 ×${fmtAutoNum(cap, 3)}）`)
      : '';
    return `${statLabel} ×${fmtAutoNum(value, 3)}${capSuffix}`;
  }
  const sign = value >= 0 ? '+' : '-';
  if (isPercent) {
    const capSuffix = cap !== undefined
      ? (atCap ? '（已达上限）' : `（上限 ${fmtAutoNum(Math.abs(cap) * 100, 2)}%）`)
      : '';
    return `${statLabel} ${sign}${fmtAutoNum(Math.abs(value) * 100, 2)}%${capSuffix}`;
  }
  const capSuffix = cap !== undefined
    ? (atCap ? '（已达上限）' : `（上限 ${fmtAutoNum(Math.abs(cap), 1)}）`)
    : '';
  return `${statLabel} ${sign}${fmtAutoNum(Math.abs(value), 1)}${capSuffix}`;
}

function resolveAutoValue(
  item: CalculatorBuff,
  realResult?: DamageResult,
  ownerPanel?: AttributePanel,
  current?: DamageRequest,
) {
  const parts = item.effectParts ?? [];
  const autoParts = parts.filter(part => Boolean(part.autoScale));
  if (!autoParts.length) return { readouts: [] as { label: string; value: string }[] };

  const readouts: { label: string; value: string }[] = [];
  const seenLabels = new Set<string>();
  for (const part of autoParts) {
    const auto = part.autoScale!;
    const statValue = readPanelStat(ownerPanel, auto.statKey);
    if (statValue === undefined) continue;
    const readoutLabel = autoReadoutLabels[auto.statKey];
    if (seenLabels.has(readoutLabel)) continue;
    seenLabels.add(readoutLabel);
    readouts.push({
      label: readoutLabel,
      value: auto.statKey === 'energyRecharge'
        ? `${fmtAutoNum(statValue * 100, 1)}%`
        : fmtAutoNum(statValue, statValue >= 100 ? 0 : 1),
    });
  }

  const liveByTarget = new Map<string, { value: number; unit?: string }>();
  if (realResult?.panel.effectValues?.length) {
    const nullFallbackId = nullSourceInstanceId(item.id) ? undefined : item.id;
    for (const entry of realResult.panel.effectValues) {
      const matches = entry.instanceId === item.id
        || (
          Boolean(item.checked || item.trigger?.guaranteed)
          && nullFallbackId !== undefined
          && nullSourceInstanceId(entry.instanceId) === nullFallbackId
        );
      if (!matches || entry.value == null) continue;
      const modTarget = item.modifiers.find(m => m.id === entry.modifierId)?.target;
      if (!modTarget) continue;
      const autoMeta = parts.find(p => p.target === modTarget && p.autoScale)?.autoScale;
      const existing = liveByTarget.get(modTarget);
      if (existing) {
        existing.value = autoMeta?.isMultiplier ? existing.value * entry.value : existing.value + entry.value;
      } else {
        liveByTarget.set(modTarget, { value: entry.value, unit: entry.unit });
      }
    }
  }

  const partsByTarget = new Map<string, typeof parts>();
  for (const part of parts) {
    const list = partsByTarget.get(part.target) ?? [];
    list.push(part);
    partsByTarget.set(part.target, list);
  }

  const segments: string[] = [];
  for (const [target, targetParts] of partsByTarget) {
    const firstAuto = targetParts.find(p => p.autoScale)?.autoScale;
    if (!firstAuto) {
      for (const p of targetParts) {
        if (!segments.includes(p.text)) segments.push(p.text);
      }
      continue;
    }
    const live = liveByTarget.get(target);
    let computed: number | undefined = targetParts.some(p => Boolean(p.autoScale?.conditionalRate))
      ? undefined
      : live?.value;
    if (computed === undefined) {
      let sum = 0;
      let any = false;
      for (const p of targetParts) {
        const statValue = p.autoScale ? readPanelStat(ownerPanel, p.autoScale.statKey) : undefined;
        if (statValue !== undefined && p.autoScale) {
          sum += computeAutoScaleValue(p.autoScale, statValue, current, item.ownerId);
          any = true;
        }
      }
      if (any) computed = sum;
    }
    computed ??= live?.value;
    if (computed === undefined) {
      for (const p of targetParts) {
        if (!segments.includes(p.text)) segments.push(p.text);
      }
    } else {
      const isPercent = !firstAuto.isMultiplier && (live?.unit ? live.unit === 'scalar' : firstAuto.outputUnit === 'scalar');
      segments.push(formatAutoEffectSegment(target, computed, firstAuto.isMultiplier, isPercent, firstAuto.cap));
    }
  }
  return { valueText: segments.join('；'), readouts };
}

function compactTierValue(description: string): string {
  const idx = description.search(/\s[+\-×]/);
  return idx >= 0 ? description.slice(idx + 1).trim() : description;
}

function cleanCardFieldLabel(field: BuffFieldWithLabel, cardOwnerId: string, cardOwnerName: string): string {
  let text = field.label.replace(/\s*·\s*/g, ' ').trim();
  for (const prefix of [cardOwnerName + ' ', '本击 ', '队伍 ']) {
    if (text.startsWith(prefix)) {
      text = text.slice(prefix.length).trim();
      break;
    }
  }
  if (field.subject?.kind === 'actor' && field.subject.id === cardOwnerId && text.startsWith(cardOwnerName)) {
    const rest = text.slice(cardOwnerName.length).trim();
    if (rest.length >= 2) text = rest;
  }
  return text || field.label;
}

function isFieldControlledByToggle(item: CalculatorBuff, field: CalculatorFactField): boolean {
  const { toggleFact, toggleSubject, requirements, optionalRequirements, anyRequirements, stacks } = item.controls;
  const fSubj = subjectKey(field.subject, item.ownerId);
  if (toggleFact && toggleFact === field.key && subjectKey(toggleSubject, item.ownerId) === fSubj) return true;
  const matches = (r: CalculatorFactSetting, kind?: string) =>
    (!kind || r.value.kind === kind) && r.key === field.key && subjectKey(r.subject, item.ownerId) === fSubj;
  if (field.type.kind === 'boolean') {
    return (['onField', 'shielded'].includes(field.key) && requirements.some(r => matches(r)))
      || requirements.some(r => matches(r, 'boolean'))
      || Boolean(anyRequirements?.some(g => g.some(b => b.some(r => matches(r, 'boolean')))));
  }
  if (field.type.kind === 'enum') {
    return requirements.some(r => matches(r, 'enum'))
      || Boolean(optionalRequirements?.some(r => matches(r, 'enum')));
  }
  return field.type.kind === 'quantity' && !stacks && requirements.some(r => matches(r, 'quantity'));
}

function buildSingleCardTiers(item: CalculatorBuff, current: DamageRequest, checked: boolean) {
  const specs = item.modifierSpecs;
  if (!specs || specs.length < 2) return undefined;

  // Case A: additive count tiers (1 base + 1 optional count threshold)
  const optReqs = item.controls.optionalRequirements;
  if (optReqs?.length === 1 && optReqs[0].value.kind === 'quantity' && optReqs[0].value.unit === 'count') {
    const countReq = optReqs[0];
    const threshold = Number(countReq.value.value);
    const target = specs[0].target;
    const firstUnit = specs[0].part.unit;
    const compatibleAdditiveSpecs = Number.isFinite(threshold)
      && threshold >= 2
      && Boolean(firstUnit)
      && specs[0].part.numericValue !== undefined
      && target !== 'target.ordinaryDamageReduction'
      && !specs.some(
        s => s.target !== target
          || s.part.autoScale
          || s.part.numericValue === undefined
          || s.part.unit !== firstUnit,
      );
    if (compatibleAdditiveSpecs && firstUnit) {
      const reqSubject = countReq.subject ?? { kind: 'actor' as const, id: item.ownerId };
      const reqSubjKey = JSON.stringify(reqSubject);
      const isMatch = (r: CalculatorFactSetting) => r.key === countReq.key
        && subjectKey(r.subject, item.ownerId) === reqSubjKey
        && r.value.kind === 'quantity'
        && r.value.unit === 'count'
        && Number(r.value.value) === threshold;
      const baseSpecs = specs.filter(s => !s.requirements.some(isMatch));
      const extraSpecs = specs.filter(s => s.requirements.some(isMatch));
      if (baseSpecs.length && extraSpecs.length) {
        const baseSum = baseSpecs.reduce((s, x) => s + x.part.numericValue!, 0);
        const fullSum = baseSum + extraSpecs.reduce((s, x) => s + x.part.numericValue!, 0);
        const baseSummary = formatBuffTargetAmount(target, baseSum, firstUnit);
        const fullSummary = formatBuffTargetAmount(target, fullSum, firstUnit);
        const baseCompact = compactTierValue(baseSummary);
        const fullCompact = compactTierValue(fullSummary);
        const baseTier: BuffCardTier = {
          id: `${item.id}:tier:1`,
          label: baseCompact !== baseSummary ? `1层 ${baseCompact}` : baseSummary,
          summary: baseSummary,
          activeItems: [item],
          inactiveItems: [],
          facts: [{ key: countReq.key, subject: reqSubject, value: { kind: 'quantity', unit: 'count', value: 1 } }],
        };
        const fullTier: BuffCardTier = {
          id: `${item.id}:tier:${threshold}`,
          label: fullCompact !== fullSummary ? `${threshold}层 ${fullCompact}` : fullSummary,
          summary: fullSummary,
          activeItems: [item],
          inactiveItems: [],
          facts: [{ key: countReq.key, subject: reqSubject, value: countReq.value }],
        };
        const currentCount = Number(buffFactValue(item, current, countReq.key, reqSubject));
        const activeTier = checked ? (currentCount >= threshold ? fullTier : baseTier) : undefined;
        return {
          tiers: [baseTier, fullTier],
          activeTierId: activeTier?.id,
          defaultTierId: fullTier.id,
          valueText: activeTier ? activeTier.summary : `${baseSummary}（满层 ${fullCompact}）`,
          excludedFieldId: JSON.stringify([reqSubject, countReq.key]),
        };
      }
    }
  }

  // Case B: exclusive count tiers (distinct count values on same fact)
  const reqSig = (r: CalculatorFactSetting) => JSON.stringify([r.subject ?? null, r.key, r.value]);
  const commonSigs = new Set(item.controls.requirements.map(reqSig));
  const extras = specs.map(s => s.requirements.filter(r => !commonSigs.has(reqSig(r))));
  const allSinglePositiveCount = extras.every(
    l => l.length === 1 && l[0].value.kind === 'quantity' && l[0].value.unit === 'count' && Number(l[0].value.value) >= 1,
  );
  if (!allSinglePositiveCount) return undefined;
  const firstReq = extras[0][0];
  const reqSubject = firstReq.subject ?? { kind: 'actor' as const, id: item.ownerId };
  const reqSubjKey = JSON.stringify(reqSubject);
  if (!extras.every(l => l[0].key === firstReq.key && subjectKey(l[0].subject, item.ownerId) === reqSubjKey)) {
    return undefined;
  }
  const tierField = item.controls.fields.find(
    f => f.key === firstReq.key && subjectKey(f.subject, item.ownerId) === reqSubjKey,
  );
  if (!tierField) return undefined;
  const grouped = new Map<number, { req: CalculatorFactSetting; specs: NonNullable<CalculatorBuff['modifierSpecs']> }>();
  for (let i = 0; i < specs.length; i++) {
    const req = extras[i][0];
    const count = Number(req.value.value);
    const entry = grouped.get(count);
    if (entry) {
      entry.specs.push(specs[i]);
    } else {
      grouped.set(count, { req, specs: [specs[i]] });
    }
  }
  if (grouped.size < 2) return undefined;
  const unitWord = tierField.label?.includes('阶') ? '阶' : '层';
  const sameTarget = new Set(specs.map(s => s.target)).size === 1;
  const tiers: BuffCardTier[] = [...grouped.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([count, { req, specs: gs }]) => {
      const summary = formatMergedEffectParts(gs.map(s => s.part));
      const compact = compactTierValue(summary);
      const label = sameTarget && compact !== summary
        ? `${count}${unitWord} ${compact}`
        : summary.includes(`${count}${unitWord}`)
          ? summary
          : `${count}${unitWord} ${summary}`;
      return {
        id: `${item.id}:tier:${count}`,
        label,
        summary,
        activeItems: [item],
        inactiveItems: [],
        facts: [{ key: req.key, subject: reqSubject, value: req.value }],
      };
    });
  const currentCount = Number(buffFactValue(item, current, firstReq.key, reqSubject));
  const activeTier = checked ? tiers.find(t => Number(t.facts[0].value.value) === currentCount) : undefined;
  const fullLabel = unitWord === '阶' ? '满阶' : '满层';
  const defaultValueText = sameTarget
    ? `${tiers[0].summary}（${fullLabel} ${compactTierValue(tiers.at(-1)!.summary)}）`
    : tiers.map(t => t.label).join(' / ');
  return {
    tiers,
    activeTierId: activeTier?.id,
    defaultTierId: tiers.at(-1)!.id,
    valueText: activeTier ? activeTier.summary : defaultValueText,
    excludedFieldId: JSON.stringify([reqSubject, firstReq.key]),
  };
}

function makeCardSearchText(card: Omit<CalculatorBuffCard, 'searchText'>): string {
  return [
    buffDisplayName(card.primary),
    card.primary.name,
    card.primary.alias,
    card.primary.code,
    card.primary.source,
    card.primary.originTag,
    card.note ? stripRichText(card.note) : '',
    card.valueText,
    ...(card.tiers?.flatMap(t => [t.label, t.summary]) ?? []),
  ].filter(Boolean).join(' ').toLowerCase();
}

export function isBuffCardLocked(card: Pick<CalculatorBuffCard, 'inherent' | 'checked'>): boolean {
  return Boolean(card.inherent && card.checked);
}

function buildBlizzardCards(
  choices: readonly CalculatorBuff[],
  isChecked: (c: CalculatorBuff) => boolean,
  usedIds: Set<string>,
  cards: CalculatorBuffCard[],
) {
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
    const base: Omit<CalculatorBuffCard, 'searchText'> = {
      key: `tier:${ownerId}:blizzardstrayer`,
      primary: cryo,
      items: [cryo, frozen],
      relevant: Boolean(cryo.relevant || frozen.relevant),
      checked: cryoOn || frozenOn,
      inherent: false,
      note: cryo.intro || '攻击处于<b>冰附着</b>或<b>冻结</b>状态下的敌人时生效',
      valueText: activeTierId === 'frozen'
        ? '暴击率 +40%'
        : activeTierId === 'cryo'
          ? '暴击率 +20%'
          : '暴击率 +20%（冻结 +40%）',
      tiers,
      activeTierId,
      defaultTierId: 'frozen',
      fields: [],
    };
    cards.push({ ...base, searchText: makeCardSearchText(base) });
  }
}

function buildMultiEntryTierCards(
  choices: readonly CalculatorBuff[],
  isChecked: (c: CalculatorBuff) => boolean,
  fieldLookup: ReadonlyMap<string, BuffFieldWithLabel>,
  actorNames: ReadonlyMap<string, string>,
  usedIds: Set<string>,
  cards: CalculatorBuffCard[],
) {
  const tierGroups = new Map<string, { item: CalculatorBuff; req: CalculatorFactSetting; count: number }[]>();
  for (const item of choices) {
    if (usedIds.has(item.id)) continue;
    const candidates = item.controls.requirements.filter(
      req => req.value.kind === 'quantity'
        && req.value.unit === 'count'
        && Number(req.value.value) >= 1
        && item.controls.fields.some(
          f => f.key === req.key && subjectKey(f.subject, item.ownerId) === subjectKey(req.subject, item.ownerId),
        ),
    );
    if (candidates.length !== 1) continue;
    const req = candidates[0];
    const groupKey = `${item.ownerId}|${item.source}|${req.key}|${subjectKey(req.subject, item.ownerId)}`;
    const list = tierGroups.get(groupKey) ?? [];
    list.push({ item, req, count: Number(req.value.value) });
    tierGroups.set(groupKey, list);
  }
  for (const [groupKey, entries] of tierGroups) {
    if (entries.length < 2 || new Set(entries.map(e => e.count)).size < 2) continue;
    entries.sort((a, b) => a.count - b.count);
    for (const entry of entries) usedIds.add(entry.item.id);
    const primary = entries[0].item;
    const sameTarget = new Set(entries.map(e => e.item.target)).size === 1;
    const tiers: BuffCardTier[] = entries.map(({ item, req, count }) => {
      const compact = compactTierValue(item.description);
      return {
        id: item.id,
        label: sameTarget && compact !== item.description ? `${count}层 ${compact}` : item.description,
        summary: item.description,
        activeItems: [item],
        inactiveItems: entries.filter(o => o.item.id !== item.id).map(o => o.item),
        facts: [{ key: req.key, subject: req.subject ?? { kind: 'actor', id: item.ownerId }, value: req.value }],
      };
    });
    const activeEntry = entries.find(({ item }) => isChecked(item));
    const checked = Boolean(activeEntry);
    const defaultTierId = ([...entries].reverse().find(({ item }) => item.relevant) ?? entries.at(-1))!.item.id;
    const excludedFieldId = JSON.stringify([
      entries[0].req.subject ?? { kind: 'actor', id: primary.ownerId },
      entries[0].req.key,
    ]);
    const ownerName = actorNames.get(primary.ownerId) ?? primary.source;
    const cardFields = checked
      ? [...new Map(entries.flatMap(e => e.item.controls.fields).map(f => [fieldId(f), f])).values()]
        .filter(
          f => !f.fromTrigger
            && fieldId(f) !== excludedFieldId
            && !(f.subject?.kind === 'team' && derivedTeamFactKeys.has(f.key))
            && entries.every(e => !isFieldControlledByToggle(e.item, f)),
        )
        .map(f => fieldLookup.get(fieldId(f)))
        .filter((f): f is BuffFieldWithLabel => Boolean(f))
        .map(f => ({ ...f, displayLabel: cleanCardFieldLabel(f, primary.ownerId, ownerName) }))
      : [];
    const fallbackValueText = sameTarget
      ? `${tiers[0].summary}（满层 ${compactTierValue(tiers.at(-1)!.summary)}）`
      : tiers.map(t => t.label).join(' / ');
    const base: Omit<CalculatorBuffCard, 'searchText'> = {
      key: `tier:${groupKey}`,
      primary,
      items: entries.map(e => e.item),
      relevant: entries.some(e => e.item.relevant),
      checked,
      inherent: false,
      note: primary.intro || primary.autoNote,
      valueText: activeEntry ? activeEntry.item.description : fallbackValueText,
      tiers,
      activeTierId: activeEntry?.item.id,
      defaultTierId,
      fields: cardFields,
    };
    cards.push({ ...base, searchText: makeCardSearchText(base) });
  }
}

/** Group, merge tiered equipment/set effects into cards, and partition into source groups. */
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
  const {
    choices,
    current,
    changes,
    fields,
    hitOwnerId,
    actorNames,
    initialOrder,
    realResult,
    actorPanels,
    readonly,
  } = options;
  const fieldLookup = new Map<string, BuffFieldWithLabel>(fields.map(field => [fieldId(field), field]));
  const usedIds = new Set<string>();
  const cards: CalculatorBuffCard[] = [];
  const isChecked = (item: CalculatorBuff) =>
    readonly ? Boolean(item.checked) : calculatorBuffChecked(item, current, changes.get(item.id));

  buildBlizzardCards(choices, isChecked, usedIds, cards);
  buildMultiEntryTierCards(choices, isChecked, fieldLookup, actorNames, usedIds, cards);

  const buffConditionSig = (item: CalculatorBuff) => JSON.stringify([
    item.controls.toggleFact ?? null,
    item.controls.toggleSubject ?? null,
    item.controls.requirements,
    item.controls.anyRequirements ?? null,
    item.trigger?.skill ?? null,
    Boolean(item.trigger?.confirm),
  ]);
  const priorityGroups = new Map<string, CalculatorBuff[]>();
  for (const item of choices) {
    if (usedIds.has(item.id) || item.disabled || !item.exclusive) continue;
    const key = `${item.ownerId}|${item.exclusive.group}`;
    const list = priorityGroups.get(key) ?? [];
    list.push(item);
    priorityGroups.set(key, list);
  }

  for (const item of choices) {
    if (usedIds.has(item.id)) continue;
    if (item.exclusive) {
      const group = priorityGroups.get(`${item.ownerId}|${item.exclusive.group}`);
      const sig = buffConditionSig(item);
      const superseded = group?.some(
        o => o.id !== item.id
          && (o.exclusive?.priority ?? 0) > item.exclusive!.priority
          && (isChecked(o) || buffConditionSig(o) === sig),
      );
      if (superseded) continue;
    }
    const checked = isChecked(item);
    const ownerName = actorNames.get(item.ownerId) ?? item.source;
    const singleTiers = buildSingleCardTiers(item, current, checked);
    const cardFields = checked
      ? [...new Map(item.controls.fields.map(f => [fieldId(f), f])).values()]
        .filter(
          f => !f.fromTrigger
            && !isFieldControlledByToggle(item, f)
            && fieldId(f) !== singleTiers?.excludedFieldId
            && !(f.subject?.kind === 'team' && derivedTeamFactKeys.has(f.key)),
        )
        .map(f => fieldLookup.get(fieldId(f)))
        .filter((f): f is BuffFieldWithLabel => Boolean(f))
        .map(f => ({ ...f, displayLabel: cleanCardFieldLabel(f, item.ownerId, ownerName) }))
      : [];
    const auto = resolveAutoValue(item, realResult, actorPanels?.get(item.ownerId), current);
    const base: Omit<CalculatorBuffCard, 'searchText'> = {
      key: item.id,
      primary: item,
      items: [item],
      relevant: Boolean(item.relevant),
      checked,
      inherent: Boolean(item.inherent && cardFields.length === 0 && !singleTiers),
      note: item.intro || item.autoNote,
      valueText: singleTiers?.valueText ?? auto.valueText ?? item.description,
      ...(singleTiers
        ? {
          tiers: singleTiers.tiers,
          activeTierId: singleTiers.activeTierId,
          defaultTierId: singleTiers.defaultTierId,
        }
        : {}),
      autoReadouts: checked && auto.readouts.length ? auto.readouts : undefined,
      fields: cardFields,
    };
    cards.push({ ...base, searchText: makeCardSearchText(base) });
  }

  cards.sort((a, b) => {
    const aOrder = initialOrder?.get(a.key);
    const bOrder = initialOrder?.get(b.key);
    if (aOrder !== undefined && bOrder !== undefined) return aOrder - bOrder;
    if (aOrder !== undefined) return -1;
    if (bOrder !== undefined) return 1;
    return Number(Boolean(b.relevant)) - Number(Boolean(a.relevant))
      || Number(Boolean(b.primary.checked)) - Number(Boolean(a.primary.checked));
  });

  const groups: CalculatorBuffGroup[] = [];
  const isPublic = (card: CalculatorBuffCard) => ['resonance', 'gleam', 'scene'].includes(card.primary.category ?? '');
  const hitOwnerCards = cards.filter(card => card.primary.ownerId === hitOwnerId && !isPublic(card));
  if (hitOwnerCards.length) {
    groups.push({
      id: `actor:${hitOwnerId}`,
      label: actorNames.get(hitOwnerId) ?? hitOwnerCards[0].primary.source,
      defaultExpanded: true,
      cards: hitOwnerCards,
    });
  }
  const teammateGroups = new Map<string, CalculatorBuffCard[]>();
  for (const card of cards) {
    if (card.primary.ownerId === hitOwnerId || isPublic(card)) continue;
    const list = teammateGroups.get(card.primary.ownerId) ?? [];
    list.push(card);
    teammateGroups.set(card.primary.ownerId, list);
  }
  for (const [ownerId, ownerCards] of teammateGroups) {
    groups.push({
      id: `actor:${ownerId}`,
      label: actorNames.get(ownerId) ?? ownerCards[0].primary.source,
      defaultExpanded: ownerCards.some(c => c.relevant),
      cards: ownerCards,
    });
  }
  const publicCards = cards.filter(isPublic);
  if (publicCards.length) {
    groups.push({
      id: 'public',
      label: '共鸣与场景',
      defaultExpanded: publicCards.some(c => c.relevant),
      cards: publicCards,
    });
  }
  return groups;
}

export function buffFieldDraftValue(
  field: BuffFieldWithLabel,
  current: DamageRequest,
  choices: readonly CalculatorBuff[],
  actorId: string,
  presetValue: string | number | boolean,
): string | number | boolean {
  const local = calculatorFactValue(current, field.key, actorId, field.subject);
  const owner = field.subject?.kind === 'actor' ? field.subject.id : undefined;
  const derived = owner
    && choices.find(choice => choice.ownerId === owner && choice.facts?.derived?.[field.key])
      ?.facts?.derived?.[field.key]?.value;
  const value = local ?? field.inherited?.value ?? (derived ? derived.value : presetValue);
  return field.key === 'hpRatio' ? Number(value) * 100 : value;
}

export function buffCardOrigin(card: CalculatorBuffCard): BuffOriginFilter {
  const cat = card.primary.category;
  if (cat === 'weapon') return 'weapon';
  if (cat === 'artifact') return 'artifact';
  if (cat === 'resonance' || cat === 'gleam' || cat === 'scene') return 'public';
  return 'character';
}

export function buffCardDuration(card: CalculatorBuffCard): BuffDurationFilter {
  return card.primary.trigger?.timing || card.primary.trigger?.skill || card.primary.trigger?.confirm
    ? 'timed'
    : 'permanent';
}

export function applyBuffCardFieldValue(
  card: CalculatorBuffCard,
  field: Pick<CalculatorFactField, 'key' | 'subject'>,
  value: Value,
  ctx: Pick<BuffPickerMutationContext, 'draft' | 'current' | 'actorId' | 'choices' | 'changes'>
    & Partial<Pick<BuffPickerMutationContext, 'intervals'>>,
): void {
  setCalculatorFact(ctx.draft, { ...field, value }, card.primary.ownerId || ctx.actorId);
  const latest = ctx.intervals ? withCurrentConditions(ctx.draft, ctx.intervals, ctx.actorId) : ctx.current;
  const targetFieldKey = calculatorFieldKey(field);
  for (const choice of ctx.choices) {
    if (!choice.controls.fields.some(entry => calculatorFieldKey(entry) === targetFieldKey)) continue;
    const met = buffConditionsMet(choice, latest);
    const toggleSubjectSig = JSON.stringify(choice.controls.toggleSubject ?? { kind: 'actor', id: choice.ownerId });
    const fieldSubjectSig = JSON.stringify(field.subject ?? { kind: 'actor', id: choice.ownerId });
    const isToggle = choice.controls.toggleFact === field.key && toggleSubjectSig === fieldSubjectSig;
    const hasManualTrigger = Boolean(choice.trigger?.skill || choice.trigger?.confirm);
    if (
      isToggle
      && !hasManualTrigger
      && !choice.disabled
      && (!choice.explicit || (!met && (ctx.changes.get(choice.id) ?? choice.checked)))
    ) {
      ctx.changes.set(choice.id, met);
    } else if (!met && ctx.changes.get(choice.id) === true) {
      ctx.changes.delete(choice.id);
    } else if (
      met
      && !choice.explicit
      && !hasManualTrigger
      && !choice.disabled
      && !choice.checked
      && !ctx.changes.has(choice.id)
    ) {
      if (card.items.some(item => item.id === choice.id)) ctx.changes.set(choice.id, true);
    }
  }
}

export function applyBuffCardTier(card: CalculatorBuffCard, tier: BuffCardTier, ctx: BuffPickerMutationContext): void {
  const excludedIds = new Set(card.items.map(item => item.id));
  for (const inactive of tier.inactiveItems) ctx.changes.set(inactive.id, false);
  for (const active of tier.activeItems) {
    enableCalculatorBuff(active, ctx.draft, ctx.intervals, ctx.actorId);
    ctx.changes.set(active.id, true);
  }
  for (const setting of tier.facts) setCalculatorFact(ctx.draft, setting, card.primary.ownerId);
  const latest = withCurrentConditions(ctx.draft, ctx.intervals, ctx.actorId);
  const tierFactIds = new Set(
    tier.facts.map(s => calculatorFieldKey({ key: s.key, subject: s.subject ?? { kind: 'actor', id: card.primary.ownerId } })),
  );
  for (const choice of ctx.choices) {
    if (card.items.some(item => item.id === choice.id)) continue;
    const dependsOnTierFact = choice.controls.fields.some(entry => tierFactIds.has(calculatorFieldKey(entry)));
    if (dependsOnTierFact && !buffConditionsMet(choice, latest) && ctx.changes.get(choice.id) === true) {
      ctx.changes.delete(choice.id);
    }
  }
  for (const inactive of tier.inactiveItems) {
    if (!tier.facts.some(fact => fact.key === inactive.controls.toggleFact)) {
      disableCalculatorBuff(
        inactive,
        ctx.draft,
        ctx.intervals,
        ctx.actorId,
        ctx.choices,
        ctx.changes,
        ctx.initialCheckedIds,
        ctx.hitFacts,
        excludedIds,
      );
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
    disableCalculatorBuff(
      item,
      ctx.draft,
      ctx.intervals,
      ctx.actorId,
      ctx.choices,
      ctx.changes,
      ctx.initialCheckedIds,
      ctx.hitFacts,
      excludedIds,
    );
  }
}
