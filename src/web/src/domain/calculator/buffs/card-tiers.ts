import type { DamageRequest, FactSubject } from '@leyline/schema';
import type { CalculatorFactField, CalculatorFactSetting } from '../hits';
import { buffFactValue } from './controls';
import { formatBuffTargetAmount, formatMergedEffectParts } from './describe';
import type { CalculatorBuff } from './types';

export interface BuffCardTier {
  id: string;
  label: string;
  summary: string;
  activeItems: CalculatorBuff[];
  inactiveItems: CalculatorBuff[];
  facts: CalculatorFactSetting[];
}

export type BuffFieldWithLabel = CalculatorFactField & { label: string };

export const subjectKey = (subject: FactSubject | undefined, ownerId: string) =>
  JSON.stringify(subject ?? { kind: 'actor', id: ownerId });

export function compactTierValue(description: string): string {
  const idx = description.search(/\s[+\-×]/);
  return idx >= 0 ? description.slice(idx + 1).trim() : description;
}

export function cleanCardFieldLabel(field: BuffFieldWithLabel, cardOwnerId: string, cardOwnerName: string): string {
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

export function isFieldControlledByToggle(item: CalculatorBuff, field: CalculatorFactField): boolean {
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
    if (item.optionalRequirements?.some(r => r.value.kind === 'enum' && r.key === field.key && subjectKey(r.subject, item.ownerId) === fSubj)) {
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

export function buildAdditiveCountTiers(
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

export function buildExclusiveCountTiers(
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

export function detectTierCountReq(item: CalculatorBuff): CalculatorFactSetting | undefined {
  const candidates = item.requirements.filter(req =>
    req.value.kind === 'quantity'
    && req.value.unit === 'count'
    && Number(req.value.value) >= 1
    && item.fields.some(f => f.key === req.key && subjectKey(f.subject, item.ownerId) === subjectKey(req.subject, item.ownerId)),
  );
  return candidates.length === 1 ? candidates[0] : undefined;
}
