/**
 * Centralized Chinese display labels and lookup formatters for workbench UI domains.
 *
 * Uses `Object.hasOwn` lookups to avoid prototype-chain key collisions when resolving
 * dynamic identifiers from projects, diagnostics, stats, reactions, and timeline records.
 */
import { findBuildHit, matchingSceneHits, type ArtifactItem, type Project, type SceneDefinition, type StatKey } from '@leyline/schema';
const observedReactionNames = {
  quicken: '原激化',
  freeze: '冻结',
  crystallize: '结晶',
  'lunar-bloom': '月绽放',
  'stellar-conduct': '星超导',
};

const diagnostics: Record<string, string> = {
  budget: '计算预算已用尽',
  'stale-revision': '来源修订待核对',
  'invalid-input': '输入格式有误',
  'missing-reference': '引用内容缺失',
  'duplicate-id': '标识重复',
  cycle: '公式存在循环引用',
  unit: '计算单位不匹配',
  unknown: '条件尚未确定',
  unsupported: '当前尚不支持此机制',
  arithmetic: '数值计算有误',
};
const lookup = (labels: Record<string, string>, value: string, fallback: string) =>
  Object.hasOwn(labels, value) ? labels[value] : fallback;
/** Translate a calculation diagnostic code into a concise user-facing label. */
export const diagnosticLabel = (value: string) => lookup(diagnostics, value, '计算需要检查');
/** Resolve display names for built-in formula definitions, falling back to the raw ID. */
export function definitionLabel(id: string): string {
  const known: Record<string, string> = { 'ordinary-hit': '普通伤害公式' };
  return lookup(known, id, id || '缺失定义');
}
/** Resolve a human-readable actor label from the candidate roster, with positional fallback. */
export function actorLabel(project: Project, id: string): string {
  const name = project.candidate.actors.find(entry => entry.id === id)?.name;
  if (name) return name;
  const index = project.candidate.actors.findIndex(entry => entry.id === id);
  return index < 0 ? '缺失角色' : `角色${index + 1}`;
}
/** Format a scene-effect hit label, appending a recipient suffix when not already present. */
export function sceneHitLabel(scene?: SceneDefinition) {
  if (!scene) return '场景冲击';
  const suffix = scene.hits?.[0]?.recipient === 'character' ? ' · 高能打击' : ' · 冲击波';
  return scene.name.endsWith(suffix) ? scene.name : scene.name + suffix;
}
/** Build a human-readable timeline record label covering reactions, scene hits, skills, and damage hits. */
export function formatRecordLabel(
  project: Project,
  record: Project['timeline'][number],
  fallbackIndex?: number,
): string {
  if (record.reactionEvent) return damageFamilyLabel(record.reactionEvent.family);
  if (record.sceneHit) return sceneHitLabel(matchingSceneHits(project.sceneEffects, record.sceneHit.scene)[0]?.definition);
  if (record.observedReaction) return (record.crystalElement ? realElementLabel(record.crystalElement)+'元素' : '') + observedReactionNames[record.observedReaction];
  if (record.aura) return realElementLabel(record.aura.element)+'元素附着';
  if (record.particleSource) return record.particleEffect ? '拾取元素微粒' : '拾取无元素微粒';
  if (record.fieldSwitch) return '切换上场';
  if (record.kind==='state-change' && record.facts?.currentEnergy) return '元素能量记录';
  if (record.kind === 'capture') {
    const skill = project.candidate.actors.find(actor => actor.id === record.actor)?.build?.character.talents.find(skill => skill.id === record.skillId);
    return `${skill?.name ?? '技能'} · 锁面板点`;
  }
  if (record.kind === 'action' && record.skillId) {
    const skill = project.candidate.actors.find(actor => actor.id === record.actor)?.build?.character.talents.find(skill => skill.id === record.skillId);
    if (skill?.name) return skill.name;
  }
  if (record.damage) {
    const actor = project.candidate.actors.find(entry => entry.id === record.actor);
    const selected = findBuildHit(actor?.build, record.damage.hit);
    return selected ? (selected.talent?.name ?? ('name' in selected.entity ? selected.entity.name : selected.entity.identity.name)) + ' · ' + selected.hit.name : record.damage.hit.hitId;
  }
  const index = fallbackIndex ?? project.timeline.filter(entry => entry.kind === record.kind).findIndex(entry => entry.id === record.id);
  return `${record.kind === 'damage' ? '命中' : '动作'}${index + 1}`;
}

