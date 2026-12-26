import type { InjectionKey, ComputedRef } from 'vue';
import type { ArtifactSlot, OptimizerSetConstraint } from '@leyline/engine';
import { loadCatalog } from '@leyline/game-data';
import type { Build, StatKey, SubstatStatKey } from '@leyline/schema';
import { accountSlotLabels, type AccountArtifact } from '../../domain/account/account';
import { accountMainStats, accountStatLabels } from '../../domain/account/account-real';
import { artifactItemToDisplayArtifact } from '../../domain/account/artifact-display';
import { physicalArtifact } from '../../domain/account/build-snapshot';
import { compareReleaseNewest, releaseMetadata } from '../../domain/shared/catalog-release';
import type {
  ArtifactGenerateResult,
  ProjectionRerollSubtab,
  ProjectionScopeMode,
  ProjectionTabId,
} from './types';

export interface SetEntry {
  id: string;
  name: string;
  rarities: number[];
}

export interface TeamActorOptionInput {
  actorId: string;
  actorName: string;
  defaultSetConstraint: OptimizerSetConstraint;
}

export interface TeamActorLocalState {
  included: boolean;
  targetSetId: string;
}

export const PROJECTION_SLOT_ORDER: readonly ArtifactSlot[] = ['flower', 'plume', 'sands', 'goblet', 'circlet'];

const PROJECTION_SLOT_LABELS: Readonly<Record<ArtifactSlot, string>> = {
  flower: '生之花',
  plume: '死之羽',
  sands: '时之沙',
  goblet: '空之杯',
  circlet: '理之冠',
};

export function formatProjectionSlot(slot: ArtifactSlot): string {
  return PROJECTION_SLOT_LABELS[slot] ?? slot;
}

export type ProjectionTargetSetMode = 'set4' | 'set22' | 'any';
export type VariableMainSlot = 'sands' | 'goblet' | 'circlet';

interface ProjectionRerollSharedContext {
  sets: ComputedRef<readonly SetEntry[]>;
  defaultSetId: ComputedRef<string>;
  running: ComputedRef<boolean>;
  canRun: ComputedRef<boolean>;
  equippedArtifacts: ComputedRef<readonly AccountArtifact[]>;
  inventoryArtifacts: ComputedRef<readonly AccountArtifact[]>;
  isTeamMode: ComputedRef<boolean>;
  teamActors: ComputedRef<readonly TeamActorOptionInput[]>;
}

export const PROJECTION_REROLL_CONTEXT_KEY: InjectionKey<ProjectionRerollSharedContext> = Symbol('projection-reroll-context');

export const PROJECTION_SOURCE_OPTIONS = [
  { value: 'calculator', label: '静态计算器', title: '以伤害计算器中的单次或已保存伤害为目标进行圣遗物推演' },
  { value: 'timeline', label: '时间轴', title: '以时间轴选定范围内的队伍伤害总和为目标进行圣遗物推演，支持全队联合推演' },
];

export const PROJECTION_TAB_OPTIONS: { value: ProjectionTabId; label: string; title: string }[] = [
  { value: 'evolution', label: '成长推演', title: '预测未来多次刷本下的伤害成长曲线、词条缺口与五部位短板' },
  { value: 'roi', label: '刷本收益', title: '对比不同圣遗物副本、还圣奥迹与定向合成组合的刷取效率' },
  { value: 'reroll', label: '重塑与强化', title: '评估启圣之尘重塑排行、祝圣之霜定向合成收益与胚子强化止损' },
  { value: 'generator', label: '圣遗物生成', title: '按词条预算、等价练度或真实掉落概率生成合法五星圣遗物并试算提升' },
];

export const PROJECTION_SCOPE_OPTIONS: { value: ProjectionScopeMode; label: string; title: string }[] = [
  { value: 'single', label: '单人推演', title: '固定其他队友配装，专注推演单个角色的圣遗物提升' },
  { value: 'team', label: '全队联合', title: '以整支队伍时间轴总伤为目标，评估同副本双套养多人、跨副本刷取收益以及全队道具分配总榜' },
];

export const REROLL_SUBTAB_OPTIONS: { value: ProjectionRerollSubtab; label: string; title: string }[] = [
  { value: 'dust', label: '启圣之尘', title: '重塑 +20 五星圣遗物的强化次数分配，保留原 4 条副词条种类，可在原结果与新结果中二选一' },
  { value: 'elixir', label: '祝圣之霜', title: '在圣言自明机自选主词条与 2 条副词条定制圣遗物，拉满保底至少命中自选词条 2 次' },
  { value: 'upgrade', label: '胚子强化', title: '评估仓库里尚未满级（+0～+16）的胚子继续强化到 +20 能否超越当前装备及是否值得继续投入狗粮' },
];

export const SINGLE_PROJECTION_SUBKINDS = ['evolution', 'roi', 'dust-single', 'dust-rank', 'elixir', 'upgrade', 'generate'] as const;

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

