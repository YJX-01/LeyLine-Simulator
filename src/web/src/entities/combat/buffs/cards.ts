import {
  buffConditionsMet,
  buffFactValue,
  calculatorBuffChecked,
  calculatorEffectControls,
  calculatorFactValue,
  calculatorFieldKey,
  compareNumericRelation,
  derivedTeamFactKeys,
  disableCalculatorBuff,
  enableCalculatorBuff,
  mergeEvaluationChoices,
  setCalculatorFact,
  withCurrentConditions,
  type CalculatorBuffEvaluationEntry,
  type CalculatorFactField,
  type CalculatorFactSetting,
} from '@leyline/engine';
import type { AttributePanel, CombatConditions, DamageRequest, DamageResult, FactSubject, Value } from '@leyline/schema';
import { stripRichText } from '../../../shared/lib/rich-text';
import { buffEnumLabel } from '../../../shared/lib/workbench-labels';
import {
  applyCategoryPrefixesToParts,
  describeBuffEffectPart,
  extractNegatedRequirements,
  filterGrantsByTeamContext,
  formatMergedEffectParts,
  type RankReader,
  type TeamContext,
} from './describe';
import type { GrantWithBuild } from './grant-meta';
import { buffDisplayName, buffFactNames, buffStatLabel, formatCompactFactLabel, isRatioBuffFact } from './labels';
import type { BuffAutoScale, BuffModifierSpec, CalculatorBuff } from './labels';
import { formatBuffTargetAmount, formatEffectValue, resolveLiveBuffTargets } from './readouts';

type BuffFieldWithLabel = CalculatorFactField & { label: string };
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

interface TimelineBuffTierOption {
  id: string;
  label: string;
  summary: string;
  facts: CalculatorFactSetting[];
}