/** Look up a timeline record by ID and delegate to `formatRecordLabel`. */
export function recordLabel(project: Project, id: string): string {
  const record = project.timeline.find(entry => entry.id === id);
  return record ? formatRecordLabel(project, record) : '缺失记录';
}
/** Map low-level project operation errors to concise user-facing Chinese messages. */
export const errorLabel = (message: string) =>
  message.includes('JSON') ? '项目文件格式无法识别，请检查后重试。' : '操作未完成，请检查项目文件与计算规则。';

/** Preserve localized Chinese errors while masking raw English exceptions in local-data flows. */
export const localDataErrorLabel = (message: string) =>
  /[\u3400-\u9fff]/.test(message) ? message : '资料操作未完成，请检查文件或存储位置后重试。';

/** Display labels for extended combat and equipment stats (distinct from `accountStatLabels`). */
export const realStatLabels: Record<string, string> = {
  hp: '生命值',
  hpPercent: '生命值加成',
  attack: '攻击力',
  attackPercent: '攻击力加成',
  defense: '防御力',
  defensePercent: '防御力加成',
  critRate: '暴击率',
  critDamage: '暴击伤害',
  energyRecharge: '充能效率',
  elementalMastery: '元素精通',
  physicalBonus: '物理伤害加成',
  anemoBonus: '风元素伤害加成',
  geoBonus: '岩元素伤害加成',
  electroBonus: '雷元素伤害加成',
  hydroBonus: '水元素伤害加成',
  pyroBonus: '火元素伤害加成',
  cryoBonus: '冰元素伤害加成',
  dendroBonus: '草元素伤害加成',
  healingBonus: '治疗加成',
  incomingHealingBonus: '受治疗加成',
  equipmentHealing: '本次装备治疗量',
  equipmentBaseHealingTotal: '装备效果全程基础回复量',
  equipmentBaseHealingTick: '装备效果单次基础回复量',
};
/** Translate an extended combat stat key into its Chinese label. */
export const realStatLabel = (key: string) => lookup(realStatLabels, key, '未识别属性');
// Keep exact keys and trailing '%' suffixes: StatLabel.vue, StatPicker.vue, and effect-children.ts depend on them (distinct from realStatLabels).
export const accountStatLabels: Record<StatKey, string> = {
  hp: '生命值',
  hpPercent: '生命值%',
  attack: '攻击力',
  attackPercent: '攻击力%',
  defense: '防御力',
  defensePercent: '防御力%',
  critRate: '暴击率',
  critDamage: '暴击伤害',
  energyRecharge: '充能效率',
  elementalMastery: '元素精通',
  physicalBonus: '物理伤害加成',
  anemoBonus: '风元素伤害加成',
  geoBonus: '岩元素伤害加成',
  electroBonus: '雷元素伤害加成',
  hydroBonus: '水元素伤害加成',
  pyroBonus: '火元素伤害加成',
  cryoBonus: '冰元素伤害加成',
  dendroBonus: '草元素伤害加成',
  healingBonus: '治疗加成',
};
/** Return whether an account stat key stores a fractional ratio rather than a flat numeric value. */
export const ratioStat = (stat: StatKey) => !['hp', 'attack', 'defense', 'elementalMastery'].includes(stat);
const realElementLabels: Readonly<Record<string, string>> = {
  physical: '物理',
  anemo: '风',
  geo: '岩',
  electro: '雷',
  hydro: '水',
  pyro: '火',
  cryo: '冰',
  dendro: '草',
};
/** Translate an element key (including `physical`) into its Chinese label. */
export const realElementLabel = (key: string) => lookup(realElementLabels, key, '未知元素');
/** Canonical weapon type filter options shared by catalog pickers and compendium views. */
export const weaponTypeOptions = [
  { id: 'WEAPON_SWORD_ONE_HAND', name: '单手剑', icon: 'dullblade' },
  { id: 'WEAPON_CLAYMORE', name: '双手剑', icon: 'wastergreatsword' },
  { id: 'WEAPON_POLE', name: '长柄武器', icon: 'beginnersprotector' },
  { id: 'WEAPON_BOW', name: '弓', icon: 'huntersbow' },
  { id: 'WEAPON_CATALYST', name: '法器', icon: 'apprenticesnotes' },
] as const;
const weaponTypeLabels: Readonly<Record<string, string>> = Object.fromEntries(
  weaponTypeOptions.map(item => [item.id, item.name]),
);
/** Translate a weapon type ID into its Chinese label. */
export const weaponTypeLabel = (key: string): string => lookup(weaponTypeLabels, key, '未知武器');
/** Element/neutral tone identifier shared by charts and UI badges. */
export type ChartTone = 'anemo' | 'geo' | 'electro' | 'dendro' | 'hydro' | 'pyro' | 'cryo' | 'neutral';
const damageFamilyLabels: Readonly<Record<string, string>> = {
  ordinary: '普通直伤',
  'stellar-swirl': '星扩散',
  'stellar-conduct': '星超导',
  'lunar-charged': '月感电',
  'lunar-bloom': '月绽放',
  'lunar-crystallize': '月结晶',
  transformative: '剧变反应',
  burning: '燃烧',
  superconduct: '超导',
  swirl: '扩散',
  'electro-charged': '感电',
  shatter: '碎冰',
  overloaded: '超载',
  bloom: '绽放',
  burgeon: '烈绽放',
  hyperbloom: '超绽放',
};
/** Translate a damage-family or reaction key into its Chinese label, falling back to the raw key. */
export const damageFamilyLabel = (key: string) => lookup(damageFamilyLabels, key, key);

