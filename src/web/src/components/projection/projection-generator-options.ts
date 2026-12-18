import { accountMainStats, accountStatLabels } from '../../domain/account/account-real';
import type { StatKey } from '@leyline/schema';
import { PROJECTION_SLOT_ORDER, formatProjectionSlot } from './projection-charts';

export type VariableMainSlot = 'sands' | 'goblet' | 'circlet';

export const GENERATOR_MODE_OPTIONS = [
  { value: 'budget-optimal', label: '标准词条预算' },
  { value: 'farming-quantile', label: '等价练度分位' },
  { value: 'random-sample', label: '真实概率抽样' },
];

export const GENERATOR_SET_MODE_OPTIONS = [
  { value: 'set4', label: '4件套' },
  { value: 'set22', label: '2+2' },
  { value: 'any', label: '不限' },
];

export const GENERATOR_BUDGET_PRESETS = [
  { value: 20, label: '20条' },
  { value: 24, label: '24条' },
  { value: 28, label: '28条' },
  { value: 32, label: '32条' },
];

export const GENERATOR_ROLL_TIER_OPTIONS = [
  { value: 'average', label: '均档 0.85x' },
  { value: 'high', label: '高档 0.9x' },
  { value: 'max', label: '满档 1.0x' },
  { value: 'random', label: '随机四档' },
];

export const GENERATOR_INITIAL_LINES_OPTIONS = [
  { value: 4, label: '4 词条' },
  { value: 3, label: '3 词条' },
];

export const GENERATOR_RUNS_PRESETS = [
  { value: 30, label: '30次' },
  { value: 90, label: '90次' },
  { value: 180, label: '180次' },
  { value: 360, label: '360次' },
];

export const GENERATOR_QUANTILE_OPTIONS = [
  { value: 0.25, label: 'P25' },
  { value: 0.5, label: 'P50' },
  { value: 0.75, label: 'P75' },
  { value: 0.9, label: 'P90' },
];

export const GENERATOR_SAMPLE_SOURCE_OPTIONS = [
  { value: 'domain', label: '秘境' },
  { value: 'strongbox', label: '还圣奥迹' },
  { value: 'elixir', label: '祝圣之霜' },
];

export const GENERATOR_SAMPLE_SLOT_OPTIONS = [
  { id: 'all', name: '完整 5 件套' },
  ...PROJECTION_SLOT_ORDER.map(slot => ({
    id: slot,
    name: formatProjectionSlot(slot),
    icon: slot,
  })),
];

export const GENERATOR_VARIABLE_SLOT_LABELS: Readonly<Record<VariableMainSlot, string>> = {
  sands: '时之沙主词条',
  goblet: '空之杯主词条',
  circlet: '理之冠主词条',
};

export function statPickerOptions(stats: readonly StatKey[]) {
  return stats.map(stat => ({
    id: stat,
    name: accountStatLabels[stat].replace(/%$/, ''),
  }));
}

export const GENERATOR_MAIN_STAT_CHOICES_BY_SLOT = {
  sands: statPickerOptions(accountMainStats.sands),
  goblet: statPickerOptions(accountMainStats.goblet),
  circlet: statPickerOptions(accountMainStats.circlet),
};