interface TimelineBuffGrantSummary {
  valueText: string;
  ruleSummary: string;
  tiers?: TimelineBuffTierOption[];
  activeTierId?: string;
  tierStatusLabel?: string;
  formulaHints: string[];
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
  fields: (BuffFieldWithLabel & { displayLabel: string; displayTooltip?: string })[];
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
const COMPACT_TIER_FACT_LABELS: Readonly<Record<string, string>> = {
  fullMoonsign: '满辉',
  hexereiSecretRite: '魔导',
  onField: '前台',
  'aether-pyro.recipientNightsoul': '夜魂加持',
  'lumine-pyro.recipientNightsoul': '夜魂加持',
};
const ACTIVE_STATUS_FACT_LABELS: Readonly<Record<string, string>> = {
  hexereiSecretRite: '魔导·秘仪',
};
const compactTierValue = (description: string): string => {
  const idx = description.search(/\s[+\-×]/);
  return idx >= 0 ? description.slice(idx + 1).trim() : description;
};
const fallbackTierText = (
  tiers: readonly { label: string; summary: string }[],
  sameTarget: boolean,
  fullLabel = '满层',
): string => (sameTarget
  ? `${tiers[0].summary}（${fullLabel} ${compactTierValue(tiers.at(-1)!.summary)}）`
  : tiers.map(t => t.label).join(' / '));
const formatTierPairSummary = (
  baseSummary: string,
  fullSummary: string,
  fullLabel: string,
  sameTarget: boolean,
): string => {
  if (!baseSummary || !fullSummary || baseSummary === fullSummary) return fullSummary || baseSummary;
  if (sameTarget) return `${baseSummary}（${fullLabel} ${compactTierValue(fullSummary)}）`;
  const baseSegments = baseSummary.split('；');
  const fullSegments = fullSummary.split('；');
  if (baseSegments.length === fullSegments.length) {
    const fullValues = fullSegments.map(compactTierValue);
    if (fullValues.every(v => v === fullValues[0]) && fullValues[0] !== fullSegments[0]) {
      return `${baseSummary}（${fullLabel} ${fullValues[0]}）`;
    }
  }
  return `${baseSummary} / ${fullLabel}：${fullSummary}`;
};

const AUTO_READOUT_LABELS: Record<BuffAutoScale['statKey'], string> = {
  whiteAttack: '基础攻击力',
  whiteHp: '基础生命值',
  whiteDefense: '基础防御力',
  attack: '当前攻击力',
  hp: '当前生命值',
  defense: '当前防御力',
  elementalMastery: '当前元素精通',
  energyRecharge: '当前充能效率',
};

const ORIGIN_BY_CATEGORY: Record<string, BuffOriginFilter> = {
  weapon: 'weapon', artifact: 'artifact', resonance: 'public', gleam: 'public', scene: 'public',
};

const isPublicCard = (card: CalculatorBuffCard) => ORIGIN_BY_CATEGORY[card.primary.category ?? ''] === 'public';

function readPanelStat(panel: AttributePanel | undefined, statKey: BuffAutoScale['statKey']): number | undefined {
  if (!panel) return undefined;
  const raw = statKey === 'whiteAttack' ? panel.baseStats?.attack
    : statKey === 'whiteHp' ? panel.baseStats?.hp
      : statKey === 'whiteDefense' ? panel.baseStats?.defense : panel.stats[statKey];
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : undefined;
}

function computeAutoScaleValue(autoScale: BuffAutoScale, statValue: number, current?: DamageRequest, ownerId = ''): number {
  if (autoScale.kind === 'product') {
    const cond = autoScale.conditionalRate;
    const val = cond && current ? calculatorFactValue(current, cond.factKey, ownerId) : undefined;
    const matched = cond && typeof val === 'number' && compareNumericRelation(val, cond.relation, cond.threshold);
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
  categoryPrefix?: string,
): string {
  const statLabel = `${categoryPrefix ?? ''}${buffStatLabel(target.replace(/^attribute\./, ''))}`;
  const atCap = cap !== undefined && Math.abs(value - cap) < 1e-6;
  const capSuffix = (capText: string) => cap === undefined ? '' : atCap ? '（已达上限）' : `（上限 ${capText}）`;
  const formatted = formatEffectValue(target, value, isPercent ? 'scalar' : 'number', {
    signed: true,
    signedZero: true,
    compactMultiplier: true,
    maxDigits: isMultiplier ? 3 : 1,
    pctDigits: 2,
  });
  const capText = cap === undefined
    ? ''
    : formatEffectValue(target, cap, isPercent ? 'scalar' : 'number', {
      compactMultiplier: true,
      maxDigits: isMultiplier ? 3 : 1,
      pctDigits: 2,
    });
  return `${statLabel} ${formatted}${capSuffix(capText)}`;
}

function resolveAutoValue(item: CalculatorBuff, realResult?: DamageResult, ownerPanel?: AttributePanel, current?: DamageRequest) {
  const parts = item.effectParts ?? [];
  const autoParts = parts.filter(part => Boolean(part.autoScale));
  if (!autoParts.length) return { readouts: [] as { label: string; value: string }[] };

  const readouts: { label: string; value: string }[] = [];
  const seenLabels = new Set<string>();
  for (const part of autoParts) {
    const auto = part.autoScale!;
    const statValue = readPanelStat(ownerPanel, auto.statKey);
    const label = AUTO_READOUT_LABELS[auto.statKey];
    if (statValue === undefined || seenLabels.has(label)) continue;
    seenLabels.add(label);
    readouts.push({ label, value: auto.statKey === 'energyRecharge' ? `${fmtAutoNum(statValue * 100, 1)}%` : fmtAutoNum(statValue, statValue >= 100 ? 0 : 1) });
  }

  const liveByTarget = resolveLiveBuffTargets(realResult, item);
  const partsByKey = new Map<string, typeof parts>();
  const hasDistinctPrefixesByTarget = new Map<string, Set<string>>();
  for (const part of parts) {
    const prefixSet = hasDistinctPrefixesByTarget.get(part.target) ?? new Set<string>();
    prefixSet.add(part.categoryPrefix ?? '');
    hasDistinctPrefixesByTarget.set(part.target, prefixSet);
    const key = part.categoryPrefix ? `${part.target}|${part.categoryPrefix}` : part.target;
    const list = partsByKey.get(key) ?? [];
    list.push(part);
    partsByKey.set(key, list);
  }
  const segments: string[] = [];
  const pushTexts = (targetParts: typeof parts) => {
    for (const p of targetParts) if (!segments.includes(p.text)) segments.push(p.text);
  };
  for (const targetParts of partsByKey.values()) {
    const target = targetParts[0].target;
    const categoryPrefix = targetParts[0].categoryPrefix;
    const firstAuto = targetParts.find(p => p.autoScale)?.autoScale;
    if (!firstAuto) {
      pushTexts(targetParts);
      continue;
    }
    const splitByCategory = (hasDistinctPrefixesByTarget.get(target)?.size ?? 0) > 1;
    const live = splitByCategory ? undefined : liveByTarget.get(target);
    let computed = targetParts.some(p => Boolean(p.autoScale?.conditionalRate)) ? undefined : live?.value;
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
    if (computed === undefined) pushTexts(targetParts);
    else {
      const isPercent = !firstAuto.isMultiplier && (live?.unit ? live.unit === 'scalar' : firstAuto.outputUnit === 'scalar');
      segments.push(formatAutoEffectSegment(target, computed, firstAuto.isMultiplier, isPercent, firstAuto.cap, categoryPrefix));
    }
  }
  return { valueText: segments.join('；'), readouts };
}

function isFieldControlledByToggle(item: Pick<CalculatorBuff, 'ownerId' | 'controls'>, field: CalculatorFactField): boolean {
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
    return requirements.some(r => matches(r, 'enum')) || Boolean(optionalRequirements?.some(r => matches(r, 'enum')));
  }
  return field.type.kind === 'quantity' && !stacks && requirements.some(r => matches(r, 'quantity'));
}

/** Filter out trigger, derived-team, excluded, and toggle-controlled fact fields using both key and subject. */
export function filterEditableBuffFields(
  fields: readonly CalculatorFactField[],
  ownerItems: readonly Pick<CalculatorBuff, 'ownerId' | 'controls'>[],
  excludedFieldIds?: ReadonlySet<string>,
): CalculatorFactField[] {
  const seen = new Set<string>();
  const out: CalculatorFactField[] = [];
  for (const field of fields) {
    if (field.fromTrigger) continue;
    const id = fieldId(field);
    if (excludedFieldIds?.has(id) || seen.has(id)) continue;
    if (field.subject?.kind === 'team' && derivedTeamFactKeys.has(field.key)) continue;
    if (ownerItems.some(item => isFieldControlledByToggle(item, field))) continue;
    seen.add(id);
    out.push(field);
  }
  return out;
}

function resolveCardFields(
  items: readonly CalculatorBuff[],
  fieldLookup: ReadonlyMap<string, BuffFieldWithLabel>,
  ownerName: string,
  hitOwnerName: string | undefined,
  excludedFieldIds?: ReadonlySet<string>,
) {
  const stripPrefixes = [ownerName, hitOwnerName, '本击', '队伍'];
  return filterEditableBuffFields(items.flatMap(i => i.controls.fields), items, excludedFieldIds)
    .map(raw => ({ raw, lookedUp: fieldLookup.get(fieldId(raw)) }))
    .filter((entry): entry is { raw: CalculatorFactField; lookedUp: BuffFieldWithLabel } => Boolean(entry.lookedUp))
    .map(({ raw, lookedUp }) => {
      const isRatio = isRatioBuffFact(lookedUp.key, lookedUp.type, raw.label ?? lookedUp.label);
      const formatted = formatCompactFactLabel({
        key: lookedUp.key,
        metaLabel: raw.label,
        fallback: lookedUp.label,
        stripPrefixes,
        isRatio,
      });
      return {
        ...lookedUp,
        displayLabel: formatted.label,
        ...(formatted.tooltip ? { displayTooltip: formatted.tooltip } : {}),
      };
    });
}

interface ResolvedTierOption {
  id: string;
  label: string;
  summary: string;
  facts: CalculatorFactSetting[];
}

interface ResolvedModifierTiers {
  tiers: ResolvedTierOption[];
  activeTierId?: string;
  defaultTierId: string;
  valueText: string;
  ruleSummary: string;
  tierStatusLabel?: string;
  excludedFieldIds: Set<string>;
}

const isSpecialOptKey = (key: string) => ['onField', 'shielded', 'hpRatio', 'radiance'].includes(key);

function tierFactShortLabel(key: string, fieldLabel?: string, forStatus = false, useCompactDict = false): string {
  if (useCompactDict && forStatus && Object.hasOwn(ACTIVE_STATUS_FACT_LABELS, key)) return ACTIVE_STATUS_FACT_LABELS[key];
  if (useCompactDict && Object.hasOwn(COMPACT_TIER_FACT_LABELS, key)) return COMPACT_TIER_FACT_LABELS[key];
  return (buffFactNames[key] ?? fieldLabel ?? '').replace(/（[^）]*）/g, '').trim();
}

function buildResolvedCountTier(
  idPrefix: string,
  count: number,
  unitWord: string,
  summary: string,
  key: string,
  subject: FactSubject,
  value: Value,
  sameTarget: boolean,
): ResolvedTierOption {
  const compact = compactTierValue(summary);
  const label = sameTarget && compact !== summary
    ? `${count}${unitWord} ${compact}`
    : summary.includes(`${count}${unitWord}`) ? summary : `${count}${unitWord} ${summary}`;
  return { id: `${idPrefix}:tier:${count}`, label, summary, facts: [{ key, subject, value }] };
}

function resolveModifierTiers(input: {
  id: string;
  ownerId: string;
  specs: readonly BuffModifierSpec[];
  controls: CalculatorBuff['controls'];
  readFact: (key: string, subject: FactSubject) => string | number | boolean | undefined;
  checked: boolean;
  allChoices?: readonly CalculatorBuff[];
  includeDerivedTeamTiers?: boolean;
}): ResolvedModifierTiers | undefined {
  const { id, ownerId, specs, controls, readFact, checked, allChoices = [], includeDerivedTeamTiers = false } = input;
  if (specs.length < 2) return undefined;
  const normReqSig = (r: CalculatorFactSetting) => JSON.stringify([subjectKey(r.subject, ownerId), r.key, r.value]);
  const reqKeySig = (key: string, subject: FactSubject | undefined, fallbackOwner = ownerId) =>
    JSON.stringify([subjectKey(subject, fallbackOwner), key]);
  const findField = (r: CalculatorFactSetting) =>
    controls.fields.find(f => f.key === r.key && subjectKey(f.subject, ownerId) === subjectKey(r.subject, ownerId));
  const targetSig = (s: BuffModifierSpec) => `${s.target}|${s.part.categoryPrefix ?? ''}`;
  const specCommonReqs = specs[0].requirements.filter(r => specs.every(s => s.requirements.some(x => normReqSig(x) === normReqSig(r))));
  const commonNormSigs = new Set(specCommonReqs.map(normReqSig));
  const optReqs = controls.optionalRequirements;

  // 1) Threshold count tier (e.g. 1 stack base + bonus at N stacks).
  if (optReqs?.length === 1 && optReqs[0].value.kind === 'quantity' && optReqs[0].value.unit === 'count') {
    const countReq = optReqs[0];
    const threshold = Number(countReq.value.value);
    const target = specs[0].target;
    const firstUnit = specs[0].part.unit;
    const compatible = Number.isFinite(threshold) && threshold >= 2 && firstUnit && specs[0].part.numericValue !== undefined
      && target !== 'target.ordinaryDamageReduction'
      && !specs.some(s => s.target !== target || s.part.autoScale || s.part.numericValue === undefined || s.part.unit !== firstUnit);
    if (compatible) {
      const reqSubject = countReq.subject ?? { kind: 'actor' as const, id: ownerId };
      const reqSubjKey = JSON.stringify(reqSubject);
      const isMatch = (r: CalculatorFactSetting) =>
        r.key === countReq.key && subjectKey(r.subject, ownerId) === reqSubjKey
        && r.value.kind === 'quantity' && r.value.unit === 'count' && Number(r.value.value) === threshold;
      const baseSpecs = specs.filter(s => !s.requirements.some(isMatch));
      const extraSpecs = specs.filter(s => s.requirements.some(isMatch));
      if (baseSpecs.length && extraSpecs.length) {
        const baseSum = baseSpecs.reduce((s, x) => s + x.part.numericValue!, 0);
        const fullSum = baseSum + extraSpecs.reduce((s, x) => s + x.part.numericValue!, 0);
        const baseTier = buildResolvedCountTier(id, 1, '层', formatBuffTargetAmount(target, baseSum, firstUnit), countReq.key, reqSubject, { kind: 'quantity', unit: 'count', value: 1 }, true);
        const fullTier = buildResolvedCountTier(id, threshold, '层', formatBuffTargetAmount(target, fullSum, firstUnit), countReq.key, reqSubject, countReq.value, true);
        const curCount = Number(readFact(countReq.key, reqSubject));
        const activeTier = checked ? (curCount >= threshold ? fullTier : baseTier) : undefined;
        const ruleSummary = fallbackTierText([baseTier, fullTier], true);
        return {
          tiers: [baseTier, fullTier],
          activeTierId: activeTier?.id,
          defaultTierId: fullTier.id,
          valueText: activeTier ? activeTier.summary : ruleSummary,
          ruleSummary,
          ...(activeTier ? { tierStatusLabel: `${activeTier === fullTier ? threshold : 1}层` } : {}),
          excludedFieldIds: new Set([JSON.stringify([reqSubject, countReq.key])]),
        };
      }
    }
  }

  // 2) Boolean / enum optional tier OR complementary boolean pair (e.g. `not(flag)` vs `flag`).
  let tierOptReqs = optReqs;
  if (!tierOptReqs?.length) {
    const seenByKey = new Map<string, { pos?: CalculatorFactSetting; neg?: CalculatorFactSetting }>();
    for (const s of specs) {
      for (const r of s.requirements) {
        if (r.value.kind !== 'boolean' || commonNormSigs.has(normReqSig(r))) continue;
        const k = reqKeySig(r.key, r.subject);
        const slot = seenByKey.get(k) ?? {};
        if (r.value.value) slot.pos ??= r;
        else slot.neg ??= r;
        seenByKey.set(k, slot);
      }
    }
    const complementary = [...seenByKey.values()].flatMap(slot => (slot.pos && slot.neg ? [slot.pos] : []));
    if (complementary.length) tierOptReqs = complementary;
  }
  const boolOptReqs = tierOptReqs?.filter(r => r.value.kind === 'boolean') ?? [];
  const isOptAllowed = (r: CalculatorFactSetting) =>
    (r.value.kind === 'boolean' || r.value.kind === 'enum')
    && (includeDerivedTeamTiers || !(r.subject?.kind === 'team' && derivedTeamFactKeys.has(r.key)))
    && !isSpecialOptKey(r.key);
  if (
    tierOptReqs?.length
    && boolOptReqs.length > 0
    && tierOptReqs.every(isOptAllowed)
    && (includeDerivedTeamTiers || (boolOptReqs.every(r => !findField(r)?.fromTrigger) && boolOptReqs.some(r => Boolean(findField(r)))))
  ) {
    const optNormSigs = new Set(tierOptReqs.map(normReqSig));
    const negatedOptSigs = new Set(
      tierOptReqs.filter(r => r.value.kind === 'boolean').map(r => normReqSig({ ...r, value: { kind: 'boolean', value: !r.value.value } })),
    );
    const fullActiveSigs = new Set([...commonNormSigs, ...optNormSigs]);
    const isExcludedInFull = (s: BuffModifierSpec) =>
      s.requirements.some(r => negatedOptSigs.has(normReqSig(r)))
      || Boolean(s.excludedBy?.some(group => group.every(r => fullActiveSigs.has(normReqSig(r)))));
    const baseSpecs = specs.filter(s => !s.requirements.some(r => optNormSigs.has(normReqSig(r))));
    const extraSpecs = specs.filter(s => s.requirements.some(r => optNormSigs.has(normReqSig(r))));
    const extraClean = extraSpecs.every(s => s.requirements.every(r => commonNormSigs.has(normReqSig(r)) || optNormSigs.has(normReqSig(r))));
    const fullSpecs = [...baseSpecs.filter(s => !isExcludedInFull(s)), ...extraSpecs];
    if (baseSpecs.length && extraSpecs.length && extraClean) {
      const baseSummary = formatMergedEffectParts(baseSpecs.map(s => s.part), { sumAdditive: true });
      const fullSummary = formatMergedEffectParts(fullSpecs.map(s => s.part), { sumAdditive: true });
      if (baseSummary && fullSummary && baseSummary !== fullSummary) {
        const sameTarget = new Set(specs.map(targetSig)).size === 1;
        const enumReq = tierOptReqs.find(r => r.value.kind === 'enum');
        const boolShortLabels = boolOptReqs.map(r => tierFactShortLabel(r.key, findField(r)?.label, false, includeDerivedTeamTiers));
        const combinedBoolLabel = boolShortLabels.every(s => s.length >= 1 && s.length <= 4) ? boolShortLabels.join('') : '';
        const statusBoolLabels = boolOptReqs.map(r => tierFactShortLabel(r.key, findField(r)?.label, true, includeDerivedTeamTiers));
        const combinedStatusLabel = statusBoolLabels.every(Boolean) ? statusBoolLabels.join('') : '';
        const enumLabel = enumReq ? buffEnumLabel(String(enumReq.value.value)) : '';
        const fullLabel = enumLabel
          ? (combinedBoolLabel ? `${enumLabel}${combinedBoolLabel}` : `${enumLabel}强化`)
          : (combinedBoolLabel && combinedBoolLabel.length <= 6 ? combinedBoolLabel : '强化');
        const activeFullLabel = enumLabel
          ? (combinedStatusLabel ? `${enumLabel}${combinedStatusLabel}` : fullLabel)
          : (combinedStatusLabel || fullLabel);
        const isSharedByOtherChoice = (r: CalculatorFactSetting) => {
          const sig = reqKeySig(r.key, r.subject);
          return allChoices.some(other =>
            other.id !== id
            && !other.disabled
            && (
              (other.controls.toggleFact && reqKeySig(other.controls.toggleFact, other.controls.toggleSubject, other.ownerId) === sig)
              || other.controls.requirements.some(req => reqKeySig(req.key, req.subject, other.ownerId) === sig)
              || Boolean(other.controls.anyRequirements?.some(g => g.some(b => b.some(req => reqKeySig(req.key, req.subject, other.ownerId) === sig))))
            ),
          );
        };
        const editableBoolReqs = boolOptReqs.filter(r => Boolean(findField(r)));
        const unsharedBoolReqs = editableBoolReqs.filter(r => !isSharedByOtherChoice(r));
        const baseDisableReqs = unsharedBoolReqs.length > 0 ? unsharedBoolReqs : (editableBoolReqs.length ? [editableBoolReqs.at(-1)!] : [boolOptReqs.at(-1)!]);
        const compactBase = compactTierValue(baseSummary);
        const compactFull = compactTierValue(fullSummary);
        const baseTier: ResolvedTierOption = {
          id: `${id}:tier:base`,
          label: sameTarget && compactBase !== baseSummary ? `常规 ${compactBase}` : '常规',
          summary: baseSummary,
          facts: baseDisableReqs.map(r => ({ key: r.key, subject: r.subject ?? { kind: 'actor' as const, id: ownerId }, value: { kind: 'boolean' as const, value: !r.value.value } })),
        };
        const fullTier: ResolvedTierOption = {
          id: `${id}:tier:full`,
          label: sameTarget && compactFull !== fullSummary ? `${fullLabel} ${compactFull}` : fullLabel,
          summary: fullSummary,
          facts: tierOptReqs.map(r => ({ key: r.key, subject: r.subject ?? { kind: 'actor' as const, id: ownerId }, value: r.value })),
        };
        const isReqMet = (r: CalculatorFactSetting) => readFact(r.key, r.subject ?? { kind: 'actor', id: ownerId }) === r.value.value;
        const fullActive = tierOptReqs.every(isReqMet);
        const activeTier = checked ? (fullActive ? fullTier : baseTier) : undefined;
        const ruleSummary = formatTierPairSummary(baseSummary, fullSummary, fullLabel, sameTarget);
        let tierStatusLabel: string | undefined;
        if (activeTier) {
          if (fullActive) {
            tierStatusLabel = activeFullLabel;
          } else {
            const hasAnyDefined = tierOptReqs.some(r => readFact(r.key, r.subject ?? { kind: 'actor', id: ownerId }) !== undefined);
            const missing = tierOptReqs.filter(r => !isReqMet(r));
            const missingLabel = (!hasAnyDefined || missing.length === tierOptReqs.length)
              ? fullLabel
              : missing.map(r => tierFactShortLabel(r.key, findField(r)?.label, false, includeDerivedTeamTiers)).join('');
            tierStatusLabel = missingLabel === '魔导'
              ? '常规（非魔导）'
              : missingLabel.length <= 2
                ? `常规（未${missingLabel}）`
                : `常规（未触发${missingLabel}）`;
          }
        }
        return {
          tiers: [baseTier, fullTier],
          activeTierId: activeTier?.id,
          defaultTierId: fullTier.id,
          valueText: activeTier ? activeTier.summary : ruleSummary,
          ruleSummary,
          ...(tierStatusLabel ? { tierStatusLabel } : {}),
          excludedFieldIds: new Set(tierOptReqs.map(r => JSON.stringify([r.subject ?? { kind: 'actor', id: ownerId }, r.key]))),
        };
      }
    }
  }

  // 3) Discrete count tiers (e.g. rank 1..4 / stack 1..3).
  const extras = specs.map(s => s.requirements.filter(r => !commonNormSigs.has(normReqSig(r))));
  if (!extras.every(l => l.length === 1 && l[0].value.kind === 'quantity' && l[0].value.unit === 'count' && Number(l[0].value.value) >= 1)) return undefined;
  const firstReq = extras[0][0];
  const reqSubject = firstReq.subject ?? { kind: 'actor' as const, id: ownerId };
  const reqSubjKey = JSON.stringify(reqSubject);
  if (!extras.every(l => l[0].key === firstReq.key && subjectKey(l[0].subject, ownerId) === reqSubjKey)) return undefined;
  const tierField = controls.fields.find(f => f.key === firstReq.key && subjectKey(f.subject, ownerId) === reqSubjKey);
  if (!tierField) return undefined;
  const grouped = new Map<number, { req: CalculatorFactSetting; specs: BuffModifierSpec[] }>();
  for (let i = 0; i < specs.length; i++) {
    const req = extras[i][0];
    const count = Number(req.value.value);
    const entry = grouped.get(count);
    if (entry) entry.specs.push(specs[i]);
    else grouped.set(count, { req, specs: [specs[i]] });
  }
  if (grouped.size < 2) return undefined;
  const unitWord = tierField.label?.includes('阶') ? '阶' : '层';
  const sameTarget = new Set(specs.map(targetSig)).size === 1;
  const tiers = [...grouped.entries()].sort((a, b) => a[0] - b[0]).map(([count, { req, specs: gs }]) =>
    buildResolvedCountTier(id, count, unitWord, formatMergedEffectParts(gs.map(s => s.part), { sumAdditive: true }), req.key, reqSubject, req.value, sameTarget));
  const currentCount = Number(readFact(firstReq.key, reqSubject));
  const activeTier = checked ? tiers.find(t => Number(t.facts[0].value.value) === currentCount) : undefined;
  const ruleSummary = fallbackTierText(tiers, sameTarget, unitWord === '阶' ? '满阶' : '满层');
  return {
    tiers,
    activeTierId: activeTier?.id,
    defaultTierId: tiers.at(-1)!.id,
    valueText: activeTier ? activeTier.summary : ruleSummary,
    ruleSummary,
    ...(activeTier ? { tierStatusLabel: `${currentCount}${unitWord}` } : {}),
    excludedFieldIds: new Set([JSON.stringify([reqSubject, firstReq.key])]),
  };
}

function buildSingleCardTiers(item: CalculatorBuff, current: DamageRequest, checked: boolean, allChoices: readonly CalculatorBuff[]) {
  if (!item.modifierSpecs || item.modifierSpecs.length < 2) return undefined;
  const resolved = resolveModifierTiers({
    id: item.id,
    ownerId: item.ownerId,
    specs: item.modifierSpecs,
    controls: item.controls,
    readFact: (key, subject) => buffFactValue(item, current, key, subject) ?? undefined,
    checked,
    allChoices,
  });
  if (!resolved) return undefined;
  return {
    tiers: resolved.tiers.map<BuffCardTier>(t => ({ ...t, activeItems: [item], inactiveItems: [] })),
    activeTierId: resolved.activeTierId,
    defaultTierId: resolved.defaultTierId,
    valueText: resolved.valueText,
    excludedFieldIds: resolved.excludedFieldIds,
  };
}

/**
 * Unified timeline grant summarizer sharing the engine `calculatorEffectControls` + `mergeEvaluationChoices`
 * pipeline and `resolveModifierTiers` kernel with the damage calculator.
 */
export function summarizeBuffGrantsForTimeline(options: {
  grants: readonly GrantWithBuild[];
  rank: RankReader;
  teamContext?: TeamContext;
  ownerId?: string;
  recipientId?: string;
  activeFacts?: Readonly<Record<string, Value | undefined>>;
  evaluatedText?: string;
}): TimelineBuffGrantSummary {
  const filteredGrants = filterGrantsByTeamContext(options.grants, options.teamContext);
  const rawEntries = filteredGrants.map(grant => ({
    grant,
    part: describeBuffEffectPart(grant.effect, grant.build, grant.entity, options.rank, options.teamContext),
  }));
  const prefixedParts = applyCategoryPrefixesToParts(rawEntries.map(entry => ({ effect: entry.grant.effect, part: entry.part })));
  const formulaHints = [...new Set(prefixedParts.map(p => p.autoScale?.formulaHint).filter((h): h is string => Boolean(h)))];
  const ownerId = options.ownerId ?? options.teamContext?.ownerId ?? '';
  const recipientId = options.recipientId ?? ownerId;

  if (filteredGrants.length >= 2) {
    const evalEntries: CalculatorBuffEvaluationEntry[] = [];
    const specs: BuffModifierSpec[] = [];
    for (let i = 0; i < filteredGrants.length; i++) {
      const { effect, entity, build } = filteredGrants[i];
      const rawControls = calculatorEffectControls(effect, entity.calculation.bundle, ownerId, recipientId, ownerId, build.constellation);
      const controls: CalculatorBuff['controls'] = {
        ...rawControls,
        fields: rawControls.fields.map(f => ({ ...f, label: entity.metadata.facts?.[f.key]?.label ?? buffFactNames[f.key] })),
      };
      const target = effect.target.kind === 'attribute' ? effect.target.attribute.id : effect.target.port;
      const excludedBy = extractNegatedRequirements(effect.predicate, entity.calculation.bundle, ownerId);
      specs.push({
        id: effect.identity.id,
        target,
        requirements: [...controls.requirements],
        ...(excludedBy.length ? { excludedBy } : {}),
        part: prefixedParts[i],
      });
      evalEntries.push({
        id: 'timeline',
        ownerId,
        effect: effect.buff ?? effect.identity,
        target,
        modifiers: [{ id: effect.identity.id, target }],
        checked: false,
        explicit: false,
        disabled: false,
        controls,
      });
    }
    const [merged] = mergeEvaluationChoices(evalEntries);
    const resolved = merged && resolveModifierTiers({
      id: 'timeline',
      ownerId,
      specs,
      controls: merged.controls,
      readFact: key => options.activeFacts?.[key]?.value,
      checked: Boolean(options.activeFacts),
      includeDerivedTeamTiers: true,
    });
    if (resolved) {
      return {
        valueText: options.evaluatedText || resolved.valueText,
        ruleSummary: resolved.ruleSummary,
        tiers: resolved.tiers,
        ...(resolved.activeTierId ? { activeTierId: resolved.activeTierId } : {}),
        ...(resolved.tierStatusLabel ? { tierStatusLabel: resolved.tierStatusLabel } : {}),
        formulaHints,
      };
    }
  }

  const ruleSummary = formatMergedEffectParts(prefixedParts, { sumAdditive: true });
  return {
    valueText: options.evaluatedText || ruleSummary,
    ruleSummary,
    formulaHints,
  };
}

function createCard(base: Omit<CalculatorBuffCard, 'searchText'>): CalculatorBuffCard {
  const searchText = [
    buffDisplayName(base.primary), base.primary.name, base.primary.alias, base.primary.code, base.primary.source,
    base.primary.originTag, base.note ? stripRichText(base.note) : '', base.valueText,
    ...(base.tiers?.flatMap(t => [t.label, t.summary]) ?? []),
  ].filter(Boolean).join(' ').toLowerCase();
  return { ...base, searchText };
}

export const isBuffCardLocked = (card: Pick<CalculatorBuffCard, 'inherent' | 'checked'>): boolean =>
  Boolean(card.inherent && card.checked);

function buildBlizzardCards(choices: readonly CalculatorBuff[], isChecked: (c: CalculatorBuff) => boolean, usedIds: Set<string>, cards: CalculatorBuffCard[]) {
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
    cards.push(createCard({
      key: `tier:${ownerId}:blizzardstrayer`, primary: cryo, items: [cryo, frozen],
      relevant: Boolean(cryo.relevant || frozen.relevant), checked: cryoOn || frozenOn, inherent: false,
      note: cryo.intro || '攻击处于<b>冰附着</b>或<b>冻结</b>状态下的敌人时生效',
      valueText: activeTierId === 'frozen' ? '暴击率 +40%' : activeTierId === 'cryo' ? '暴击率 +20%' : '暴击率 +20%（冻结 +40%）',
      activeTierId, defaultTierId: 'frozen', fields: [],
      tiers: [
        {
          id: 'cryo', label: '冰附着 +20%', summary: '暴击率 +20%', activeItems: [cryo], inactiveItems: [frozen],
          facts: [
            { key: 'aura.cryo', subject: { kind: 'target', id: 'target' }, value: { kind: 'boolean', value: true } },
            { key: 'aura.frozen', subject: { kind: 'target', id: 'target' }, value: { kind: 'boolean', value: false } },
          ],
        },
        {
          id: 'frozen', label: '冻结 +40%', summary: '暴击率 +40%', activeItems: [cryo, frozen], inactiveItems: [],
          facts: [{ key: 'aura.frozen', subject: { kind: 'target', id: 'target' }, value: { kind: 'boolean', value: true } }],
        },
      ],
    }));
  }
}