/** Display labels for canonical damage formula multiplier parts. */
export const realPartsLabels: Readonly<Record<string, string>> = {
  attack: '攻击力',
  multiplier: '技能倍率',
  bonus: '增伤乘区',
  crit: '暴击乘区',
  defense: '防御乘区',
  resistance: '抗性乘区',
};

const buffEnumLabels: Readonly<Record<string, string>> = {
  none: '无',
  skill: '元素战技',
  burst: '元素爆发',
  left: '左手',
  right: '右手',
  other: '其他',
  'world-or-room': '大世界或普通室内',
  domain: '秘境',
  'trounce-domain': '征讨领域',
  'spiral-abyss': '深境螺旋',
  'other-scene': '其他场景',
  'other-movement': '其他移动状态',
  gliding: '滑翔',
  'underwater-sprint': '水下冲刺',
};
/** Translate a shared combat/condition enum token (including elements & reactions) into Chinese, falling back verbatim. */
export const buffEnumLabel = (key: string) =>
  Object.hasOwn(buffEnumLabels, key) ? buffEnumLabels[key]
    : Object.hasOwn(realElementLabels, key) ? realElementLabels[key]
      : Object.hasOwn(damageFamilyLabels, key) ? damageFamilyLabels[key]
        : key;

/** Canonical Chinese labels for the five artifact slots. */
export const artifactSlotLabels: Readonly<Record<ArtifactItem['slot'], string>> = {
  flower: '生之花',
  plume: '死之羽',
  sands: '时之沙',
  goblet: '空之杯',
  circlet: '理之冠',
};
/** Canonical full Chinese labels for combat attack and talent categories. */
export const attackCategoryLabels: Readonly<Record<string, string>> = {
  normal: '普通攻击',
  charged: '重击',
  plunge: '下落攻击',
  skill: '元素战技',
  burst: '元素爆发',
  other: '追加伤害',
};
/** Canonical compact Chinese labels for combat attack categories. */
export const compactAttackCategoryLabels: Readonly<Record<string, string>> = {
  normal: '普攻',
  charged: '重击',
  plunge: '下落',
  skill: '战技',
  burst: '爆发',
  other: '追加伤害',
};
/** Replace constructed ` · ` middle-dot separators with single spaces while preserving official middle-dot names. */
export const stripSeparatorDot = (text: string): string => text.replace(/\s+·\s+/g, ' ').trim();
/** Display labels for timeline swimlane layers. */
export const timelineLayerLabels: Readonly<Record<'action' | 'damage' | 'buffs' | 'energy' | 'state', string>> = {
  action: '动作',
  damage: '伤害点',
  buffs: '增益',
  energy: '充能',
  state: '状态',
};
