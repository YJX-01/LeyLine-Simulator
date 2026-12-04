import type { AttributePanel, DamageRequest, DamageResult, FactSubject } from '@leyline/schema';
import { calculatorFactValue, derivedTeamFactKeys, type CalculatorFactField, type CalculatorFactSetting } from '../conditions';
import { stripRichText } from '../../shared/rich-text';
import { buffFactValue, calculatorBuffChecked, nullSourceInstanceId } from './controls';
import { formatBuffTargetAmount, formatMergedEffectParts } from './describe';
import { buffDisplayName, buffStatLabel } from './labels';
import type { BuffAutoScale, BuffRecipientScope, CalculatorBuff } from './types';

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

export type BuffFieldWithLabel = CalculatorFactField & { label: string };

const subjectKey = (subject: FactSubject | undefined, ownerId: string) =>
  JSON.stringify(subject ?? { kind: 'actor', id: ownerId });

const fieldId = (field: { key: string; subject?: FactSubject }) =>
  JSON.stringify([field.subject, field.key]);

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
  const raw = statKey === 'whiteAttack' ? panel.baseStats?.attack
    : statKey === 'whiteHp' ? panel.baseStats?.hp
    : statKey === 'whiteDefense' ? panel.baseStats?.defense
    : panel.stats[statKey];
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : undefined;
}

function formatAutoReadoutValue(statKey: BuffAutoScale['statKey'], value: number): string {
  if (statKey === 'energyRecharge') return `${fmtAutoNum(value * 100, 1)}%`;
  return fmtAutoNum(value, value >= 100 ? 0 : 1);
}

function conditionalMatches(
  cond: NonNullable<BuffAutoScale['conditionalRate']>,
  current: DamageRequest | undefined,
  ownerId: string,
): boolean {
  if (!current) return false;
  const val = calculatorFactValue(current, cond.factKey, ownerId);
  if (typeof val !== 'number') return false;
  if (cond.relation === 'lt') return val < cond.threshold;
  if (cond.relation === 'lte') return val <= cond.threshold;
  if (cond.relation === 'gt') return val > cond.threshold;
  if (cond.relation === 'gte') return val >= cond.threshold;
  return val === cond.threshold;
}

