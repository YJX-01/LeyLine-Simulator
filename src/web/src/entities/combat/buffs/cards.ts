import {
  buffConditionsMet,
  buffFactValue,
  calculatorBuffChecked,
  calculatorFactValue,
  calculatorFieldKey,
  compareNumericRelation,
  derivedTeamFactKeys,
  disableCalculatorBuff,
  enableCalculatorBuff,
  nullSourceInstanceId,
  setCalculatorFact,
  withCurrentConditions,
  type CalculatorFactField,
  type CalculatorFactSetting,
} from '@leyline/engine';
import type { AttributePanel, CombatConditions, DamageRequest, DamageResult, FactSubject, Value } from '@leyline/schema';
import { stripRichText } from '../../../shared/lib/rich-text';
import { buffEnumLabel } from '../../../shared/lib/workbench-labels';
import { formatBuffTargetAmount, formatMergedEffectParts } from './describe';
import { buffDisplayName, buffFactNames, buffStatLabel } from './labels';
import type { BuffAutoScale, CalculatorBuff } from './labels';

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
  fields: (BuffFieldWithLabel & { displayLabel: string })[];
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
const compactTierValue = (description: string) => {
  const idx = description.search(/\s[+\-×]/);
  return idx >= 0 ? description.slice(idx + 1).trim() : description;
};
const fallbackTierText = (tiers: readonly BuffCardTier[], sameTarget: boolean, fullLabel = '满层') =>
  sameTarget ? `${tiers[0].summary}（${fullLabel} ${compactTierValue(tiers.at(-1)!.summary)}）` : tiers.map(t => t.label).join(' / ');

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

function formatAutoEffectSegment(target: string, value: number, isMultiplier: boolean, isPercent: boolean, cap?: number): string {
  const statLabel = buffStatLabel(target.replace(/^attribute\./, ''));
  const atCap = cap !== undefined && Math.abs(value - cap) < 1e-6;
  const capSuffix = (capText: string) => cap === undefined ? '' : atCap ? '（已达上限）' : `（上限 ${capText}）`;
  if (isMultiplier) return `${statLabel} ×${fmtAutoNum(value, 3)}${capSuffix(`×${fmtAutoNum(cap ?? 0, 3)}`)}`;
  const sign = value >= 0 ? '+' : '-';
  return isPercent
    ? `${statLabel} ${sign}${fmtAutoNum(Math.abs(value) * 100, 2)}%${capSuffix(`${fmtAutoNum(Math.abs(cap ?? 0) * 100, 2)}%`)}`
    : `${statLabel} ${sign}${fmtAutoNum(Math.abs(value), 1)}${capSuffix(fmtAutoNum(Math.abs(cap ?? 0), 1))}`;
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

  const liveByTarget = new Map<string, { value: number; unit?: string }>();
  if (realResult?.panel.effectValues?.length) {
    const nullFallbackId = nullSourceInstanceId(item.id) ? undefined : item.id;
    for (const entry of realResult.panel.effectValues) {
      const matches = entry.instanceId === item.id
        || (Boolean(item.checked || item.trigger?.guaranteed) && nullFallbackId !== undefined && nullSourceInstanceId(entry.instanceId) === nullFallbackId);
      const modTarget = matches && entry.value != null ? item.modifiers.find(m => m.id === entry.modifierId)?.target : undefined;
      if (!modTarget) continue;
      const isMul = parts.find(p => p.target === modTarget && p.autoScale)?.autoScale?.isMultiplier;
      const existing = liveByTarget.get(modTarget);
      if (existing) existing.value = isMul ? existing.value * entry.value! : existing.value + entry.value!;
      else liveByTarget.set(modTarget, { value: entry.value!, unit: entry.unit });
    }
  }

  const partsByTarget = new Map<string, typeof parts>();
  for (const part of parts) {
    const list = partsByTarget.get(part.target) ?? [];
    list.push(part);
    partsByTarget.set(part.target, list);
  }
  const segments: string[] = [];
  const pushTexts = (targetParts: typeof parts) => {
    for (const p of targetParts) if (!segments.includes(p.text)) segments.push(p.text);
  };
  for (const [target, targetParts] of partsByTarget) {
    const firstAuto = targetParts.find(p => p.autoScale)?.autoScale;
    if (!firstAuto) {
      pushTexts(targetParts);
      continue;
    }
    const live = liveByTarget.get(target);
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
      segments.push(formatAutoEffectSegment(target, computed, firstAuto.isMultiplier, isPercent, firstAuto.cap));
    }
  }
  return { valueText: segments.join('；'), readouts };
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
    return requirements.some(r => matches(r, 'enum')) || Boolean(optionalRequirements?.some(r => matches(r, 'enum')));
  }
  return field.type.kind === 'quantity' && !stacks && requirements.some(r => matches(r, 'quantity'));
}

