import type { DefinitionRef, ValueType } from '@leyline/schema';
import type { BuffRecipientScope, CalculatorBuffEvaluationEntry, CalculatorFactSetting } from '@leyline/engine';
import { damageFamilyLabel, realElementLabel, realStatLabels } from '../../../shared/lib/workbench-labels';

export const inputNames: Record<string, string> = {
  counterCharge: '反击档位',
  namisen: '浪闪层数',
  resolve: '施放时消耗的愿力',
  lightfallEnergy: '光降之剑能量层数',
  frostglow: '寒辉层数',
};

const effectLabels: Record<string, string> = {
  damageBonus: '伤害加成',
  baseMultiplier: '大权区倍率',
  baseDamageBonus: '附加基础伤害',
  'base-flat': '附加基础伤害',
  normalAttackSpeed: '普通攻击速度',
  flatAttack: '固定攻击力',
  flatDefense: '固定防御力',
  whiteAttack: '基础攻击力',
  whiteHp: '基础生命值',
  whiteDefense: '基础防御力',
  energyCapacity: '元素爆发能量上限',
  energy: '元素能量',
  shieldStrength: '护盾强效',
  additiveReactionBonus: '激化反应伤害加成',
  amplifyingReactionBonus: '增幅反应伤害加成',
  'target.defenseReduction': '目标防御力降低',
  'target.ordinaryDamageReduction': '目标所受直伤减免',
  elevationFactor: '伤害擢升倍率',
  'reaction.lunar.elevation': '月反应伤害擢升',
  incomingDamageReduction: '所受伤害减免',
  fallDamageReduction: '坠落伤害减免',
  elementalSkillCooldownReduction: '元素战技冷却缩减',
  particleEnergyRecharge: '微粒充能效率加成',
  'target.attackReduction': '目标攻击力降低',
  shieldAbsorption: '护盾初始吸收量',
  shieldAbsorptionCap: '护盾吸收量上限',
  summonInitialHp: '召唤物初始生命值',
  talentHealingChance: '本次触发治疗概率',
  paleHymnFromMoonsong: '月咏转化的苍色祷歌层数',
  bondOfLifeFromHealing: '本次治疗转化的生命之契',
  directEnergyRestored: '本次直接恢复的元素能量',
  directEnergyChange: '本次元素能量变化',
  staminaRestored: '本次额外恢复的水中耐力',
  lohenWillLimit: '争胜上限（点）',
  lohenWillGainMultiplier: '争胜积攒倍率',
  lohenWillBonusGain: '本次额外积攒的争胜（封顶前）',
  neferSlitherDewBonus: '蛇行额外提供草露的提升比例',
  kinichDesolationNightsoul: '噩地为基尼奇产生的夜魂值',
  saurianBaseHealing: '受魂附的龙基础回复量',
  foodPhlogistonRestored: '队伍食物燃素回复量（点）',
  sprintStartStaminaCostAdded: '冲刺起步体力消耗增量（点）',
  sprintSustainStaminaCostAdded: '持续冲刺体力消耗增量（点/秒）',
  chargedAttackSpeed: '重击攻击速度',
  effectiveShieldAbsorption: '对所选元素的护盾吸收量',
  aimChargeTimeReductionRatio: '瞄准蓄力时间缩短',
  aimChargeTimeReductionMs: '瞄准蓄力时间缩短',
  aimChargeInstant: '蓄力要求',
  aimChargeTimeReductionPerEnergy: '每点计入能量缩短蓄力时间',
  movementSpeed: '移动速度',
  glideSpeed: '滑翔前进速度',
  staminaCostReduction: '体力消耗降低',
  chargedAttackStaminaCost: '本次重击体力消耗（点）',
  shieldAbsorptionAdded: '本次新增的护盾吸收量',
  'reaction.electro-charged.rangeBonus': '感电影响范围加成',
  actorEndureDelta: '抗打断参数增量',
  incomingPoiseDamageMultiplier: '受到削韧倍率',
  attackRangeBonus: '攻击范围加成',
  impactRangeBonus: '影响范围加成',
  flameReachBonus: '喷火距离加成',
  defenseIgnore: '无视防御',
  skillTalentLevelBonus: '战技等级',
  'reaction.stellar-swirl.baseMultiplier': '星扩散大权区倍率',
  'reaction.stellar-swirl.baseBonus': '星扩散基础增伤',
  'reaction.stellar-swirl.damageBonus': '星扩散伤害加成',
  'reaction.stellar-swirl.elevation': '星扩散擢升',
  elementalSkillCooldownReductionMs: '元素战技冷却减少量',
  elementalBurstCooldownReductionMs: '元素爆发冷却减少量',
  currentCastSkillCooldownReduction: '本次元素战技冷却缩减',
  currentCastBurstCooldownReduction: '本次元素爆发冷却缩减',
  currentCastSkillCooldownReductionMs: '本次元素战技冷却减少量',
  northernSpearArrayBaseCooldownOverrideMs: '北国枪阵基础冷却',
  passionOverloadCooldownAfterPassivesMs: '热情过载计入突破天赋后的冷却',
  confirmedSkillCooldownResetMs: '本次清除的元素战技冷却',
  confirmedSkillChargesRestored: '本次恢复的战技可用次数',
  forwardGrappleCooldownReduction: '无目标钩索摆荡冷却缩减',
  spiritEnvoyFormCooldownReduction: '灵使化形冷却缩减',
  xenochromaticFontemerAbilityCooldownReduction: '异色原海异种能力冷却缩减',
  nightsoulTransmissionCooldownReduction: '夜魂传递冷却缩减',
};

