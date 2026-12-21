import type { OptimizerSetConstraint, OptimizerStatConstraints } from '@leyline/engine';
import type { Build, StatKey } from '@leyline/schema';
import { accountSlotLabels, accountSlots, type AccountArtifact, type AccountSlot } from '../../domain/account/account';
import { artifactMainValue, formatExactStatValue, formatGameStat } from '../../domain/account/account-presentation';
import { accountMainStats } from '../../domain/account/account-real';
import type { OptimizationCandidateView } from '../../domain/analysis/types';
import { damageNumber } from '../../domain/calculator/factors';
import { formatExpected } from '../../domain/calculator';

export interface OptimizerSetOption {
  id: string;
  name: string;
  rarity?: number;
  rarities?: readonly number[];
  slots?: readonly AccountSlot[];
}

export interface SetPairRow {
  id: number;
  a: string;
  b: string;
}

export interface SetChoiceOption {
  id: string;
  name: string;
  rarity: number;
  count: number;
  supports4pc?: boolean;
}

export type SetConstraintMode = 'set4' | 'set22';
export type VariableMainSlot = 'sands' | 'goblet' | 'circlet';
export type ConstraintFieldKey = keyof OptimizerStatConstraints;

export const setModeOptions = [
  { value: 'set4', label: '指定 4 件套' },
  { value: 'set22', label: '多组 2+2' },
];

export const searchModeOptions = [
  { value: 'exact-bnb', label: '精确分支定界' },
  { value: 'heuristic-prefilter', label: '启发式高速预筛' },
];

export const minLevelOptions = [
  { value: 0, label: '不限等级（0+）' },
  { value: 4, label: '+4 及以上' },
  { value: 8, label: '+8 及以上' },
  { value: 12, label: '+12 及以上' },
  { value: 16, label: '+16 及以上' },
  { value: 20, label: '+20 满级' },
];

export const variableSlotConfigs: readonly { slot: VariableMainSlot; label: string; stats: readonly StatKey[] }[] = [
  { slot: 'sands', label: accountSlotLabels.sands, stats: accountMainStats.sands },
  { slot: 'goblet', label: accountSlotLabels.goblet, stats: accountMainStats.goblet },
  { slot: 'circlet', label: accountSlotLabels.circlet, stats: accountMainStats.circlet },
];

export const statConstraintFields: readonly { key: ConstraintFieldKey; label: string; unit: string; scale: number }[] = [
  { key: 'minCritRate', label: '暴击率', unit: '%', scale: 0.01 },
  { key: 'minCritDamage', label: '暴击伤害', unit: '%', scale: 0.01 },
  { key: 'minEnergyRecharge', label: '元素充能', unit: '%', scale: 0.01 },
  { key: 'minElementalMastery', label: '元素精通', unit: '', scale: 1 },
  { key: 'minHp', label: '生命上限', unit: '', scale: 1 },
  { key: 'minAttack', label: '攻击力', unit: '', scale: 1 },
  { key: 'minDefense', label: '防御力', unit: '', scale: 1 },
];

export const panelStatOrder: readonly { key: keyof OptimizationCandidateView['panel']; stat: StatKey; label: string }[] = [
  { key: 'hp', stat: 'hp', label: '生命' },
  { key: 'attack', stat: 'attack', label: '攻击' },
  { key: 'defense', stat: 'defense', label: '防御' },
  { key: 'elementalMastery', stat: 'elementalMastery', label: '精通' },
  { key: 'energyRecharge', stat: 'energyRecharge', label: '充能' },
  { key: 'critRate', stat: 'critRate', label: '暴击' },
  { key: 'critDamage', stat: 'critDamage', label: '暴伤' },
];

const integerFormatter = new Intl.NumberFormat('zh-CN', { useGrouping: true, maximumFractionDigits: 0 });

export function cleanArtifactSetName(item: AccountArtifact): string {
  const base = item.name.replace(/\s*\u00b7\s*/g, ' ').trim();
  const suffix = accountSlotLabels[item.slot];
  if (base.endsWith(suffix)) {
    return base.slice(0, base.length - suffix.length).trim() || item.real?.setId || base;
  }
  return base.split(/\s+/)[0] || item.real?.setId || '未知套装';
}

export function setOptionLabel(choice: { id: string; name: string; count: number }): string {
  return choice.count > 0 ? `${choice.name}（${choice.count}件）` : choice.name;
}