function resolveCardFields(
  items: readonly CalculatorBuff[],
  fieldLookup: ReadonlyMap<string, BuffFieldWithLabel>,
  ownerId: string,
  ownerName: string,
  excludedFieldIds?: ReadonlySet<string>,
) {
  return [...new Map(items.flatMap(i => i.controls.fields).map(f => [fieldId(f), f])).values()]
    .filter(f => !f.fromTrigger && !excludedFieldIds?.has(fieldId(f)) && !(f.subject?.kind === 'team' && derivedTeamFactKeys.has(f.key)) && items.every(i => !isFieldControlledByToggle(i, f)))
    .map(f => fieldLookup.get(fieldId(f)))
    .filter((f): f is BuffFieldWithLabel => Boolean(f))
    .map(f => ({ ...f, displayLabel: cleanCardFieldLabel(f, ownerId, ownerName) }));
}

function buildCountTier(item: CalculatorBuff, count: number, unitWord: string, summary: string, key: string, subject: FactSubject, value: Value, sameTarget: boolean): BuffCardTier {
  const compact = compactTierValue(summary);
  const label = sameTarget && compact !== summary
    ? `${count}${unitWord} ${compact}`
    : summary.includes(`${count}${unitWord}`) ? summary : `${count}${unitWord} ${summary}`;
  return { id: `${item.id}:tier:${count}`, label, summary, activeItems: [item], inactiveItems: [], facts: [{ key, subject, value }] };
}