const compactStatLabels: Record<string, string> = {
  hpPercent: '生命值',
  attackPercent: '攻击力',
  defensePercent: '防御力',
  flatHp: '固定生命值',
  flatAttack: '固定攻击力',
  flatDefense: '固定防御力',
  anemoBonus: '风元素伤害加成',
  geoBonus: '岩元素伤害加成',
  electroBonus: '雷元素伤害加成',
  hydroBonus: '水元素伤害加成',
  pyroBonus: '火元素伤害加成',
  cryoBonus: '冰元素伤害加成',
  dendroBonus: '草元素伤害加成',
  physicalBonus: '物理伤害加成',
};

export const buffFactNames: Record<string, string> = {
  targetsHit: '命中敌人数',
  'bennett.inField': '受益队员处于鼓舞领域内',
  strikingHand: '出手侧',
  'furina.fanfarePoints': '当前气氛值',
  'furina.excessFanfare': '超过上限的气氛值',
  autumnPlatform: '椛染之庭所处区域（火为炎祝，冰为霜祝）',
  'kamisatoayato.extraSlash': '滥觞无底本次追加攻击已触发',
  nearbyEnemies: '附近敌人数',
  'deathmatch.enemiesAtUpdate': '决斗之枪上次刷新时的敌人数',
  threeTeamElements: '队伍至少有三种元素',
  firstMoonsign: '月兆至少为初辉',
  fullMoonsign: '月兆·满辉',
  hexereiSecretRite: '队伍已激活魔导·秘仪',
  enemyDefeated: '击败敌人',
  targetsDamaged: '实际受到伤害的目标数',
  criticalTargets: '其中受到暴击的目标数',
  triggerRoll: '触发抽样值',
  weaponTriggeredOffField: '已观察到该武器在后台触发',
  currentEnergy: '当前元素能量',
  skillCooldownRemaining: '当前战技剩余冷却（毫秒）',
  skillCooldownBeforeResetMs: '重置前正在恢复的战技剩余冷却（毫秒）',
  'manekin.infused': '戒惩轰击的元素转化',
  'manekin.zone': '禁限区域存在',
  'manekin.contactReady': '与上次踏入命中相隔至少 0.5 秒',
  'manekin.zoneExit': '离场时禁限区域爆炸',
  'aura.pyro': '火元素附着',
  'aura.electro': '雷元素附着',
  'aura.hydro': '水元素附着',
  'aura.cryo': '冰元素附着',
  'enemy.slime': '史莱姆',
  weakPointHit: '命中要害',
  targetHpRatio: '目标生命比例',
  'lyney.propSurplus': '清除的隐具余数',
  'shikanoinheizou.declension': '变格层数',
  'mualani.waveMomentum': '浪势充能层数',
  'kamisatoayato.inGarden': '处于清净之园囿内',
  'aura.frozen': '冻结',
  'nicole.projectionReady': '本次奥迹造影可触发',
  'nicole.unityReady': '本次合一造影可触发',
  'varka.specialAttack': '触发额外攻击的动作',
  'mavuika.flamestrider': '驰轮车状态',
  'valeriy.impactPotential': '冲击势能',
  'venti.stormeye': '暴风之眼存在',
  'razor.wolfWithin': '狼魂存在',
  'varka.stance': '狂飙突进',
  'wanderer.windfavored': '优风倾姿',
  'wriothesley.chillingPenalty': '寒烈的惩裁',
  'yoimiya.niwabi': '焰硝庭火舞',
  'prune.hammerWindow': '触发扩散后六秒内',
  absorbedElement: '转化元素',
  stellarAttachments: '极星辉域层数',
  frostglow: '消耗的寒辉层数',
  'sandrone.overload': '功率过载',
  'sandrone.powerAbove50': '施放时解算功率超过50',
  'sandrone.tactics': '清除的改进战术层数',
  'mitya.stable': '稳态炉心',
  'mitya.overloadedWithBeacon': '过载炉心与递变信标',
  'mitya.excessBeacon': '超出上限的信标',
  'mitya.beacons': '引爆的递变信标',
  'danica.shieldActive': '御卫护盾存在',
  'danica.guardForm': '御前护卫',
  'danica.cleanerForm': '清扫者',
  'danica.purgeStacks': '荡除之志攻速层数',
  'danica.c2CleansingEdict': '清扫御令期间施放荡除之志',
  'danica.c2ChorusActive': '持有祝歌层数',
  'anastasya.loveBlessing': '慈爱',
  'anastasya.honorBlessing': '荣耀',
  'anastasya.sealed': '封存',
  'vodyanitsa.c2VortexDuet': '流荡风旋',
  'silverdawn.whiteCrownBequest': '银昼 / 白冕的遗礼',
  'torrentsofspring.measure': '春潮 / 侍者的律准',
  'torrentsofspring.enhanced': '春潮 / 侍者的律准已强化',
  'blazinglionfang.spark': '炎烈狮牙 / 焕生星火',
  'epochaladvent.undyingRadiance': '肇史之遗 / 不灭明光',
  'lohen.masterstroke': '奇谋状态',
  'lohen.will': '消耗的争胜点数',
  hpRatio: '生命比例',
  onField: '站场',
  shielded: '护盾存在',
  radiance: '星辉状态',
  incomingShieldElement: '护盾所受伤害元素',
  'vesna.stance': '薇斯纳战技姿态',
  'vesna.disciplineStacks': '律令层数',
  'vesna.c6Window': '六命效果窗口',
  'beyondthechrysalis.loyalWind': '蝶变 / 忠忱之风（10秒内）',
  'beyondthechrysalis.betrayalWind': '蝶变 / 叛弃之风（10秒内）',
  'scarletproof.stellarWindow': '血红之证四件效果（10秒内）',
  'diona.signatureMixArea': '处于最烈特调的领域',
  'diona.icyPawsTapShield': '点按护盾',
  'diona.icyPawsHoldShield': '长按护盾',
  'tighnari.vijnanaSuffusionShot': '这发花筥箭属于最近一次战技后的前三发',
  'ganyu.c6FirstFrostflakeArrow': '这发霜华矢是最近一次山泽麟迹后的第一发',
  'kujousara.crowfeatherCoverShot': '这发满蓄力瞄准射击将消耗乌羽护持',
  'faruzan.hurricaneArrow': '这发飓烈箭消耗疾风示现的有效次数（一命每轮至多两发）',
  'chasca.fatalRounds': '本次是附灵转化触发命袭后3秒内第一次重击多重瞄准',
  'yelan.breakthroughBarbShot': '这发破局矢消耗已获得的破局状态',
};