export function computeInitialSetDefaults(
  choices: readonly SetChoiceOption[],
  build: Build | undefined,
): { mode: SetConstraintMode; set4Id: string; pair: { a: string; b: string } } | null {
  if (!choices.length) return null;

  const equippedCounts = new Map<string, number>();
  for (const piece of build?.artifacts ?? []) {
    if (!piece.setId || piece.setId === 'none') continue;
    equippedCounts.set(piece.setId, (equippedCounts.get(piece.setId) ?? 0) + 1);
  }
  const equippedSorted = [...equippedCounts.entries()].sort((a, b) => b[1] - a[1]);
  const fourSet = equippedSorted.find(([, count]) => count >= 4)?.[0];
  const twoSets = equippedSorted.filter(([, count]) => count >= 2).map(([id]) => id);

  const fallbackFirst = choices[0]?.id ?? '';
  const fallbackSecond = choices.find(choice => choice.id !== fallbackFirst)?.id ?? fallbackFirst;

  if (fourSet) {
    return {
      mode: 'set4',
      set4Id: fourSet,
      pair: { a: fourSet, b: choices.find(choice => choice.id !== fourSet)?.id ?? fourSet },
    };
  }
  if (twoSets.length >= 2) {
    return {
      mode: 'set22',
      set4Id: twoSets[0],
      pair: { a: twoSets[0], b: twoSets[1] },
    };
  }
  if (twoSets.length === 1) {
    return {
      mode: 'set4',
      set4Id: twoSets[0],
      pair: { a: twoSets[0], b: choices.find(choice => choice.id !== twoSets[0])?.id ?? twoSets[0] },
    };
  }
  return {
    mode: 'set4',
    set4Id: fallbackFirst,
    pair: { a: fallbackFirst, b: fallbackSecond },
  };
}

export function nextUnusedPair(
  choices: readonly SetChoiceOption[],
  existingRows: readonly SetPairRow[],
): { a: string; b: string } | null {
  if (!choices.length) return null;
  const existingKeys = new Set(
    existingRows.map(row => (row.a <= row.b ? `${row.a}\0${row.b}` : `${row.b}\0${row.a}`)),
  );
  let nextA = choices[0].id;
  let nextB = choices[1]?.id ?? choices[0].id;
  for (let i = 0; i < choices.length; i++) {
    for (let j = i + 1; j < choices.length; j++) {
      const a = choices[i].id;
      const b = choices[j].id;
      const key = a <= b ? `${a}\0${b}` : `${b}\0${a}`;
      if (!existingKeys.has(key)) {
        return { a, b };
      }
    }
  }
  return { a: nextA, b: nextB };
}

export function parseStatConstraints(
  inputs: Readonly<Record<ConstraintFieldKey, string>>,
): OptimizerStatConstraints | undefined {
  const next: OptimizerStatConstraints = {};
  let hasAny = false;
  for (const field of statConstraintFields) {
    const raw = String(inputs[field.key] ?? '').trim();
    if (!raw) continue;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < 0) continue;
    next[field.key] = parsed * field.scale;
    hasAny = true;
  }
  return hasAny ? next : undefined;
}

export function resolveSetConstraint(
  mode: SetConstraintMode,
  set4Id: string,
  set22Pairs: readonly SetPairRow[],
): OptimizerSetConstraint | null {
  if (mode === 'set4') {
    if (!set4Id) return null;
    return { mode: 'set4', setId: set4Id };
  }
  const seen = new Set<string>();
  const pairs: [string, string][] = [];
  for (const row of set22Pairs) {
    if (!row.a || !row.b) continue;
    const normalized: [string, string] = row.a <= row.b ? [row.a, row.b] : [row.b, row.a];
    const key = `${normalized[0]}\0${normalized[1]}`;
    if (seen.has(key)) continue;
    seen.add(key);
    pairs.push(normalized);
  }
  if (!pairs.length) return null;
  return { mode: 'set22', pairs };
}

export function formatCount(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '0';
  return integerFormatter.format(value);
}

export function formatSignedDelta(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return '—';
  const sign = value > 0 ? '+' : '';
  return `${sign}${formatExpected(value)}`;
}

export function formatSignedPercent(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return '—';
  const pct = value * 100;
  const normalized = Math.abs(pct) < 0.005 ? 0 : pct;
  const sign = normalized > 0 ? '+' : '';
  return `${sign}${normalized.toFixed(2)}%`;
}

export function exactDamageTooltip(value: number | null | undefined): string | undefined {
  if (value == null || !Number.isFinite(value)) return undefined;
  return `精确值：${damageNumber(value)}`;
}

