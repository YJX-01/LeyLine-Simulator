import type { OptimizerSetConstraint } from '@leyline/engine';
import type { StatKey, SubstatStatKey } from '@leyline/schema';
import { accountSlotLabels, type AccountArtifact } from '../../domain/account/account';
import {
  formatProjectionStat,
  type SetEntry,
  type TeamActorLocalState,
  type TeamActorOptionInput,
} from './projection-charts';

export type ProjectionTargetSetMode = 'set4' | 'set22' | 'any';

export const PROJECTION_START_MODE_OPTIONS = [
  { value: 'current-build', label: '当前配装', title: '从角色当前已穿戴的圣遗物出发，新刷出的圣遗物只有超过当前穿戴件才会替换' },
  { value: 'current-inventory', label: '当前库存', title: '先从当前账号圣遗物库里挑出最优组合作为起点，再继续评估各方案收益' },
  { value: 'scratch', label: '零起步', title: '从零件圣遗物开始模拟全新刷本，适合评估新角色或新套装的成型速度' },
];

export const PROJECTION_SET_MODE_OPTIONS = [
  { value: 'set4', label: '4件套', title: '要求最终配装激活所选套装的 4 件套效果，第 5 件可自由搭配散件' },
  { value: 'set22', label: '2+2', title: '要求最终配装激活两套不同的 2 件套效果，适合双 2+2 散搭角色' },
  { value: 'any', label: '不限', title: '不强制套装效果，纯按 5 个部位的词条与主属性伤害收益选优' },
];

export const PROJECTION_STRATEGY_OPTIONS = [
  { value: 'strict', label: '严格', title: '仅强化初始高有效词条胚子并在强化中途严格止损，省狗粮经验但可能放走潜力件' },
  { value: 'standard', label: '标准', title: '平衡狗粮消耗与成品产出，推荐绝大多数刷本场景使用' },
  { value: 'relaxed', label: '宽松', title: '放宽胚子留存与强化门槛，尽量不错过任何潜在提升，狗粮经验消耗较高' },
];

export const PROJECTION_ELIXIR_OPTIONS = [
  { value: 'off', label: '不叠加', title: '仅计算常规刷本与还圣奥迹掉落，不使用祝圣之霜定向合成' },
  { value: 'every90', label: '每 90 次定向 1 件', title: '每刷满 90 次副本额外使用祝圣之霜为当前最缺部位定向合成 1 件圣遗物' },
];

export const PROJECTION_TRIALS_OPTIONS = [
  { value: 300, label: '300', title: '模拟 300 条完整刷本路径，计算速度较快' },
  { value: 600, label: '600', title: '模拟 600 条完整刷本路径，速度与精度均衡' },
  { value: 1200, label: '1200', title: '模拟 1200 条完整刷本路径，结果最稳定但耗时略长' },
];

export const PROJECTION_SOLVER_OPTIONS = [
  { value: 'analytic', label: '快速推算', title: '按游戏掉落与强化概率直接推算，速度快且曲线平滑无波动，适合绝大多数场景' },
  { value: 'monte-carlo', label: '精细模拟', title: '逐次模拟真实刷本与换装过程，可更准确反映暴击率满100%溢出、充能下限与散件自动换位，耗时稍长' },
];

export const SHORT_STAT_LABELS: Readonly<Record<StatKey, string>> = {
  hp: '生命', hpPercent: '生命%', attack: '攻击', attackPercent: '攻击%',
  defense: '防御', defensePercent: '防御%', critRate: '暴击', critDamage: '暴伤',
  energyRecharge: '充能', elementalMastery: '精通', physicalBonus: '物理伤',
  anemoBonus: '风伤', geoBonus: '岩伤', electroBonus: '雷伤', hydroBonus: '水伤',
  pyroBonus: '火伤', cryoBonus: '冰伤', dendroBonus: '草伤', healingBonus: '治疗',
};

export function shortProjectionStat(stat: StatKey): string {
  return SHORT_STAT_LABELS[stat] ?? formatProjectionStat(stat);
}

export function formatSubstatPair(pair: readonly [SubstatStatKey, SubstatStatKey]): string {
  return `${shortProjectionStat(pair[0])} / ${shortProjectionStat(pair[1])}`;
}

export function substatPairKey(pair: readonly [SubstatStatKey, SubstatStatKey]): string {
  return `${pair[0]}:${pair[1]}`;
}

export function resolveArtifactSetName(item: AccountArtifact, setNameMap: ReadonlyMap<string, string>): string {
  const setId = item.real?.setId;
  if (setId && setNameMap.has(setId)) return setNameMap.get(setId)!;
  const base = item.name.replace(/\s*\u00b7\s*/g, ' ').trim();
  const suffix = accountSlotLabels[item.slot];
  if (base.endsWith(suffix)) return base.slice(0, base.length - suffix.length).trim() || setId || base;
  return item.mona?.sourceSetName || setId || '未知套装';
}

export function formatSetConstraintText(constraint: OptimizerSetConstraint, setNameMap: ReadonlyMap<string, string>): string {
  if (constraint.mode === 'set4') return `${setNameMap.get(constraint.setId) ?? constraint.setId} 4件套`;
  if (constraint.mode === 'set2') return `${setNameMap.get(constraint.setId) ?? constraint.setId} 2件套`;
  if (constraint.mode === 'set22' && constraint.pairs.length > 0) {
    const [a, b] = constraint.pairs[0];
    return `${setNameMap.get(a) ?? a} + ${setNameMap.get(b) ?? b}`;
  }
  return '沿用当前套装';
}

export function resolveDefaultTargetSetId(constraint: OptimizerSetConstraint, validIds: Set<string>): string {
  if (constraint.mode === 'set4' || constraint.mode === 'set2') return validIds.has(constraint.setId) ? constraint.setId : '';
  if (constraint.mode === 'set22') {
    const first = constraint.pairs[0]?.[0] ?? '';
    return validIds.has(first) ? first : '';
  }
  return '';
}

export function syncTeamActorStates(
  actors: readonly TeamActorOptionInput[] | undefined,
  sets: readonly SetEntry[],
  prevMap: Record<string, TeamActorLocalState>,
): Record<string, TeamActorLocalState> {
  if (!actors?.length) return prevMap;
  const validIds = new Set(sets.map(item => item.id));
  const next: Record<string, TeamActorLocalState> = {};
  for (const actor of actors) {
    const prev = prevMap[actor.actorId];
    const targetSetId = prev
      ? (prev.targetSetId && (validIds.size === 0 || validIds.has(prev.targetSetId)) ? prev.targetSetId : '')
      : resolveDefaultTargetSetId(actor.defaultSetConstraint, validIds);
    next[actor.actorId] = { included: prev ? prev.included : true, targetSetId };
  }
  return next;
}

export function computeProgressPercent(ratio: number | undefined): number {
  const value = ratio ?? 0;
  return Number.isFinite(value) ? Math.max(0, Math.min(100, Math.round(value * 100))) : 0;
}

export function readInputValue(event: Event): string {
  return (event.target as HTMLInputElement).value;
}
