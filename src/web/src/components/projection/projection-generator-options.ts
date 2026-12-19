import { accountMainStats, accountStatLabels } from '../../domain/account/account-real';
import type { StatKey } from '@leyline/schema';
import { PROJECTION_SLOT_ORDER, formatProjectionSlot } from './projection-charts';

export type VariableMainSlot = 'sands' | 'goblet' | 'circlet';

export const GENERATOR_MODE_OPTIONS = [
  {
    value: 'budget-optimal',
    label: '标准词条预算',
    title: '设定总有效副词条数，系统在合法五星规则内自动寻找最高伤害的词条分配',
  },
  {
    value: 'farming-quantile',
    label: '等价刷本水平',
    title: '按刷指定次数副本后达到的运气水平，生成一套对应的五星圣遗物',
  },
  {
    value: 'random-sample',
    label: '随机掉落抽样',
    title: '完全按游戏内主副词条权重与四档概率随机摇出满级圣遗物',
  },
];

export const GENERATOR_SET_MODE_OPTIONS = [
  {
    value: 'set4',
    label: '4件套',
    title: '在满足同一套装至少 4 件的约束下生成配装',
  },
  {
    value: 'set22',
    label: '2+2',
    title: '在满足两组指定 2 件套效果的约束下生成配装',
  },
  {
    value: 'any',
    label: '不限',
    title: '不限制套装效果，只按词条与主词条最优原则生成',
  },
];

export const GENERATOR_BUDGET_PRESETS = [
  { value: 20, label: '20条', title: '五件合计 20 次有效副词条（约小毕业入门水平）' },
  { value: 24, label: '24条', title: '五件合计 24 次有效副词条（约常规毕业水平）' },
  { value: 28, label: '28条', title: '五件合计 28 次有效副词条（约大毕业较高水平）' },
  { value: 32, label: '32条', title: '五件合计 32 次有效副词条（约极品高练度水平）' },
];

export const GENERATOR_ROLL_TIER_OPTIONS = [
  {
    value: 'average',
    label: '均档 0.85x',
    title: '每条副词条均按四档平均值（最高档的 0.85 倍）计算，最贴近长期期望',
  },
  {
    value: 'high',
    label: '高档 0.9x',
    title: '每条副词条均按次高档（最高档的 0.90 倍）计算，代表较高词条质量',
  },
  {
    value: 'max',
    label: '满档 1.0x',
    title: '每条副词条均按最高档（1.00 倍）计算，代表理论极限数值',
  },
  {
    value: 'random',
    label: '随机四档',
    title: '每次强化按游戏内 7、8、9、10 四档（0.70 / 0.80 / 0.90 / 1.00 倍）等概率随机抽取',
  },
];

export const GENERATOR_INITIAL_LINES_OPTIONS = [
  {
    value: 4,
    label: '4 词条',
    title: '每件均按初始自带 4 条副词条生成，+20 时单件共有 9 次总词条（满套上限 45 条）',
  },
  {
    value: 3,
    label: '3 词条',
    title: '每件均按初始 3 条副词条生成，+4 补齐第 4 条，+20 时单件共有 8 次总词条（满套上限 40 条）',
  },
];

export const GENERATOR_RUNS_PRESETS = [
  { value: 30, label: '30次', title: '相当于 600 原粹树脂（约 3.3 天自然恢复）' },
  { value: 90, label: '90次', title: '相当于 1800 原粹树脂（约 10 天自然恢复）' },
  { value: 180, label: '180次', title: '相当于 3600 原粹树脂（约 20 天自然恢复）' },
  { value: 360, label: '360次', title: '相当于 7200 原粹树脂（约 40 天自然恢复）' },
];

export const GENERATOR_QUANTILE_OPTIONS = [
  { value: 0.25, label: '偏非', title: '运气偏非水平（超过约 25% 同体力刷本结果）' },
  { value: 0.5, label: '中等运气', title: '普通运气中位数（超过约 50% 同体力刷本结果）' },
  { value: 0.75, label: '偏欧', title: '运气偏欧水平（超过约 75% 同体力刷本结果）' },
  { value: 0.9, label: '欧皇', title: '运气很好的前 10% 水平（超过约 90% 同体力刷本结果）' },
];

export const GENERATOR_SAMPLE_SOURCE_OPTIONS = [
  {
    value: 'domain',
    label: '秘境',
    title: '按秘境直接掉落五星规则抽样，约 20% 概率初始自带 4 条副词条',
  },
  {
    value: 'strongbox',
    label: '还圣奥迹',
    title: '按合成台还圣奥迹转化规则抽样，约 34% 概率初始自带 4 条副词条',
  },
  {
    value: 'elixir',
    label: '祝圣之霜',
    title: '按圣言自明机定制规则抽样，自选主词条与 2 条副词条且保底至少命中自选词条 2 次',
  },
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
