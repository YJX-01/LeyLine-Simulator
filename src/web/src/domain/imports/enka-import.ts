import { clonePlain } from '@leyline/engine';
import { enkaAvatarSchema, enkaResponseSchema } from '@leyline/schema';
import { weaponRefinementLimit, type ArtifactItem, type StatKey } from '@leyline/schema';
import { getCharacter, getWeapon, getArtifactSet } from '@leyline/game-data';
import mapping from 'virtual:leyline-display/enka-catalog';
import { loadAccountGameData } from '../account/account-presentation';
import { cloneAccount, parseAccount, type LocalAccount, type AccountCharacter, type AccountSlot } from '../account/account';
import { planShowcaseInventory } from '../account/showcase-inventory';
import { validateAccountArtifact } from '../account/account-real';
import { ratioStat } from '../shared/workbench-labels';
import { createBuildSnapshot } from '../account/build-snapshot';

const stats: Record<string, StatKey> = {
  HP: 'hp',
  HP_PERCENT: 'hpPercent',
  ATTACK: 'attack',
  ATTACK_PERCENT: 'attackPercent',
  DEFENSE: 'defense',
  DEFENSE_PERCENT: 'defensePercent',
  CRITICAL: 'critRate',
  CRITICAL_HURT: 'critDamage',
  CHARGE_EFFICIENCY: 'energyRecharge',
  ELEMENT_MASTERY: 'elementalMastery',
  HEAL_ADD: 'healingBonus',
  PHYSICAL_ADD_HURT: 'physicalBonus',
  FIRE_ADD_HURT: 'pyroBonus',
  ELEC_ADD_HURT: 'electroBonus',
  WATER_ADD_HURT: 'hydroBonus',
  GRASS_ADD_HURT: 'dendroBonus',
  WIND_ADD_HURT: 'anemoBonus',
  ROCK_ADD_HURT: 'geoBonus',
  ICE_ADD_HURT: 'cryoBonus',
};
const slots: Record<string,AccountSlot> = { EQUIP_BRACER:'flower',EQUIP_NECKLACE:'plume',EQUIP_SHOES:'sands',EQUIP_RING:'goblet',EQUIP_DRESS:'circlet' };
const characterMap: Record<string,{id:string;skills:number[];skillDepotId?:number}> = mapping.characters;
const weaponMap: Record<string,string> = mapping.weapons;
const setMap: Record<string,string> = mapping.sets;
const hash = async (content:string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(content))),byte=>byte.toString(16).padStart(2,'0')).join('');
function stat(name:string,value:number|undefined) {
  const stat = stats[name.replace(/^FIGHT_PROP_/,'')];
  if (!stat || value === undefined || !Number.isFinite(value) || value <= 0) throw new Error('存在尚未支持或缺失的装备词条。');
  return { stat,value:value/(ratioStat(stat)?100:1) };
}
export interface EnkaPreview { accountId:string; uid:string; nickname:string; ttl:number; rows:{character:AccountCharacter; before?:string; action:'add'|'complete'|'update'}[]; skipped:string[] }
export async function previewEnkaImport(input:unknown,uid:string,account:LocalAccount):Promise<EnkaPreview> {
  const response = enkaResponseSchema.parse(input);
  if (response.uid !== undefined && String(response.uid) !== uid) throw new Error('响应 UID 与查询不一致，未读取。');
  const data = await loadAccountGameData();
  const {recordedRolls}=await import('../account/artifact-rolls');
  const preview:EnkaPreview = { accountId:account.id,uid,nickname:response.playerInfo.nickname??'',ttl:Math.max(0,response.ttl??60),rows:[],skipped:[] };
  const rawHash = await hash(JSON.stringify(input));
  const seen = new Set<string>();
  for (const raw of response.avatarInfoList??[]) {
    let label='展柜角色';
    try {
      const value=enkaAvatarSchema.parse(raw);
      const base=characterMap[String(value.avatarId)];
      const multiForm=['aether','lumine','manekin','manekina'].includes(base?.id);
      const entry=multiForm?characterMap[`${value.avatarId}-${value.skillDepotId}`]:base;
      label=data.catalog.characters.find(character=>character.id===entry?.id)?.name??`角色 ${value.avatarId}`;
      if (!entry && multiForm) throw new Error(value.skillDepotId === undefined
        ? '展柜未提供角色形态编号，无法识别天赋。' : `角色形态编号 ${value.skillDepotId} 尚缺已核验的展柜技能映射。`);
      if (!entry) throw new Error('当前角色目录尚未收录，暂不能导入。');
      if (entry.skillDepotId!==undefined && value.skillDepotId!==entry.skillDepotId) throw new Error('该角色的天赋形态与已核验资料不一致，暂不能导入。');
      if (entry.skills.length > 0 && entry.skills.length < 3) throw new Error('该形态没有完整的三项战斗天赋，当前培养数据无法表达不存在的天赋，暂不能导入。');
      if (entry.skills.length!==3) throw new Error('当前导入器尚缺该角色的天赋编号适配，暂不能导入；无需调整游戏内的展柜设置。');
      if (seen.has(entry.id)) throw new Error('展柜中角色身份重复。');
      seen.add(entry.id);
      const weaponEntry = value.equipList.find(item => item.weapon);
      const weaponId = weaponEntry && weaponMap[String(weaponEntry.itemId)];
      if (!weaponEntry?.weapon||!weaponId) throw new Error('缺少武器或武器身份未收录。');
      const [character,weapon]=await Promise.all([getCharacter(entry.id),getWeapon(weaponId)]);
      if (character.identity.weaponType!==weapon.weaponType) throw new Error('角色与武器类型不匹配。');
      const artifacts:ArtifactItem[]=[];
      for (const item of value.equipList.filter(item=>item.reliquary)) {
        const slot = slots[item.flat.equipType ?? ''];
        const setId = setMap[String(item.flat.setId ?? /^UI_RelicIcon_(\d+)_/.exec(item.flat.icon)?.[1])];
        const rarity = item.flat.rankLevel;
        if (!slot||!setId||(rarity!==4&&rarity!==5)||!item.flat.reliquaryMainstat) throw new Error('圣遗物存在未支持的星级、部位或套装。');
        if (artifacts.some(item=>item.slot===slot)) throw new Error('圣遗物部位重复。');
        const primary=stat(item.flat.reliquaryMainstat.mainPropId,item.flat.reliquaryMainstat.statValue??item.flat.reliquaryMainstat.propValue);
        const piece:ArtifactItem={id:`showcase:${uid}:${value.avatarId}:${slot}`,setId,slot,rarity,level:item.reliquary!.level-1,mainStat:primary.stat,
          substats:(item.flat.reliquarySubstats??[]).map(sub=>stat(sub.appendPropId??sub.appendPropID??'',sub.statValue??sub.propValue)),
          source:{format:'enka-showcase',key:`${uid}/${value.avatarId}/${slot}`,fingerprint:await hash(JSON.stringify(item))} };
        recordedRolls(piece,item.reliquary!.appendPropIdList);
        const expected = data.main[rarity][piece.mainStat][piece.level];
        const tolerance = ratioStat(piece.mainStat) ? 0.000500001 : 0.500000001;
        if (!Number.isFinite(expected) || Math.abs(primary.value - expected) > tolerance) throw new Error('圣遗物主词条与星级、强化等级不符。');
        validateAccountArtifact(piece);
        artifacts.push(piece);
      }
      const sets=await Promise.all([...new Set(artifacts.map(item=>item.setId))].map(id=>getArtifactSet(id)));
      if (artifacts.some(item => !sets.some(set => set.id === item.setId && set.rarities.includes(item.rarity) && set.slots.includes(item.slot)))) throw new Error('圣遗物星级或部位不在套装的合法集合中。');
      const prop=(id:string)=>Number(value.propMap[id]?.val??value.propMap[id]?.ival);
      const levels=entry.skills.map(id=>value.skillLevelMap[String(id)]);
      if (levels.some(level=>level===undefined)) throw new Error('缺少天赋等级，未使用默认值填补。');
      const refinements=Object.values(weaponEntry.weapon.affixMap??{});
      if (!refinements.length && weaponRefinementLimit(weapon) > 1) throw new Error('缺少武器精炼等级。');
      if (refinements.some(value => value + 1 > weaponRefinementLimit(weapon))) throw new Error('武器精炼超出该武器的可用档位。');
      const current=account.characters.find(item=>item.build?.character.id===entry.id)
        ?? account.characters.find(item=>!item.build && item.name===character.identity.name);
      const prior = current?.showcase?.uid === uid ? current.showcase : undefined;
      const priorId = prior?.build.sources.find(source => source.kind === 'recording')?.id;
      const revision = Number(/\.r(\d+)$/.exec(priorId ?? '')?.[1] ?? 0);
      const recordingId = priorId && prior?.rawHash === rawHash ? priorId : ['enka.showcase', uid, value.avatarId, 'r' + (revision + 1)].join('.');
      const recordingSource = { id: recordingId, kind: 'recording' as const, reference: recordingId };
      const build = createBuildSnapshot(
        {
          dataVersion: data.catalog.version,
          character,
          weapon,
          artifactMain: data.main,
          sets,
          level: prop('4001'),
          ascension: prop('1002'),
          constellation: value.talentIdList?.length ?? 0,
          talents: { normal: levels[0], skill: levels[1], burst: levels[2] },
          weaponLevel: weaponEntry.weapon.level,
          weaponAscension: weaponEntry.weapon.promoteLevel,
          refinement: (refinements[0] ?? 0) + 1,
          artifacts: artifacts.map(item => ({ ...item, inventory: null, sourceRefs: [recordingSource.id] })),
        },
        { sources: [...data.sources, recordingSource], artifactMainSourceRefs: data.artifactMainSourceRefs },
      );
      preview.rows.push({
        action: current?.build?.weapon ? 'update' : current ? 'complete' : 'add',
        before: current ? JSON.stringify(current) : undefined,
        character: {
          ...current,
          id: current?.id ?? crypto.randomUUID(),
          name: current?.name ?? character.identity.name,
          attack: 0,
          weapon: weapon.name,
          equipment: { ...current?.equipment },
          build: { ...build, artifacts: [], sets: [] },
          showcase: {
            uid,
            avatarId: value.avatarId,
            fetchedAt: new Date().toISOString(),
            rawHash,
            build: { ...build, weapon },
          },
        },
      });
    } catch(cause) { preview.skipped.push(`${label}：${cause instanceof Error && cause.name === 'ZodError'?'培养或装备数值不在当前支持范围，请在预览中核对。':cause instanceof Error?cause.message:'资料解析失败。'}`); }
  }
  return preview;
}
export function confirmEnkaImport(account:LocalAccount,preview:EnkaPreview,selectedIds:string[],importArtifacts=false):number {
  if (account.id!==preview.accountId) throw new Error('账号已切换，请重新查询。');
  if(account.uid && account.uid!==preview.uid)throw new Error('UID 与当前账号绑定不一致，请先修改账号信息或切换账号。');
  const next = cloneAccount(account);
  next.uid = preview.uid;
  let count = 0;
  for (const row of preview.rows.filter(row => selectedIds.includes(row.character.id))) {
    const index = next.characters.findIndex(item => item.id === row.character.id);
    if (row.before ? index < 0 || JSON.stringify(next.characters[index]) !== row.before : index >= 0 || next.characters.some(item => item.name === row.character.name)) {
      throw new Error('预览后角色资料已变化，请重新查询。');
    }
    const character = clonePlain(row.character) as AccountCharacter;
    if (index >= 0) next.characters[index] = character;
    else next.characters.push(character);
    count++;
  }
  if (!count) throw new Error('请先选择要导入的角色。');
  if(importArtifacts) {
    const characters=next.characters.filter(character=>selectedIds.includes(character.id));
    const plan=planShowcaseInventory(next,characters);
    next.artifacts=plan.next.artifacts;
    for(const character of characters) {
      character.equipment=Object.fromEntries(plan.items[character.id].map(item=>[item.slot,item.id]));
    }
  }
  const valid = parseAccount(next);
  account.characters = valid.characters;
  account.artifacts = valid.artifacts;
  account.uid = valid.uid;
  return count;
}
export { showcaseArtifact } from '../account/showcase-inventory';
