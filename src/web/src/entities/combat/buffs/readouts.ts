import { nullSourceInstanceId } from '@leyline/engine';
import type { DamageResult } from '@leyline/schema';
import { damageNumber } from '../../../shared/lib/formula-tree';
import { buffShortName, buffStatLabel, buffTargetLabel, type CalculatorBuff } from './labels';

const SCALAR_NUMERIC_TARGETS = new Set(['actorEndureDelta', 'lohenWillLimit']);
const MULTIPLIER_TARGETS = new Set(['lohenWillGainMultiplier', 'incomingPoiseDamageMultiplier']);

const SPECIAL_ROW_FORMATS: Readonly<Record<string, (value: number) => string | undefined>> = {
  aimChargeInstant: v => (v === 1 ? '本次免蓄力' : undefined),
  aimChargeTimeReductionPerEnergy: v => `${damageNumber(v / 1000)} 秒/点`,
  confirmedSkillCooldownResetMs: v => `${damageNumber(v / 1000)} 秒（重置后 0 秒）`,
  confirmedSkillChargesRestored: v => `${damageNumber(v)} 次`,
};

interface BuffEffectValueEntry {
  instanceId?: string;
  modifierId: string;
  value: number | null;
  unit?: string;
}

interface BuffEffectReadout {
  targetId: string;
  label: string;
  unit?: string;
  value: number;
  formatted: string;
  text: string;
}

interface BuffEffectReadoutOptions {
  labelMode?: 'compact' | 'full';
  signed?: boolean;
  compactMultiplier?: boolean;
  targetByInstanceId?: ReadonlyMap<string, string>;
}

const stripAttr = (raw: string) => raw.replace(/^attribute\./, '');

function isScalarPercentTarget(target: string, unit?: string): boolean {
  return unit === 'scalar' && !SCALAR_NUMERIC_TARGETS.has(stripAttr(target));
}

export function isMultiplierTarget(target: string): boolean {
  const clean = stripAttr(target);
  return clean.endsWith('baseMultiplier')
    || clean.endsWith('elevationFactor')
    || MULTIPLIER_TARGETS.has(clean);
}

/** Unified numeric formatter shared by buff cards, timeline readouts, and formula drilldowns. */
export function formatEffectValue(
  targetId: string,
  value: number,
  unit?: string,
  options?: {
    signed?: boolean;
    signedZero?: boolean;
    compactMultiplier?: boolean;
    maxDigits?: number;
    pctDigits?: number;
  },
): string {
  if (!Number.isFinite(value)) return '—';
  const target = stripAttr(targetId);
  const signed = options?.signed === true;
  if (signed) {
    if (target === 'aimChargeInstant' && value === 1) return '免蓄力';
  } else {
    const special = SPECIAL_ROW_FORMATS[target]?.(value);
    if (special) return special;
  }
  if (unit === 'milliseconds') return `${damageNumber(value / 1000)} 秒`;
  if (isMultiplierTarget(target)) {
    const num = options?.maxDigits !== undefined
      ? value.toLocaleString('zh-CN', { useGrouping: false, maximumFractionDigits: options.maxDigits })
      : damageNumber(value);
    return options?.compactMultiplier ? `×${num}` : `× ${num}`;
  }
  const abs = Math.abs(value);
  const sign = signed
    ? (value < 0 ? '-' : value > 0 || options?.signedZero ? '+' : '')
    : (value < 0 ? '-' : '');
  if (isScalarPercentTarget(target, unit)) {
    const pct = options?.pctDigits !== undefined
      ? (abs * 100).toLocaleString('zh-CN', { useGrouping: false, maximumFractionDigits: options.pctDigits })
      : damageNumber(abs * 100);
    return `${sign}${pct}%`;
  }
  const num = options?.maxDigits !== undefined
    ? abs.toLocaleString('zh-CN', { useGrouping: false, maximumFractionDigits: options.maxDigits })
    : damageNumber(abs);
  return `${sign}${num}`;
}

export function formatBuffTargetAmount(rawTarget: string, amount: number, unit: string): string {
  const target = stripAttr(rawTarget);
  const formatted = formatEffectValue(target, amount, unit, {
    signed: true,
    signedZero: true,
    compactMultiplier: true,
    maxDigits: 3,
    pctDigits: 3,
  });
  return `${buffStatLabel(target)} ${formatted}`;
}

/**
 * Aggregate evaluated modifier readouts by `(targetId, unit)`.
 * Additive modifiers targeting the same attribute are summed; multiplier targets are multiplied.
 */