export const GENERATOR_MODE_OPTIONS = [
  { value: 'budget-optimal', label: '标准词条预算', title: '设定总有效副词条数，系统在合法五星规则内自动寻找最高伤害的词条分配' },
  { value: 'farming-quantile', label: '等价刷本水平', title: '按刷指定次数副本后达到的运气水平，生成一套对应的五星圣遗物' },
  { value: 'random-sample', label: '随机掉落抽样', title: '完全按游戏内主副词条权重与四档概率随机摇出满级圣遗物' },
];

export const GENERATOR_SET_MODE_OPTIONS = [
  { value: 'set4', label: '4件套', title: '在满足同一套装至少 4 件的约束下生成配装' },
  { value: 'set22', label: '2+2', title: '在满足两组指定 2 件套效果的约束下生成配装' },
  { value: 'any', label: '不限', title: '不限制套装效果，只按词条与主词条最优原则生成' },
];

export const GENERATOR_BUDGET_PRESETS = [
  { value: 20, label: '20条', title: '五件合计 20 次有效副词条（约小毕业入门水平）' },
  { value: 24, label: '24条', title: '五件合计 24 次有效副词条（约常规毕业水平）' },
  { value: 28, label: '28条', title: '五件合计 28 次有效副词条（约大毕业较高水平）' },
  { value: 32, label: '32条', title: '五件合计 32 次有效副词条（约极品高练度水平）' },
];

export const GENERATOR_ROLL_TIER_OPTIONS = [
  { value: 'average', label: '均档 0.85x', title: '每条副词条均按四档平均值（最高档的 0.85 倍）计算，最贴近长期期望' },
  { value: 'high', label: '高档 0.9x', title: '每条副词条均按次高档（最高档的 0.90 倍）计算，代表较高词条质量' },
  { value: 'max', label: '满档 1.0x', title: '每条副词条均按最高档（1.00 倍）计算，代表理论极限数值' },
  { value: 'random', label: '随机四档', title: '每次强化按游戏内 7、8、9、10 四档（0.70 / 0.80 / 0.90 / 1.00 倍）等概率随机抽取' },
];