const staminaActions: Record<string, string> = {
  charged: '重击',
  climb: '攀爬',
  glide: '滑翔',
  sprint: '冲刺',
  swim: '游泳',
};

const reactionStats: Record<string, string> = {
  damageBonus: '伤害加成',
  flatBaseBonus: '固定加值',
  baseBonus: '基础增伤',
  baseDamageBonus: '附加基础伤害',
  baseMultiplier: '大权区倍率',
  coefficient: '基础系数',
  coefficientBonus: '基础系数提升',
  critRate: '暴击率',
  critDamage: '暴击伤害',
  elevation: '擢升',
};

export function buffTargetLabel(id: string) {
  const target = id.replace(/^attribute\./, '');
  if (target.startsWith('target.resistance.')) return realElementLabel(target.split('.')[2]) + '抗性';
  if (target.startsWith('resistance.')) return '自身' + realElementLabel(target.split('.')[1]) + '抗性';
  const [group, family, stat] = target.split('.');
  if (group === 'auraDurationReduction') return realElementLabel(family) + '元素附着时间缩短';
  if (group === 'staminaCostReduction' && staminaActions[family]) return staminaActions[family] + '体力消耗降低';
  if (group === 'reaction' && stat && reactionStats[stat]) {
    return (family === 'lunar' ? '月反应' : damageFamilyLabel(family)) + reactionStats[stat];
  }
  return realStatLabels[target] ?? effectLabels[target] ?? target;
}