export function exactDeltaTooltip(candidate: OptimizationCandidateView): string | undefined {
  if (candidate.baselineDamage == null || candidate.delta == null || candidate.deltaPercent == null) {
    return undefined;
  }
  const sign = candidate.delta > 0 ? '+' : '';
  return `基准 ${damageNumber(candidate.baselineDamage)}，差值 ${sign}${damageNumber(candidate.delta)}（${formatSignedPercent(candidate.deltaPercent)}）`;
}

export function exactStatTooltip(stat: StatKey, value: number | null | undefined): string | undefined {
  if (value == null || !Number.isFinite(value)) return undefined;
  return `精确值：${formatExactStatValue(stat, value)}`;
}

export function formatCandidateSetSummary(
  setCounts: Record<string, number>,
  setNameMap: ReadonlyMap<string, string>,
): string {
  const entries = Object.entries(setCounts)
    .filter(([id, count]) => id !== 'none' && count > 0)
    .sort((a, b) => b[1] - a[1]);
  const four = entries.find(([, count]) => count >= 4);
  if (four) {
    const name = setNameMap.get(four[0]) ?? four[0];
    return `${name} 4件套`;
  }
  const pairs = entries.filter(([, count]) => count >= 2).slice(0, 2);
  if (pairs.length >= 2) {
    return pairs
      .map(([id]) => `${setNameMap.get(id) ?? id} 2件`)
      .join(' + ');
  }
  if (pairs.length === 1) {
    return `${setNameMap.get(pairs[0][0]) ?? pairs[0][0]} 2件`;
  }
  return '散件组合';
}

export function orderedPieces(pieces: readonly AccountArtifact[]): AccountArtifact[] {
  const bySlot = new Map(pieces.map(piece => [piece.slot, piece]));
  return accountSlots.flatMap(slot => {
    const item = bySlot.get(slot);
    return item ? [item] : [];
  });
}

function pieceMainValue(
  item: AccountArtifact,
  artifactMain: Build['artifactMain'] | undefined,
): number | undefined {
  return item.real ? artifactMainValue(item, artifactMain) : undefined;
}

export function pieceMainText(
  item: AccountArtifact,
  artifactMain: Build['artifactMain'] | undefined,
): string {
  if (!item.real) return '—';
  return formatGameStat(item.real.mainStat, pieceMainValue(item, artifactMain), false);
}

export function pieceMainTooltip(
  item: AccountArtifact,
  artifactMain: Build['artifactMain'] | undefined,
): string | undefined {
  if (!item.real) return undefined;
  const val = pieceMainValue(item, artifactMain);
  return val !== undefined ? `精确值：${formatExactStatValue(item.real.mainStat, val)}` : undefined;
}

export function pieceSubTooltip(sub: { stat: StatKey; value: number }): string | undefined {
  return `精确值：${formatExactStatValue(sub.stat, sub.value)}`;
}

export function deltaToneClass(delta: number | null): string {
  if (delta == null || !Number.isFinite(delta)) return '';
  if (delta > 0) return 'is-positive';
  if (delta < 0) return 'is-negative';
  return 'is-neutral';
}

export function createEmptyStatConstraintInputs(): Record<ConstraintFieldKey, string> {
  return {
    minCritRate: '',
    minCritDamage: '',
    minEnergyRecharge: '',
    minElementalMastery: '',
    minHp: '',
    minAttack: '',
    minDefense: '',
  };
}

export function countActiveStatConstraints(inputs: Readonly<Record<ConstraintFieldKey, string>> | undefined): number {
  if (!inputs) return 0;
  let count = 0;
  for (const field of statConstraintFields) {
    const raw = String(inputs[field.key] ?? '').trim();
    if (!raw) continue;
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= 0) count++;
  }
  return count;
}

export function formatFixedSetConstraintSummary(
  constraint: OptimizerSetConstraint,
  setNameMap: ReadonlyMap<string, string>,
): string {
  if (constraint.mode === 'set4') {
    return `${setNameMap.get(constraint.setId) ?? constraint.setId} 4件套`;
  }
  if (constraint.mode === 'set2') {
    return `${setNameMap.get(constraint.setId) ?? constraint.setId} 2件 + 散件`;
  }
  if (constraint.mode === 'set22' && constraint.pairs.length > 0) {
    const [a, b] = constraint.pairs[0];
    if (a === b) return `${setNameMap.get(a) ?? a} 4件套`;
    return `${setNameMap.get(a) ?? a} 2件 + ${setNameMap.get(b) ?? b} 2件`;
  }
  return '散件组合';
}