function buildSingleCardTiers(item: CalculatorBuff, current: DamageRequest, checked: boolean, allChoices: readonly CalculatorBuff[]) {
  const specs = item.modifierSpecs;
  if (!specs || specs.length < 2) return undefined;
  const optReqs = item.controls.optionalRequirements;
  if (optReqs?.length === 1 && optReqs[0].value.kind === 'quantity' && optReqs[0].value.unit === 'count') {
    const countReq = optReqs[0];
    const threshold = Number(countReq.value.value);
    const target = specs[0].target;
    const firstUnit = specs[0].part.unit;
    const compatible = Number.isFinite(threshold) && threshold >= 2 && firstUnit && specs[0].part.numericValue !== undefined
      && target !== 'target.ordinaryDamageReduction'
      && !specs.some(s => s.target !== target || s.part.autoScale || s.part.numericValue === undefined || s.part.unit !== firstUnit);
    if (compatible) {
      const reqSubject = countReq.subject ?? { kind: 'actor' as const, id: item.ownerId };
      const reqSubjKey = JSON.stringify(reqSubject);
      const isMatch = (r: CalculatorFactSetting) =>
        r.key === countReq.key && subjectKey(r.subject, item.ownerId) === reqSubjKey
        && r.value.kind === 'quantity' && r.value.unit === 'count' && Number(r.value.value) === threshold;
      const baseSpecs = specs.filter(s => !s.requirements.some(isMatch));
      const extraSpecs = specs.filter(s => s.requirements.some(isMatch));
      if (baseSpecs.length && extraSpecs.length) {
        const baseSum = baseSpecs.reduce((s, x) => s + x.part.numericValue!, 0);
        const fullSum = baseSum + extraSpecs.reduce((s, x) => s + x.part.numericValue!, 0);
        const baseTier = buildCountTier(item, 1, '层', formatBuffTargetAmount(target, baseSum, firstUnit), countReq.key, reqSubject, { kind: 'quantity', unit: 'count', value: 1 }, true);
        const fullTier = buildCountTier(item, threshold, '层', formatBuffTargetAmount(target, fullSum, firstUnit), countReq.key, reqSubject, countReq.value, true);
        const activeTier = checked ? (Number(buffFactValue(item, current, countReq.key, reqSubject)) >= threshold ? fullTier : baseTier) : undefined;
        return {
          tiers: [baseTier, fullTier],
          activeTierId: activeTier?.id,
          defaultTierId: fullTier.id,
          valueText: activeTier ? activeTier.summary : fallbackTierText([baseTier, fullTier], true),
          excludedFieldIds: new Set([JSON.stringify([reqSubject, countReq.key])]),
        };
      }
    }
  }

  const isSpecialOptKey = (key: string) => ['onField', 'shielded', 'hpRatio', 'radiance'].includes(key);
  const normReqSig = (r: CalculatorFactSetting) => JSON.stringify([subjectKey(r.subject, item.ownerId), r.key, r.value]);
  const reqKeySig = (key: string, subject: FactSubject | undefined, ownerId: string) =>
    JSON.stringify([subjectKey(subject, ownerId), key]);
  const boolOptReqs = optReqs?.filter(r => r.value.kind === 'boolean') ?? [];
  const findOptField = (r: CalculatorFactSetting) =>
    item.controls.fields.find(f => f.key === r.key && subjectKey(f.subject, item.ownerId) === subjectKey(r.subject, item.ownerId));
  if (
    optReqs?.length
    && boolOptReqs.length > 0
    && optReqs.every(r =>
      (r.value.kind === 'boolean' || r.value.kind === 'enum')
      && !(r.subject?.kind === 'team' && derivedTeamFactKeys.has(r.key))
      && !isSpecialOptKey(r.key),
    )
    // Hit-premise booleans may be stripped from controls.fields; require at least one editable boolean to drive tier toggles.
    && boolOptReqs.every(r => !findOptField(r)?.fromTrigger)
    && boolOptReqs.some(r => Boolean(findOptField(r)))
  ) {
    const commonNormSigs = new Set(item.controls.requirements.map(normReqSig));
    const optNormSigs = new Set(optReqs.map(normReqSig));
    const baseSpecs = specs.filter(s => !s.requirements.some(r => optNormSigs.has(normReqSig(r))));
    const extraSpecs = specs.filter(s => s.requirements.some(r => optNormSigs.has(normReqSig(r))));
    const extraClean = extraSpecs.every(s => s.requirements.every(r => commonNormSigs.has(normReqSig(r)) || optNormSigs.has(normReqSig(r))));
    if (baseSpecs.length && extraSpecs.length && extraClean) {
      const baseSummary = formatMergedEffectParts(baseSpecs.map(s => s.part), { sumAdditive: true });
      const fullSummary = formatMergedEffectParts([...baseSpecs, ...extraSpecs].map(s => s.part), { sumAdditive: true });
      if (baseSummary && fullSummary && baseSummary !== fullSummary) {
        const sameTarget = new Set(specs.map(s => s.target)).size === 1;
        const enumReq = optReqs.find(r => r.value.kind === 'enum');
        const boolShortLabels = boolOptReqs.map(r => {
          const raw = buffFactNames[r.key] ?? findOptField(r)?.label ?? '';
          return raw.replace(/（[^）]*）/g, '').trim();
        });
        const combinedBoolLabel = boolShortLabels.every(s => s.length >= 1 && s.length <= 4)
          ? boolShortLabels.join('')
          : '';
        const enumLabel = enumReq ? buffEnumLabel(String(enumReq.value.value)) : '';
        const fullLabel = enumLabel
          ? (combinedBoolLabel ? `${enumLabel}${combinedBoolLabel}` : `${enumLabel}强化`)
          : (combinedBoolLabel && combinedBoolLabel.length <= 6 ? combinedBoolLabel : '强化');
        const isSharedByOtherChoice = (r: CalculatorFactSetting) => {
          const targetSig = reqKeySig(r.key, r.subject, item.ownerId);
          return allChoices.some(other =>
            other.id !== item.id
            && !other.disabled
            && (
              (other.controls.toggleFact && reqKeySig(other.controls.toggleFact, other.controls.toggleSubject, other.ownerId) === targetSig)
              || other.controls.requirements.some(req => reqKeySig(req.key, req.subject, other.ownerId) === targetSig)
              || Boolean(other.controls.anyRequirements?.some(g => g.some(b => b.some(req => reqKeySig(req.key, req.subject, other.ownerId) === targetSig))))
            ),
          );
        };
        const editableBoolReqs = boolOptReqs.filter(r => Boolean(findOptField(r)));
        const unsharedBoolReqs = editableBoolReqs.filter(r => !isSharedByOtherChoice(r));
        const baseDisableReqs = unsharedBoolReqs.length > 0 ? unsharedBoolReqs : [editableBoolReqs.at(-1)!];
        const compactBase = compactTierValue(baseSummary);
        const compactFull = compactTierValue(fullSummary);
        const baseTier: BuffCardTier = {
          id: `${item.id}:tier:base`,
          label: sameTarget && compactBase !== baseSummary ? `常规 ${compactBase}` : '常规',
          summary: baseSummary,
          activeItems: [item],
          inactiveItems: [],
          facts: baseDisableReqs.map(r => ({ key: r.key, subject: r.subject ?? { kind: 'actor' as const, id: item.ownerId }, value: { kind: 'boolean' as const, value: !r.value.value } })),
        };
        const fullTier: BuffCardTier = {
          id: `${item.id}:tier:full`,
          label: sameTarget && compactFull !== fullSummary ? `${fullLabel} ${compactFull}` : fullLabel,
          summary: fullSummary,
          activeItems: [item],
          inactiveItems: [],
          facts: optReqs.map(r => ({ key: r.key, subject: r.subject ?? { kind: 'actor' as const, id: item.ownerId }, value: r.value })),
        };
        const fullActive = optReqs.every(r => buffFactValue(item, current, r.key, r.subject ?? { kind: 'actor', id: item.ownerId }) === r.value.value);
        const activeTier = checked ? (fullActive ? fullTier : baseTier) : undefined;
        return {
          tiers: [baseTier, fullTier],
          activeTierId: activeTier?.id,
          defaultTierId: fullTier.id,
          valueText: activeTier
            ? activeTier.summary
            : sameTarget ? fallbackTierText([baseTier, fullTier], true, fullLabel) : `${baseSummary} / ${fullLabel}：${fullSummary}`,
          excludedFieldIds: new Set(optReqs.map(r => JSON.stringify([r.subject ?? { kind: 'actor', id: item.ownerId }, r.key]))),
        };
      }
    }
  }

  const reqSig = (r: CalculatorFactSetting) => JSON.stringify([r.subject ?? null, r.key, r.value]);
  const commonSigs = new Set(item.controls.requirements.map(reqSig));
  const extras = specs.map(s => s.requirements.filter(r => !commonSigs.has(reqSig(r))));
  if (!extras.every(l => l.length === 1 && l[0].value.kind === 'quantity' && l[0].value.unit === 'count' && Number(l[0].value.value) >= 1)) return undefined;
  const firstReq = extras[0][0];
  const reqSubject = firstReq.subject ?? { kind: 'actor' as const, id: item.ownerId };
  const reqSubjKey = JSON.stringify(reqSubject);
  if (!extras.every(l => l[0].key === firstReq.key && subjectKey(l[0].subject, item.ownerId) === reqSubjKey)) return undefined;
  const tierField = item.controls.fields.find(f => f.key === firstReq.key && subjectKey(f.subject, item.ownerId) === reqSubjKey);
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
  const sameTarget = new Set(specs.map(s => s.target)).size === 1;
  const tiers = [...grouped.entries()].sort((a, b) => a[0] - b[0]).map(([count, { req, specs: gs }]) =>
    buildCountTier(item, count, unitWord, formatMergedEffectParts(gs.map(s => s.part)), req.key, reqSubject, req.value, sameTarget));
  const currentCount = Number(buffFactValue(item, current, firstReq.key, reqSubject));
  const activeTier = checked ? tiers.find(t => Number(t.facts[0].value.value) === currentCount) : undefined;
  return {
    tiers,
    activeTierId: activeTier?.id,
    defaultTierId: tiers.at(-1)!.id,
    valueText: activeTier ? activeTier.summary : fallbackTierText(tiers, sameTarget, unitWord === '阶' ? '满阶' : '满层'),
    excludedFieldIds: new Set([JSON.stringify([reqSubject, firstReq.key])]),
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
      fields: checked ? resolveCardFields(entries.map(e => e.item), fieldLookup, primary.ownerId, actorNames.get(primary.ownerId) ?? primary.source, excludedFieldIds) : [],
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

  buildBlizzardCards(choices, isChecked, usedIds, cards);
  buildMultiEntryTierCards(choices, isChecked, fieldLookup, actorNames, usedIds, cards);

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
    const cardFields = checked ? resolveCardFields([item], fieldLookup, item.ownerId, actorNames.get(item.ownerId) ?? item.source, singleTiers?.excludedFieldIds) : [];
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
  return field.key === 'hpRatio' ? Number(value) * 100 : value;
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