export function buffStatLabel(id: string) {
  const target = id.replace(/^attribute\./, '');
  return Object.hasOwn(compactStatLabels, target) ? compactStatLabels[target] : buffTargetLabel(target);
}

export function buffDisplayName(item: Pick<CalculatorBuff, 'name' | 'alias'>) {
  return item.alias && item.alias !== item.name ? item.alias + '（' + item.name + '）' : item.name;
}

export function buffShortName(item: Pick<CalculatorBuff, 'name' | 'alias'>) {
  return item.alias || item.name;
}

const GENERIC_FIELD_PREFIXES = new Set(['本击', '队伍']);

function normalizeFactDots(text: string): string {
  return text.replace(/\s*·\s*/g, ' ').trim();
}

function stripRedundantFactPrefixes(text: string, prefixes: readonly (string | undefined)[]): string {
  let result = text.trim();
  for (const rawPrefix of prefixes) {
    if (!rawPrefix) continue;
    const trimmed = rawPrefix.trim();
    if (!trimmed) continue;
    const isGeneric = GENERIC_FIELD_PREFIXES.has(trimmed);
    const candidates = [...new Set([trimmed, normalizeFactDots(trimmed)])];
    let stripped = false;
    for (const candidate of candidates) {
      if (result.startsWith(`${candidate} `)) {
        result = result.slice(candidate.length + 1).trim();
        stripped = true;
        break;
      }
      if (!isGeneric && result.startsWith(candidate)) {
        const rest = result.slice(candidate.length).trim();
        if (rest.length >= 2) {
          result = rest;
          stripped = true;
          break;
        }
      }
    }
    if (stripped) break;
  }
  return result;
}

function extractParentheticalUnit(text: string): string | undefined {
  const matches = text.match(/[（(][^）)]*[）)]/g);
  if (!matches) return undefined;
  for (const raw of matches) {
    const inner = raw.slice(1, -1).trim();
    if (/^(?:.*单位[：:]\s*)?毫秒$/.test(inner)) return '毫秒';
    if (/^(?:.*单位[：:]\s*)?米$/.test(inner)) return '米';
  }
  return undefined;
}

/** Return true when a scalar quantity fact represents a 0–1 (or 0–2) percentage ratio. */
export function isRatioBuffFact(key: string, type: ValueType, label?: string, max?: number): boolean {
  if (type.kind !== 'quantity' || type.unit !== 'scalar') return false;
  if (/(ratio|bond|crit|hp$)/i.test(key)) return true;
  if (label && (label.includes('比例') || label.includes('暴击率'))) return true;
  return max !== undefined && max <= 2 && !/(distance|米|秒|ms|flight)/i.test(`${key} ${label ?? ''}`);
}

interface CompactFactLabelResult {
  label: string;
  tooltip?: string;
}

/**
 * Single source of truth for concise UI fact control labels shared across Calculator buff cards,
 * Reverse-mode constraints, Timeline buff inspectors, and Hit condition controls.
 * Strips redundant actor/scope prefixes and verbose parenthetical rules while preserving units and tooltips.
 */