function buildMultiEntryTierCards(
  choices: readonly CalculatorBuff[],
  isChecked: (c: CalculatorBuff) => boolean,
  fieldLookup: ReadonlyMap<string, BuffFieldWithLabel>,
  actorNames: ReadonlyMap<string, string>,
  hitOwnerName: string | undefined,
  usedIds: Set<string>,
  cards: CalculatorBuffCard[],
) {
  const tierGroups = new Map<string, { item: CalculatorBuff; req: CalculatorFactSetting; count: number }[]>();
  for (const item of choices) {
    if (usedIds.has(item.id)) continue;
    const candidates = item.controls.requirements.filter(
      req => req.value.kind === 'quantity' && req.value.unit === 'count' && Number(req.value.value) >= 1
        && item.controls.fields.some(f => f.key === req.key && subjectKey(f.subject, item.ownerId) === subjectKey(req.subject, item.ownerId)),
    );
    if (candidates.length !== 1) continue;
    const req = candidates[0];
    const key = `${item.ownerId}|${item.source}|${req.key}|${subjectKey(req.subject, item.ownerId)}`;
    const list = tierGroups.get(key) ?? [];
    list.push({ item, req, count: Number(req.value.value) });
    tierGroups.set(key, list);
  }
  for (const [groupKey, entries] of tierGroups) {
    if (entries.length < 2 || new Set(entries.map(e => e.count)).size < 2) continue;
    entries.sort((a, b) => a.count - b.count);
    for (const e of entries) usedIds.add(e.item.id);
    const primary = entries[0].item;
    const sameTarget = new Set(entries.map(e => e.item.target)).size === 1;
    const tiers: BuffCardTier[] = entries.map(({ item, req, count }) => {
      const compact = compactTierValue(item.description);
      return {
        id: item.id, label: sameTarget && compact !== item.description ? `${count}层 ${compact}` : item.description,
        summary: item.description, activeItems: [item], inactiveItems: entries.filter(o => o.item.id !== item.id).map(o => o.item),
        facts: [{ key: req.key, subject: req.subject ?? { kind: 'actor', id: item.ownerId }, value: req.value }],
      };
    });
    const activeEntry = entries.find(({ item }) => isChecked(item));
    const checked = Boolean(activeEntry);
    const excludedFieldIds = new Set([JSON.stringify([entries[0].req.subject ?? { kind: 'actor', id: primary.ownerId }, entries[0].req.key])]);
    cards.push(createCard({
      key: `tier:${groupKey}`, primary, items: entries.map(e => e.item),
      relevant: entries.some(e => e.item.relevant), checked, inherent: false, note: primary.intro || primary.autoNote,
      valueText: activeEntry ? activeEntry.item.description : fallbackTierText(tiers, sameTarget),
      tiers, activeTierId: activeEntry?.item.id,
      defaultTierId: ([...entries].reverse().find(({ item }) => item.relevant) ?? entries.at(-1))!.item.id,
      fields: checked ? resolveCardFields(entries.map(e => e.item), fieldLookup, actorNames.get(primary.ownerId) ?? primary.source, hitOwnerName, excludedFieldIds) : [],
    }));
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
  const { choices, current, changes, fields, hitOwnerId, actorNames, initialOrder, realResult, actorPanels, readonly } = options;
  const fieldLookup = new Map<string, BuffFieldWithLabel>(fields.map(field => [fieldId(field), field]));
  const usedIds = new Set<string>();
  const cards: CalculatorBuffCard[] = [];
  const isChecked = (item: CalculatorBuff) =>
    readonly ? Boolean(item.checked) : calculatorBuffChecked(item, current, changes.get(item.id));

  const hitOwnerName = actorNames.get(hitOwnerId);
  buildBlizzardCards(choices, isChecked, usedIds, cards);
  buildMultiEntryTierCards(choices, isChecked, fieldLookup, actorNames, hitOwnerName, usedIds, cards);

  const condSig = (item: CalculatorBuff) => JSON.stringify([
    item.trigger?.skill ?? null,
    Boolean(item.trigger?.confirm),
    item.controls.requirements.map(r => [r.subject ?? { kind: 'actor', id: item.ownerId }, r.key, r.value]),
    item.controls.anyRequirements ?? null,
    item.controls.hp ?? null,
    item.controls.stacks ?? null,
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
      const sig = condSig(item);
      if (group?.some(o => o.id !== item.id && (o.exclusive?.priority ?? 0) > item.exclusive!.priority && (isChecked(o) || condSig(o) === sig))) continue;
    }
    const checked = isChecked(item);
    const singleTiers = buildSingleCardTiers(item, current, checked, choices);
    const cardFields = checked ? resolveCardFields([item], fieldLookup, actorNames.get(item.ownerId) ?? item.source, hitOwnerName, singleTiers?.excludedFieldIds) : [];
    const auto = resolveAutoValue(item, realResult, actorPanels?.get(item.ownerId), current);
    cards.push(createCard({
      key: item.id, primary: item, items: [item], relevant: Boolean(item.relevant), checked,
      inherent: Boolean(item.inherent && cardFields.length === 0 && !singleTiers),
      note: item.intro || item.autoNote, valueText: singleTiers?.valueText ?? auto.valueText ?? item.description,
      ...(singleTiers ? { tiers: singleTiers.tiers, activeTierId: singleTiers.activeTierId, defaultTierId: singleTiers.defaultTierId } : {}),
      autoReadouts: checked && auto.readouts.length ? auto.readouts : undefined,
      fields: cardFields,
    }));
  }

  cards.sort((a, b) => {
    const ao = initialOrder?.get(a.key);
    const bo = initialOrder?.get(b.key);
    if (ao !== undefined && bo !== undefined) return ao - bo;
    if (ao !== undefined) return -1;
    if (bo !== undefined) return 1;
    return Number(Boolean(b.relevant)) - Number(Boolean(a.relevant)) || Number(Boolean(b.primary.checked)) - Number(Boolean(a.primary.checked));
  });

  const groups: CalculatorBuffGroup[] = [];
  const pushGroup = (id: string, label: string, list: CalculatorBuffCard[], defaultExpanded = list.some(c => c.relevant)) => {
    if (list.length) groups.push({ id, label, defaultExpanded, cards: list });
  };
  const hitOwnerCards = cards.filter(c => c.primary.ownerId === hitOwnerId && !isPublicCard(c));
  pushGroup(`actor:${hitOwnerId}`, actorNames.get(hitOwnerId) ?? hitOwnerCards[0]?.primary.source ?? hitOwnerId, hitOwnerCards, true);
  const teammateGroups = new Map<string, CalculatorBuffCard[]>();
  for (const card of cards) {
    if (card.primary.ownerId === hitOwnerId || isPublicCard(card)) continue;
    const list = teammateGroups.get(card.primary.ownerId) ?? [];
    list.push(card);
    teammateGroups.set(card.primary.ownerId, list);
  }
  for (const [ownerId, ownerCards] of teammateGroups) pushGroup(`actor:${ownerId}`, actorNames.get(ownerId) ?? ownerCards[0].primary.source, ownerCards);
  pushGroup('public', '共鸣与场景', cards.filter(isPublicCard));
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
  const derived = owner && choices.find(choice => choice.ownerId === owner && choice.facts?.derived?.[field.key])?.facts?.derived?.[field.key]?.value;
  const value = local ?? field.inherited?.value ?? (derived ? derived.value : presetValue);
  return isRatioBuffFact(field.key, field.type, field.label) ? Number((Number(value) * 100).toFixed(2)) : value;
}

export const buffCardOrigin = (card: CalculatorBuffCard): BuffOriginFilter =>
  ORIGIN_BY_CATEGORY[card.primary.category ?? ''] ?? 'character';

export const buffCardDuration = (card: CalculatorBuffCard): BuffDurationFilter =>
  card.primary.trigger?.timing || card.primary.trigger?.skill || card.primary.trigger?.confirm ? 'timed' : 'permanent';

function disableBuffItems(card: CalculatorBuffCard, items: readonly CalculatorBuff[], ctx: BuffPickerMutationContext) {
  const excludedIds = new Set(card.items.map(item => item.id));
  for (const item of items) {
    disableCalculatorBuff(item, ctx.draft, ctx.intervals, ctx.actorId, ctx.choices, ctx.changes, ctx.initialCheckedIds, ctx.hitFacts, excludedIds);
  }
}

export function applyBuffCardFieldValue(
  card: CalculatorBuffCard,
  field: Pick<CalculatorFactField, 'key' | 'subject'>,
  value: Value,
  ctx: Pick<BuffPickerMutationContext, 'draft' | 'current' | 'actorId' | 'choices' | 'changes'> & Partial<Pick<BuffPickerMutationContext, 'intervals'>>,
): void {
  setCalculatorFact(ctx.draft, { ...field, value }, card.primary.ownerId || ctx.actorId);
  const latest = ctx.intervals ? withCurrentConditions(ctx.draft, ctx.intervals, ctx.actorId) : ctx.current;
  const targetFieldKey = calculatorFieldKey(field);
  for (const choice of ctx.choices) {
    if (!choice.controls.fields.some(entry => calculatorFieldKey(entry) === targetFieldKey)) continue;
    const met = buffConditionsMet(choice, latest);
    const isToggle = choice.controls.toggleFact === field.key && subjectKey(choice.controls.toggleSubject, choice.ownerId) === subjectKey(field.subject, choice.ownerId);
    const hasManualTrigger = Boolean(choice.trigger?.skill || choice.trigger?.confirm);
    if (isToggle && !hasManualTrigger && !choice.disabled && (!choice.explicit || (!met && (ctx.changes.get(choice.id) ?? choice.checked)))) {
      ctx.changes.set(choice.id, met);
    } else if (!met && ctx.changes.get(choice.id) === true) {
      ctx.changes.delete(choice.id);
    } else if (met && !choice.explicit && !hasManualTrigger && !choice.disabled && !choice.checked && !ctx.changes.has(choice.id) && card.items.some(item => item.id === choice.id)) {
      ctx.changes.set(choice.id, true);
    }
  }
}

export function applyBuffCardTier(card: CalculatorBuffCard, tier: BuffCardTier, ctx: BuffPickerMutationContext): void {
  for (const inactive of tier.inactiveItems) ctx.changes.set(inactive.id, false);
  for (const active of tier.activeItems) {
    enableCalculatorBuff(active, ctx.draft, ctx.intervals, ctx.actorId);
    ctx.changes.set(active.id, true);
  }
  for (const setting of tier.facts) setCalculatorFact(ctx.draft, setting, card.primary.ownerId);
  const latest = withCurrentConditions(ctx.draft, ctx.intervals, ctx.actorId);
  const tierFactIds = new Set(tier.facts.map(s => calculatorFieldKey({ key: s.key, subject: s.subject ?? { kind: 'actor', id: card.primary.ownerId } })));
  for (const choice of ctx.choices) {
    if (!card.items.some(item => item.id === choice.id) && choice.controls.fields.some(e => tierFactIds.has(calculatorFieldKey(e))) && !buffConditionsMet(choice, latest) && ctx.changes.get(choice.id) === true) {
      ctx.changes.delete(choice.id);
    }
  }
  disableBuffItems(card, tier.inactiveItems.filter(inactive => !tier.facts.some(fact => fact.key === inactive.controls.toggleFact)), ctx);
}

export function applyBuffCardToggle(card: CalculatorBuffCard, checked: boolean, ctx: BuffPickerMutationContext): void {
  if (checked) {
    if (card.tiers?.length) {
      applyBuffCardTier(card, card.tiers.find(t => t.id === card.defaultTierId) ?? card.tiers[0], ctx);
      return;
    }
    enableCalculatorBuff(card.primary, ctx.draft, ctx.intervals, ctx.actorId);
    ctx.changes.set(card.primary.id, true);
    return;
  }
  for (const item of card.items) ctx.changes.set(item.id, false);
  disableBuffItems(card, card.items, ctx);
}