function computeAutoScaleValue(
  autoScale: BuffAutoScale,
  statValue: number,
  current?: DamageRequest,
  ownerId = '',
): number {
  if (autoScale.kind === 'product') {
    const extra = autoScale.conditionalRate && conditionalMatches(autoScale.conditionalRate, current, ownerId)
      ? autoScale.conditionalRate.extraRate
      : 0;
    return statValue * (autoScale.rate + extra);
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
  const cleanTarget = target.replace(/^attribute\./, '');
  const statLabel = buffStatLabel(cleanTarget);
  if (isMultiplier) {
    const capTag = cap !== undefined
      ? (Math.abs(value - cap) < 1e-6 ? '（已达上限）' : `（上限 ×${fmtAutoNum(cap, 3)}）`)
      : '';
    return `${statLabel} ×${fmtAutoNum(value, 3)}${capTag}`;
  }
  const sign = value >= 0 ? '+' : '-';
  if (isPercent) {
    const capTag = cap !== undefined
      ? (Math.abs(value - cap) < 1e-6 ? '（已达上限）' : `（上限 ${fmtAutoNum(Math.abs(cap) * 100, 2)}%）`)
      : '';
    return `${statLabel} ${sign}${fmtAutoNum(Math.abs(value) * 100, 2)}%${capTag}`;
  }
  const capTag = cap !== undefined
    ? (Math.abs(value - cap) < 1e-6 ? '（已达上限）' : `（上限 ${fmtAutoNum(Math.abs(cap), 1)}）`)
    : '';
  return `${statLabel} ${sign}${fmtAutoNum(Math.abs(value), 1)}${capTag}`;
}

function resolveAutoValue(
  item: CalculatorBuff,
  realResult?: DamageResult,
  ownerPanel?: AttributePanel,
  current?: DamageRequest,
): { valueText?: string; readouts: { label: string; value: string }[] } {
  const parts = item.effectParts ?? [];
  const autoParts = parts.filter(part => Boolean(part.autoScale));
  if (!autoParts.length) return { readouts: [] };

  const readouts: { label: string; value: string }[] = [];
  const seenLabels = new Set<string>();
  for (const part of autoParts) {
    const auto = part.autoScale!;
    const statValue = readPanelStat(ownerPanel, auto.statKey);
    if (statValue === undefined) continue;
    const readoutLabel = autoReadoutLabels[auto.statKey];
    if (seenLabels.has(readoutLabel)) continue;
    seenLabels.add(readoutLabel);
    readouts.push({ label: readoutLabel, value: formatAutoReadoutValue(auto.statKey, statValue) });
  }

  const liveByTarget = new Map<string, { value: number; unit?: string }>();
  if (realResult?.panel.effectValues?.length) {
    const nullFallbackId = nullSourceInstanceId(item.id) ? undefined : item.id;
    for (const entry of realResult.panel.effectValues) {
      const matches = entry.instanceId === item.id
        || (Boolean(item.checked || item.guaranteedTrigger) && nullFallbackId !== undefined && nullSourceInstanceId(entry.instanceId) === nullFallbackId);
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

    const hasConditional = targetParts.some(p => Boolean(p.autoScale?.conditionalRate));
    const live = liveByTarget.get(target);
    let computed: number | undefined = hasConditional ? undefined : live?.value;
    if (computed === undefined) {
      let sum = 0;
      let any = false;
      for (const p of targetParts) {
        if (!p.autoScale) continue;
        const statValue = readPanelStat(ownerPanel, p.autoScale.statKey);
        if (statValue === undefined) continue;
        sum += computeAutoScaleValue(p.autoScale, statValue, current, item.ownerId);
        any = true;
      }
      if (any) computed = sum;
    }
    if (computed === undefined) computed = live?.value;

    if (computed === undefined) {
      for (const p of targetParts) {
        if (!segments.includes(p.text)) segments.push(p.text);
      }
      continue;
    }

    const isPercent = !firstAuto.isMultiplier && (live?.unit ? live.unit === 'scalar' : firstAuto.outputUnit === 'scalar');
    segments.push(formatAutoEffectSegment(target, computed, firstAuto.isMultiplier, isPercent, firstAuto.cap));
  }

  return { valueText: segments.join('；'), readouts };
}

function compactTierValue(description: string): string {
  const idx = description.search(/\s[+\-×]/);
  return idx >= 0 ? description.slice(idx + 1).trim() : description;
}

function cleanCardFieldLabel(field: BuffFieldWithLabel, cardOwnerId: string, cardOwnerName: string): string {
  let text = field.label.replace(/\s*·\s*/g, ' ').trim();
  const prefixes = [cardOwnerName + ' ', '本击 ', '队伍 '];
  for (const prefix of prefixes) {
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
  const fSubj = subjectKey(field.subject, item.ownerId);
  if (item.toggleFact && item.toggleFact === field.key && subjectKey(item.toggleSubject, item.ownerId) === fSubj) {
    return true;
  }
  if (field.type.kind === 'boolean') {
    if (['onField', 'shielded'].includes(field.key) && item.requirements.some(r => r.key === field.key && subjectKey(r.subject, item.ownerId) === fSubj)) {
      return true;
    }
    if (item.requirements.some(r => r.value.kind === 'boolean' && r.key === field.key && subjectKey(r.subject, item.ownerId) === fSubj)) {
      return true;
    }
    if (item.anyRequirements?.some(group => group.some(branch => branch.some(r =>
      r.value.kind === 'boolean' && r.key === field.key && subjectKey(r.subject, item.ownerId) === fSubj)))) {
      return true;
    }
  }
  if (field.type.kind === 'enum') {
    if (item.requirements.some(r => r.value.kind === 'enum' && r.key === field.key && subjectKey(r.subject, item.ownerId) === fSubj)) {
      return true;
    }
  }
  if (field.type.kind === 'quantity' && !item.stacks) {
    if (item.requirements.some(r => r.value.kind === 'quantity' && r.key === field.key && subjectKey(r.subject, item.ownerId) === fSubj)) {
      return true;
    }
  }
  return false;
}

function buildAdditiveCountTiers(
  item: CalculatorBuff,
  current: DamageRequest,
  checked: boolean,
): {
  tiers: BuffCardTier[];
  activeTierId?: string;
  defaultTierId: string;
  valueText: string;
  excludedFieldId: string;
} | undefined {
  const specs = item.modifierSpecs;
  const optReqs = item.optionalRequirements;
  if (!specs || specs.length < 2 || !optReqs || optReqs.length !== 1) return undefined;
  const countReq = optReqs[0];
  if (countReq.value.kind !== 'quantity' || countReq.value.unit !== 'count') return undefined;
  const threshold = Number(countReq.value.value);
  if (!Number.isFinite(threshold) || threshold < 2) return undefined;

  const target = specs[0].target;
  const firstUnit = specs[0].part.unit;
  if (!firstUnit || specs[0].part.numericValue === undefined || target === 'target.ordinaryDamageReduction') return undefined;
  if (specs.some(spec => spec.target !== target || spec.part.autoScale || spec.part.numericValue === undefined || spec.part.unit !== firstUnit)) {
    return undefined;
  }

  const reqSubject = countReq.subject ?? { kind: 'actor' as const, id: item.ownerId };
  const reqSubjectKey = JSON.stringify(reqSubject);
  const isTargetCountReq = (req: CalculatorFactSetting) =>
    req.key === countReq.key
    && subjectKey(req.subject, item.ownerId) === reqSubjectKey
    && req.value.kind === 'quantity'
    && req.value.unit === 'count'
    && Number(req.value.value) === threshold;

  const baseSpecs = specs.filter(spec => !spec.requirements.some(isTargetCountReq));
  const extraSpecs = specs.filter(spec => spec.requirements.some(isTargetCountReq));
  if (!baseSpecs.length || !extraSpecs.length) return undefined;

  const baseSum = baseSpecs.reduce((sum, spec) => sum + spec.part.numericValue!, 0);
  const fullSum = baseSum + extraSpecs.reduce((sum, spec) => sum + spec.part.numericValue!, 0);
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
  const tiers = [baseTier, fullTier];
  const currentCount = Number(buffFactValue(item, current, countReq.key, reqSubject));
  const activeTier = checked ? (currentCount >= threshold ? fullTier : baseTier) : undefined;

  return {
    tiers,
    activeTierId: activeTier?.id,
    defaultTierId: fullTier.id,
    valueText: activeTier ? activeTier.summary : `${baseSummary}（满层 ${fullCompact}）`,
    excludedFieldId: JSON.stringify([reqSubject, countReq.key]),
  };
}

function buildExclusiveCountTiers(
  item: CalculatorBuff,
  current: DamageRequest,
  checked: boolean,
): {
  tiers: BuffCardTier[];
  activeTierId?: string;
  defaultTierId: string;
  valueText: string;
  excludedFieldId: string;
} | undefined {
  const specs = item.modifierSpecs;
  if (!specs || specs.length < 2) return undefined;

  const reqSig = (req: CalculatorFactSetting) => JSON.stringify([req.subject ?? null, req.key, req.value]);
  const commonSigs = new Set(item.requirements.map(reqSig));
  const extras = specs.map(spec => spec.requirements.filter(req => !commonSigs.has(reqSig(req))));
  if (!extras.every(list =>
    list.length === 1
    && list[0].value.kind === 'quantity'
    && list[0].value.unit === 'count'
    && Number(list[0].value.value) >= 1)) {
    return undefined;
  }

  const firstReq = extras[0][0];
  const reqSubject = firstReq.subject ?? { kind: 'actor' as const, id: item.ownerId };
  const reqSubjectKey = JSON.stringify(reqSubject);
  if (!extras.every(list => list[0].key === firstReq.key && subjectKey(list[0].subject, item.ownerId) === reqSubjectKey)) {
    return undefined;
  }

  const tierField = item.fields.find(f => f.key === firstReq.key && subjectKey(f.subject, item.ownerId) === reqSubjectKey);
  if (!tierField) return undefined;

  const grouped = new Map<number, { req: CalculatorFactSetting; specs: NonNullable<CalculatorBuff['modifierSpecs']> }>();
  for (let i = 0; i < specs.length; i++) {
    const req = extras[i][0];
    const count = Number(req.value.value);
    const entry = grouped.get(count);
    if (entry) entry.specs.push(specs[i]);
    else grouped.set(count, { req, specs: [specs[i]] });
  }
  if (grouped.size < 2) return undefined;

  const unitWord = tierField.label?.includes('阶') ? '阶' : '层';
  const maxLabel = unitWord === '阶' ? '满阶' : '满层';
  const sameTarget = new Set(specs.map(s => s.target)).size === 1;

  const sorted = [...grouped.entries()].sort((a, b) => a[0] - b[0]);
  const tiers: BuffCardTier[] = sorted.map(([count, { req, specs: groupSpecs }]) => {
    const summary = formatMergedEffectParts(groupSpecs.map(s => s.part));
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
  const defaultTierId = tiers.at(-1)!.id;
  const firstTier = tiers[0];
  const lastTier = tiers.at(-1)!;
  const valueText = activeTier
    ? activeTier.summary
    : sameTarget
      ? `${firstTier.summary}（${maxLabel} ${compactTierValue(lastTier.summary)}）`
      : tiers.map(t => t.label).join(' / ');

  return {
    tiers,
    activeTierId: activeTier?.id,
    defaultTierId,
    valueText,
    excludedFieldId: JSON.stringify([reqSubject, firstReq.key]),
  };
}

function detectTierCountReq(item: CalculatorBuff): CalculatorFactSetting | undefined {
  const candidates = item.requirements.filter(req =>
    req.value.kind === 'quantity'
    && req.value.unit === 'count'
    && Number(req.value.value) >= 1
    && item.fields.some(f => f.key === req.key && subjectKey(f.subject, item.ownerId) === subjectKey(req.subject, item.ownerId)),
  );
  return candidates.length === 1 ? candidates[0] : undefined;
}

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
}): CalculatorBuffGroup[] {
  const { choices, current, changes, fields, hitOwnerId, actorNames, initialOrder, realResult, actorPanels } = options;
  const fieldLookup = new Map<string, BuffFieldWithLabel>(fields.map(field => [fieldId(field), field]));
  const usedIds = new Set<string>();
  const cards: CalculatorBuffCard[] = [];

  const isChecked = (item: CalculatorBuff) => calculatorBuffChecked(item, current, changes.get(item.id));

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
