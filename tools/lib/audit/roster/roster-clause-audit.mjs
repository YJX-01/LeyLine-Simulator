import { auditBuild, novice } from './roster-audit-settings.mjs';

// Each sentence must describe a noncombat outcome. A map marker can share a talent with healing or resource gain.
const noncombatPassiveSentences = [
  /^在小地图上显示周围(?:的[^，。]+区域特产的位置|能产出锻造用矿石的矿脉位置)(?:，在影域中亦能提供相同的佑助)?$/,
  /^在[^，。]+执行(?:时长为\d+小时的)?探索派遣任务时，(?:获得的奖励增加|消耗的时间缩短)\d+%$/,
  /^完美烹饪[^，。]*食物时，有\d+%概率(?:获得\d+倍产出|额外获得一个「奇怪的」品质的同种料理)$/,
  /^合成[^，。]+时，有\d+%的?概率(?:获得\d+倍产出|返还部分合成材料|额外产生一份地区相同的其他随机天赋素材，等阶与合成(?:后获得|所消耗)的素材相同)$/,
  /^锻造[^，。]+时，返还\d+%消耗的矿石$/,
  /^制作[^，。]+类摆设时，有\d+%概率返还部分材料$/,
  /^突破[^，。]+时，消耗的摩拉数量减少\d+%$/,
  /^[^，。]+在队伍中时，队伍中自己的角色接近(?:产出禽肉、兽肉与冷鲜肉的小动物|晶蝶等部分生物)时，不会(?:轻易)?惊动它们$/,
  /^有效对象可参考图鉴中「生物志 \/ 野生动物」的「其他」分类$/,
  /^队伍中自己的角色通过攻击树木获取木材时，有\d+%的几率获得额外的木材$/,
  /^旅行者在稻妻成功钓鱼时，因为托马的帮助，有\d+%概率获得\d+倍产出$/,
  /^[^，。]+使用食物时，有\d+%概率获得一个调味剂食材$/,
  /^(?:此外，)?(?:在挪德卡莱，)?[^，。]*通过某种途径来改变[^，。]+的外观…$/,
  /^此外，菲林斯似乎能听懂狂猎的低语…$/,
  /^此外，对受到月矩力影响的部分小动物，菈乌玛似乎有着特殊的亲和力…$/,
];

const stripMarkup = text => text.replace(/\{LINK#[^}]+\}|\{\/LINK\}|<[^>]+>/g, '');

function hasOnlyNoncombatEffects(text) {
  const sentences = stripMarkup(text).split(/[。！\n]+/).map(sentence => sentence.trim()).filter(Boolean);
  return sentences.length > 0 && sentences.every(sentence => noncombatPassiveSentences.some(pattern => pattern.test(sentence)));
}

/** Compare each granted talent-level change with the talent named by its local source clause. */
export function auditCharacterClauses(entities, engine, verifiedForms = new Set(), verifiedBuffs = new Set()) {
  const rows = [], weapons = new Map(entities.weapons.map(weapon => [weapon.id, weapon]));
  for (const character of entities.characters) {
    const base = { ...auditBuild(character, weapons.get(novice[character.identity.weaponType])), level: 90, ascension: 6 };
    const grantCache = new Map();
    function grants(ascension, constellation) {
      const key = ascension + '/' + constellation;
      if (!grantCache.has(key)) {
        const effects = engine.grantedBuildEffects({ ...base, ascension, constellation });
        grantCache.set(key, new Set(effects.map(grant => grant.effect.identity.id)));
      }
      return grantCache.get(key);
    }
    const cache = new Map();
    function levels(rank) {
      if (!cache.has(rank)) {
        const team = engine.prepareStructuredBuilds([{ id: 'actor', build: { ...base, constellation: rank } }]);
        if (!team.ok) throw new Error(character.id + ': invalid constellation build');
        const setup = { targets: [], team: { inputs: {}, facts: {}, actorFacts: {} }, events: [], factIntervals: [], sources: [] };
        const actor = engine.createStructuredCombatContext(team.team, setup).actors[0];
        cache.set(rank, new Map(actor.talents.map(t => [t.id, t.level])));
      }
      return cache.get(rank);
    }
    for (const group of ['passives', 'constellations']) for (const [i, branch] of character[group].entries()) {
      const row = { entity: character.id, field: '/' + group + '/' + i, name: branch.name, text: stripMarkup(branch.description), grantIds: branch.ruleIds.map(r => r.id) };
      if (group === 'constellations' && branch.talentBonuses?.length) {
        const text = stripMarkup(branch.description).replaceAll('*', '');
        const named = character.talents.filter(t => text.includes(t.name) || t.category === 'normal' && text.includes('普通攻击'));
        const prior = levels(branch.rank - 1), current = levels(branch.rank);
        row.levelChanges = character.talents.map(t => ({ id: t.id, value: current.get(t.id) - prior.get(t.id), expected: named.includes(t) ? 3 : 0 }));
        row.verifiedLevels = named.length > 0 && row.levelChanges.every(change => change.value === change.expected) && /3级/.test(text);
        const clauses = named.reduce((line, talent) => line.replaceAll(talent.name, '天赋'), text);
        const bonusOnly = clauses.split(/[。！\n]+/).map(part => part.trim()).filter(Boolean).every(part => /技能等级提[高升]3级|至多提升至15级/.test(part));
        if (row.verifiedLevels && bonusOnly) row.status = '技能加级全条核对';
      }
      if (row.grantIds.length) {
        const rules = new Map();
        for (const buff of character.metadata[group][i].buffs ?? []) {
          for (const [index, modifier] of buff.modifiers.entries()) {
            const id = index ? buff.id + '.' + index : buff.id;
            const ascension = Math.max(branch.unlockAscension ?? 0, buff.activation?.ascension ?? 0);
            const constellation = Math.max(branch.rank ?? 0, buff.activation?.constellation ?? 0, modifier.constellation ?? 0);
            rules.set(id, grants(ascension, constellation).has(id)
              && (ascension === 0 || !grants(ascension - 1, constellation).has(id))
              && (constellation === 0 || !grants(ascension, constellation - 1).has(id)));
          }
        }
        row.grantGate = rules.size === row.grantIds.length && row.grantIds.every(id => rules.get(id));
      }
      if (group === 'passives' && !row.status && !row.grantIds.length && hasOnlyNoncombatEffects(row.text)) row.status = '生活用途';
      if (verifiedForms.has(character.id) && group === 'passives') row.status = i === 2 ? '生活用途' : '战斗贡献已按形态核对';
      if (verifiedBuffs.has(character.id + row.field)) row.status = '战斗贡献已逐条件核对';
      if (character.id === 'aloy' && group === 'constellations' && row.text === '点亮此人一方星空之刻尚未到来。' && !row.grantIds.length && !branch.talentBonuses?.length) row.status = '未开放的命座';
      row.status ??= '战斗贡献待逐条件验收';
      rows.push(row);
    }
  }
  return { rows, summary: { passiveClauses: rows.filter(r => r.field.startsWith('/passives')).length,
    constellationClauses: rows.filter(r => r.field.startsWith('/constellations')).length, pureTalentLevelClauses: rows.filter(r => r.status === '技能加级全条核对').length,
    noncombatClauses: rows.filter(r => r.status === '生活用途').length, inactiveConstellations: rows.filter(r => r.status === '未开放的命座').length, clauseGrantChecks: rows.filter(r => r.grantGate !== undefined).length,
    clauseGateFailures: rows.filter(r => r.grantGate === false).length, characterCombatClausesPending: rows.filter(r => r.status === '战斗贡献待逐条件验收').length } };
}