export const GENERATOR_INITIAL_LINES_OPTIONS = [
  { value: 4, label: '4 词条', title: '每件均按初始自带 4 条副词条生成，+20 时单件共有 9 次总词条（满套上限 45 条）' },
  { value: 3, label: '3 词条', title: '每件均按初始 3 条副词条生成，+4 补齐第 4 条，+20 时单件共有 8 次总词条（满套上限 40 条）' },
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
  { value: 'domain', label: '秘境', title: '按秘境直接掉落五星规则抽样，约 20% 概率初始自带 4 条副词条' },
  { value: 'strongbox', label: '还圣奥迹', title: '按合成台还圣奥迹转化规则抽样，约 34% 概率初始自带 4 条副词条' },
  { value: 'elixir', label: '祝圣之霜', title: '按圣言自明机定制规则抽样，自选主词条与 2 条副词条且保底至少命中自选词条 2 次' },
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

const SHORT_STAT_LABELS: Readonly<Record<StatKey, string>> = {
  hp: '生命',
  hpPercent: '生命%',
  attack: '攻击',
  attackPercent: '攻击%',
  defense: '防御',
  defensePercent: '防御%',
  critRate: '暴击',
  critDamage: '暴伤',
  energyRecharge: '充能',
  elementalMastery: '精通',
  physicalBonus: '物理伤',
  anemoBonus: '风伤',
  geoBonus: '岩伤',
  electroBonus: '雷伤',
  hydroBonus: '水伤',
  pyroBonus: '火伤',
  cryoBonus: '冰伤',
  dendroBonus: '草伤',
  healingBonus: '治疗',
};

export function shortProjectionStat(stat: StatKey): string {
  return SHORT_STAT_LABELS[stat] ?? stat;
}

export function formatSubstatPair(pair: readonly [SubstatStatKey, SubstatStatKey]): string {
  return `${shortProjectionStat(pair[0])} / ${shortProjectionStat(pair[1])}`;
}

export function substatPairKey(pair: readonly [SubstatStatKey, SubstatStatKey]): string {
  return `${pair[0]}:${pair[1]}`;
}

function resolveArtifactSetName(item: AccountArtifact, setNameMap: ReadonlyMap<string, string>): string {
  const setId = item.real?.setId;
  if (setId && setNameMap.has(setId)) return setNameMap.get(setId)!;
  const base = item.name.replace(/\s*\u00b7\s*/g, ' ').trim();
  const suffix = accountSlotLabels[item.slot];
  if (base.endsWith(suffix)) return base.slice(0, base.length - suffix.length).trim() || setId || base;
  return item.mona?.sourceSetName || setId || '未知套装';
}

export function formatArtifactPickerOption(
  item: AccountArtifact,
  setNameMap: ReadonlyMap<string, string>,
  prefix: string,
) {
  const real = item.real!;
  const substatSummary = real.substats.map(sub => shortProjectionStat(sub.stat)).join('/');
  return {
    id: item.id,
    name: `${prefix}${formatProjectionSlot(item.slot)} ${resolveArtifactSetName(item, setNameMap)} ${shortProjectionStat(real.mainStat)} (${substatSummary})`,
    icon: `${real.setId}-${item.slot}`,
  };
}

export function formatSetConstraintText(constraint: OptimizerSetConstraint, setNameMap: ReadonlyMap<string, string>): string {
  if (constraint.mode === 'set4') return `${setNameMap.get(constraint.setId) ?? constraint.setId} 4件套`;
  if (constraint.mode === 'set2') return `${setNameMap.get(constraint.setId) ?? constraint.setId} 2件套`;
  if (constraint.mode === 'set22' && constraint.pairs.length > 0) {
    const [first, second] = constraint.pairs[0];
    return `${setNameMap.get(first) ?? first} + ${setNameMap.get(second) ?? second}`;
  }
  return '沿用当前套装';
}

export function buildTeamActorsPayload(actors: readonly TeamActorOptionInput[] | undefined) {
  return (actors ?? []).map(actor => ({
    actorId: actor.actorId,
    actorName: actor.actorName,
    setConstraint: actor.defaultSetConstraint,
  }));
}

function resolveDefaultTargetSetId(constraint: OptimizerSetConstraint, validIds: Set<string>): string {
  if (constraint.mode === 'set4' || constraint.mode === 'set2') {
    return validIds.has(constraint.setId) ? constraint.setId : '';
  }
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

export async function loadFiveStarProjectionSets(): Promise<SetEntry[]> {
  const catalog = await loadCatalog();
  return catalog.sets
    .filter(set => set.rarities.includes(5))
    .map(set => ({ id: set.id, name: set.name, rarities: [...set.rarities] }))
    .sort((a, b) =>
      compareReleaseNewest(
        releaseMetadata('artifacts', a.id, a.name),
        releaseMetadata('artifacts', b.id, b.name),
      ) || a.name.localeCompare(b.name, 'zh-CN'),
    );
}

export function resolveDefaultProjectionSetId(build: Build | undefined, sets: readonly SetEntry[]): string {
  const validIds = new Set(sets.map(set => set.id));
  const counts = new Map<string, number>();
  for (const piece of build?.artifacts ?? []) {
    if (piece.rarity !== 5 || !piece.setId || piece.setId === 'none') continue;
    if (validIds.size > 0 && !validIds.has(piece.setId)) continue;
    counts.set(piece.setId, (counts.get(piece.setId) ?? 0) + 1);
  }
  let bestId = '';
  let bestCount = 0;
  for (const [id, count] of counts) {
    if (count > bestCount) {
      bestId = id;
      bestCount = count;
    }
  }
  return bestId || sets[0]?.id || '';
}

export function collectBuildFiveStarArtifacts(
  build: Build | undefined,
  accountId: string,
  accountArtifacts: readonly AccountArtifact[],
  setNameMap: ReadonlyMap<string, string>,
): AccountArtifact[] {
  if (!build) return [];
  const list: AccountArtifact[] = [];
  for (const piece of build.artifacts) {
    if (piece.rarity !== 5) continue;
    const original = piece.inventory?.accountId === accountId
      ? accountArtifacts.find(entry => entry.id === piece.inventory?.itemId)
      : undefined;
    if (original && original.real?.rarity === 5) {
      list.push(original);
      continue;
    }
    const setName = setNameMap.get(piece.setId)
      ?? build.sets.find(entry => entry.id === piece.setId)?.name
      ?? '圣遗物';
    list.push({
      id: piece.id,
      name: `${setName} ${accountSlotLabels[piece.slot]}`,
      slot: piece.slot,
      attack: 0,
      real: physicalArtifact(piece),
    });
  }
  return list;
}

export function computeProgressPercent(ratio: number | undefined): number {
  const value = ratio ?? 0;
  return Number.isFinite(value) ? Math.max(0, Math.min(100, Math.round(value * 100))) : 0;
}

export function handleInteractiveRowKeydown(event: KeyboardEvent, action: () => void): void {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    action();
  }
}

export function mergeUniqueArtifacts(
  baseItems: readonly AccountArtifact[],
  extraItems: readonly AccountArtifact[],
): AccountArtifact[] {
  const merged = new Map<string, AccountArtifact>();
  for (const item of [...baseItems, ...extraItems]) merged.set(item.id, item);
  return [...merged.values()];
}

export function toGeneratedAccountArtifact(
  piece: ArtifactGenerateResult['pieces'][number],
  setNameMap: ReadonlyMap<string, string>,
  rollSource?: 'manual',
): AccountArtifact {
  const id = crypto.randomUUID();
  const record = artifactItemToDisplayArtifact(piece.item, setNameMap.get(piece.item.setId), {
    id,
    inventoryId: null,
    ...(rollSource ? { rollSource } : {}),
  });
  if (record.real) record.real.id = id;
  return record;
}

export function hasCompleteFiveSlots(result: ArtifactGenerateResult): boolean {
  return result.pieces.length === 5 && new Set(result.pieces.map(piece => piece.item.slot)).size === 5;
}

export function readInputValue(event: Event): string {
  return (event.target as HTMLInputElement).value;
}