export function collectBuffEffectReadouts(
  entries: readonly BuffEffectValueEntry[],
  modifierTargets: ReadonlyMap<string, string>,
  options: BuffEffectReadoutOptions = {},
): BuffEffectReadout[] {
  const labelMode = options.labelMode ?? 'compact';
  const grouped = new Map<string, { targetId: string; unit?: string; value: number }>();
  for (const entry of entries) {
    if (entry.value == null || !Number.isFinite(entry.value)) continue;
    const targetId = modifierTargets.get(entry.modifierId)
      ?? (entry.instanceId ? options.targetByInstanceId?.get(entry.instanceId) : undefined)
      ?? entry.modifierId;
    const key = `${targetId}|${entry.unit ?? ''}`;
    const existing = grouped.get(key);
    if (existing) {
      existing.value = isMultiplierTarget(targetId)
        ? existing.value * entry.value
        : existing.value + entry.value;
    } else {
      grouped.set(key, { targetId, unit: entry.unit, value: entry.value });
    }
  }
  const out: BuffEffectReadout[] = [];
  for (const item of grouped.values()) {
    const label = labelMode === 'compact' ? buffStatLabel(item.targetId) : buffTargetLabel(item.targetId);
    const formatted = formatEffectValue(item.targetId, item.value, item.unit, {
      signed: options.signed,
      compactMultiplier: options.compactMultiplier,
    });
    out.push({
      targetId: item.targetId,
      label,
      unit: item.unit,
      value: item.value,
      formatted,
      text: `${label} ${formatted}`,
    });
  }
  return out;
}

/** Resolve aggregated live target values from a damage result for a single calculator buff entry. */
export function resolveLiveBuffTargets(
  realResult: DamageResult | undefined,
  item: Pick<CalculatorBuff, 'id' | 'checked' | 'trigger' | 'modifiers'>,
): Map<string, { value: number; unit?: string }> {
  const liveByTarget = new Map<string, { value: number; unit?: string }>();
  if (!realResult?.panel.effectValues?.length) return liveByTarget;
  const nullFallbackId = nullSourceInstanceId(item.id) ? undefined : item.id;
  const modifierTargets = new Map(item.modifiers.map(m => [m.id, m.target]));
  const matching: BuffEffectValueEntry[] = [];
  for (const entry of realResult.panel.effectValues) {
    const matches = entry.instanceId === item.id
      || (Boolean(item.checked || item.trigger?.guaranteed)
        && nullFallbackId !== undefined
        && nullSourceInstanceId(entry.instanceId) === nullFallbackId);
    if (matches && entry.value != null && modifierTargets.has(entry.modifierId)) {
      matching.push(entry);
    }
  }
  for (const readout of collectBuffEffectReadouts(matching, modifierTargets)) {
    liveByTarget.set(readout.targetId, { value: readout.value, unit: readout.unit });
  }
  return liveByTarget;
}

/** Build per-buff display rows for formula summaries and icon hover tooltips with same-target aggregation. */
export function calculatorBuffReadouts(
  real: DamageResult | undefined,
  buffs: readonly CalculatorBuff[],
  options: { labelMode?: 'compact' | 'full' } = {},
): Map<string, [string, string][]> {
  const sources = new Map(buffs.map(buff => [buff.id, buff]));
  const entriesBySource = new Map<string, BuffEffectValueEntry[]>();
  const nullTargetsBySource = new Map<string, Set<string>>();
  for (const entry of real?.panel.effectValues ?? []) {
    const exact = sources.get(entry.instanceId);
    const fallbackKey = exact ? undefined : nullSourceInstanceId(entry.instanceId);
    const candidate = fallbackKey ? sources.get(fallbackKey) : undefined;
    const source = exact ?? (candidate?.checked ? candidate : undefined);
    if (!source) continue;
    const modifier = source.modifiers.find(m => m.id === entry.modifierId);
    if (!modifier) continue;
    if (entry.value == null) {
      const set = nullTargetsBySource.get(source.id) ?? new Set<string>();
      set.add(modifier.target);
      nullTargetsBySource.set(source.id, set);
      continue;
    }
    const list = entriesBySource.get(source.id);
    if (list) list.push(entry);
    else entriesBySource.set(source.id, [entry]);
  }
  const labelMode = options.labelMode ?? 'full';
  const bySource = new Map<string, [string, string][]>();
  for (const [sourceId, source] of sources) {
    const list = entriesBySource.get(sourceId) ?? [];
    const nullTargets = nullTargetsBySource.get(sourceId);
    if (!list.length && !nullTargets?.size) continue;
    const shortName = buffShortName(source);
    const prefix = source.source === shortName ? shortName : `${source.source} / ${shortName}`;
    const modifierTargets = new Map(source.modifiers.map(m => [m.id, m.target]));
    const readouts = collectBuffEffectReadouts(list, modifierTargets, { labelMode });
    const rows: [string, string][] = readouts.map(r => [`${prefix} ${r.label}`, r.formatted]);
    if (nullTargets) {
      const seenTargets = new Set(readouts.map(r => r.targetId));
      for (const targetId of nullTargets) {
        if (seenTargets.has(targetId)) continue;
        const label = labelMode === 'compact' ? buffStatLabel(targetId) : buffTargetLabel(targetId);
        rows.push([`${prefix} ${label}`, '—']);
      }
    }
    if (rows.length) bySource.set(sourceId, rows);
  }
  return bySource;
}