export function formatCompactFactLabel(options: {
  key: string;
  preferredLabel?: string;
  metaLabel?: string;
  fallback?: string;
  stripPrefixes?: readonly (string | undefined)[];
  isRatio?: boolean;
}): CompactFactLabelResult {
  const prefixes = options.stripPrefixes ?? [];
  const known = Object.hasOwn(buffFactNames, options.key) ? buffFactNames[options.key] : undefined;
  const baseRaw = options.preferredLabel?.trim() || known || options.metaLabel?.trim() || options.fallback?.trim() || options.key;
  const fullRaw = options.metaLabel?.trim() || options.preferredLabel?.trim() || known || options.fallback?.trim();

  const baseStripped = stripRedundantFactPrefixes(baseRaw, prefixes);
  const fullStripped = fullRaw ? stripRedundantFactPrefixes(fullRaw, prefixes) : undefined;
  const preservedUnit = extractParentheticalUnit(baseStripped) ?? (fullStripped ? extractParentheticalUnit(fullStripped) : undefined);

  const withoutParens = normalizeFactDots(baseStripped.replace(/[（(][^）)]*[）)]/g, ''));
  let label = withoutParens || normalizeFactDots(baseStripped) || options.key;

  if (options.isRatio) {
    if (!label.endsWith('（%）')) label = `${label}（%）`;
  } else if (preservedUnit && !label.includes(preservedUnit)) {
    label = `${label}（${preservedUnit}）`;
  }

  const normalizedTooltip = fullStripped ? normalizeFactDots(fullStripped) : undefined;
  const tooltip = normalizedTooltip && normalizedTooltip !== label ? normalizedTooltip : undefined;
  return { label, ...(tooltip ? { tooltip } : {}) };
}

export interface BuffAutoScale {
  kind: 'linear' | 'capped' | 'product';
  statKey: 'attack' | 'whiteAttack' | 'hp' | 'whiteHp' | 'defense' | 'whiteDefense' | 'elementalMastery' | 'energyRecharge';
  statLabel: string;
  offset?: number;
  threshold?: number;
  per?: number;
  rate: number;
  cap?: number;
  outputUnit: string;
  isMultiplier: boolean;
  formulaHint?: string;
  conditionalRate?: {
    factKey: string;
    relation: 'lt' | 'lte' | 'gt' | 'gte' | 'eq';
    threshold: number;
    extraRate: number;
  };
}

export interface BuffEffectPart {
  target: string;
  scope: BuffRecipientScope;
  text: string;
  kind?: 'resistance' | 'selfResistance' | 'elementBonus' | 'statProduct' | 'linearCount' | 'constant' | 'other';
  categoryPrefix?: string;
  element?: string;
  unit?: string;
  numericValue?: number;
  basisKey?: string;
  basisLabel?: string;
  rateValue?: number;
  maxCount?: number;
  capValue?: number;
  autoScale?: BuffAutoScale;
}

export interface BuffModifierSpec {
  id: string;
  target: string;
  requirements: CalculatorFactSetting[];
  excludedBy?: CalculatorFactSetting[][];
  part: BuffEffectPart;
}

export interface CalculatorBuff extends CalculatorBuffEvaluationEntry {
  source: string;
  name: string;
  alias?: string;
  code?: string;
  intro?: string;
  category?: 'character' | 'weapon' | 'artifact' | 'resonance' | 'gleam' | 'scene';
  originTag?: string;
  recipientScope?: BuffRecipientScope;
  autoNote?: string;
  description: string;
  note?: string;
  modifierSpecs?: BuffModifierSpec[];
  effectParts?: BuffEffectPart[];
  icon: { kind: 'characters' | 'weapons' | 'artifacts' | 'skills' | 'constellations' | 'elements' | 'buffs'; id: string };
}

export interface QuickBuffOption {
  key: string;
  actorId: string;
  actorName: string;
  ref: DefinitionRef;
  effectIdentity: DefinitionRef;
  label: string;
  globalKind?: 'resonance' | 'gleam' | 'scene' | 'field';
  triggerKind: 'event' | 'conditional';
  recipientScope: BuffRecipientScope;
  durationMs?: number;
  defaultDurationMs: number;
  isHandoff?: boolean;
  stacks?: { key: string; max: number };
  shortcutKey?: string;
  display: {
    name: string;
    alias?: string;
    code?: string;
    note?: string;
    target: string;
    effectParts: BuffEffectPart[];
    icon: CalculatorBuff['icon'];
    originLabel: string;
    originTag: string;
    originKind: 'character' | 'weapon' | 'set' | 'public';
    metaTag?: string;
    valueText: string;
    summary: string;
  };
}
