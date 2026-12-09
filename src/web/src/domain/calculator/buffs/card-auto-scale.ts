import type { AttributePanel, DamageRequest, DamageResult } from '@leyline/schema';
import { calculatorFactValue } from '../hits';
import { nullSourceInstanceId } from './controls';
import { buffStatLabel } from './labels';
import type { BuffAutoScale, CalculatorBuff } from './types';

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

export function resolveAutoValue(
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
