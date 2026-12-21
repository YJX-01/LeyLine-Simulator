import { storageKeyFor } from '@leyline/schema/version';
import { packDocument, unpackDocument } from '../../domain/shared/content-document';
import { defineStore } from 'pinia';
import { ref, shallowRef } from 'vue';
import type { StatKey } from '@leyline/schema';
import { configurationSignature, effectiveStatOptions, defaultEffectiveStats, effectiveStatGroups } from '../../domain/account/character-loadout-name';
import { parseAccount, type AccountCharacter, type LocalAccount } from '../../domain/account/account';
import { removeInvalidStorageKey } from '../../platform/local-cache-cleanup';

export interface CharacterLoadout { id: string; name: string; accountId: string; characterId: string; snapshot: LocalAccount }
const key = storageKeyFor('character-loadouts');
const favoriteKey = storageKeyFor('character-favorites');
const configurationKey = (accountId: string, characterId: string, presetId: string) => JSON.stringify([accountId, characterId, presetId]);

const effectiveKey = storageKeyFor('effective-stats');
function writeStorageSafe(storageKey: string, text: string) {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(storageKey, text);
  } catch {
    try { localStorage.removeItem(storageKey); } catch { /* Keep IndexedDB authoritative when localStorage quota is full. */ }
  }
}
function writePreferences(storageKey: string, next: Record<string, number | StatKey[]>, commit?: () => void) {
  const previous = typeof localStorage === 'undefined' ? null : localStorage.getItem(storageKey);
  if (typeof localStorage !== 'undefined') localStorage.setItem(storageKey, JSON.stringify(next));
  try { commit?.(); }
  catch (cause) {
    if (typeof localStorage !== 'undefined') {
      if (previous === null) localStorage.removeItem(storageKey);
      else localStorage.setItem(storageKey, previous);
    }
    throw cause;
  }
}
export const useCharacterLoadoutsStore = defineStore('character-loadouts', () => {
  const loadouts = shallowRef<CharacterLoadout[]>([]);
  const error = ref('');
  const favorites=ref<Record<string,number>>({});
  try {
    const rawText = typeof localStorage === 'undefined' ? null : localStorage.getItem(favoriteKey);
    if (rawText !== null) {
      const raw = JSON.parse(rawText);
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) removeInvalidStorageKey(favoriteKey);
      else for (const [id, level] of Object.entries(raw)) {
        if (typeof level === 'number' && Number.isInteger(level) && level >= 0 && level <= 3) favorites.value[id] = level;
      }
    }
  } catch { removeInvalidStorageKey(favoriteKey); }
  function favoriteLevel(accountId: string, characterId: string, presetId = '') {
    const level = favorites.value[configurationKey(accountId, characterId, presetId)] ?? 0;
    if (presetId) return level;
    // Older versions stored a second, independent rating on the character card.
    return Math.max(level, favorites.value[`${accountId}/${characterId}`] ?? 0);
  }
  function setPreferredMark(marks: Record<string, number>, accountId: string, characterId: string, level: number) {
    delete marks[`${accountId}/${characterId}`];
    marks[configurationKey(accountId, characterId, '')] = level;
  }
  function writeFavorites(next: Record<string, number>, commit?: () => void) {
    writePreferences(favoriteKey, next, commit);
    favorites.value = next;
  }
  function setFavorite(accountId:string,characterId:string,level:number,presetId?:string) {
    if(!Number.isInteger(level) || level<0 || level>3)throw new Error('收藏等级无效。');
    const next={...favorites.value};
    if (presetId) {
      const id = configurationKey(accountId, characterId, presetId);
      if (level) next[id] = level;
      else delete next[id];
    } else {
      setPreferredMark(next, accountId, characterId, level);
    }
    writeFavorites(next);
  }

  const effective = ref<Record<string,StatKey[]>>({});
  try {
    const rawText = typeof localStorage === 'undefined' ? null : localStorage.getItem(effectiveKey);
    if (rawText !== null) {
      const raw = JSON.parse(rawText);
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) removeInvalidStorageKey(effectiveKey);
      else for (const [id, stats] of Object.entries(raw)) {
        if (Array.isArray(stats) && stats.every(stat => effectiveStatOptions.includes(stat))) effective.value[id] = [...new Set(stats)] as StatKey[];
      }
    }
  } catch { removeInvalidStorageKey(effectiveKey); }
  function effectiveStats(accountId:string,characterId:string,name='') {
    const selected=effective.value[`${accountId}/${characterId}`];
    return selected ? effectiveStatGroups.filter(group=>group.members.some(stat=>selected.includes(stat))).flatMap(group=>group.members) : defaultEffectiveStats(name);
  }
  function setEffectiveStats(accountId:string,characterId:string,stats:StatKey[],commit?:()=>void) {
    const next={...effective.value,[`${accountId}/${characterId}`]:[...new Set(stats.filter(stat=>effectiveStatOptions.includes(stat)))]};
    writePreferences(storageKeyFor('effective-stats'), next, commit);
    effective.value=next;
  }
  function persist(next:CharacterLoadout[]) {
    const content=JSON.stringify(packDocument('character-loadouts', next));
    if(new TextEncoder().encode(content).byteLength>8*1024*1024)throw new Error('配装方案超过本地保存大小上限。');
    writeStorageSafe(key,content);loadouts.value=next;
  }
  function replaceAll(next:CharacterLoadout[],commit:()=>void) {
    if(error.value)throw new Error(error.value);
    const before=loadouts.value;persist(next);
    try{commit();}catch(cause){persist(before);throw cause;}
  }
  function removeConfigurations(accountId: string, characterId: string, presetId: string,
    plan: { removedIds: readonly string[]; promotedId: string; removedCharacter: boolean }, commit: () => void) {
    if (plan.removedCharacter) return removeCharacter(accountId, characterId, commit);
    if (error.value) throw new Error(error.value);
    const next = loadouts.value.filter(item => !plan.removedIds.includes(item.id));
    const marks = { ...favorites.value };
    for (const id of plan.removedIds) delete marks[configurationKey(accountId, characterId, id)];
    if (!presetId) {
      setPreferredMark(marks, accountId, characterId, plan.promotedId ? favoriteLevel(accountId, characterId, plan.promotedId) : 0);
    }
    writeFavorites(marks, () => next.length === loadouts.value.length ? commit() : replaceAll(next, commit));
  }
  function removeCharacter(accountId:string,characterId:string,commit:()=>void) {
    if(error.value)throw new Error(error.value);
    const preferenceId=`${accountId}/${characterId}`;
    const next=loadouts.value.filter(item=>item.accountId!==accountId || item.characterId!==characterId);
    const nextFavorites={...favorites.value},nextEffective={...effective.value};
    for (const id of ['', ...loadouts.value.filter(item=>item.accountId===accountId && item.characterId===characterId).map(item=>item.id)]) {
      delete nextFavorites[configurationKey(accountId, characterId, id)];
    }
    delete nextFavorites[preferenceId];delete nextEffective[preferenceId];
    const writes:[[string,unknown],[string,unknown],[string,unknown]]=[[key,packDocument('character-loadouts', next)],[storageKeyFor('character-favorites'),nextFavorites],[storageKeyFor('effective-stats'),nextEffective]];
    const previous=writes.map(([storageKey])=>[storageKey,typeof localStorage==='undefined'?null:localStorage.getItem(storageKey)] as const);
    try{
      for(const [storageKey,value] of writes)writeStorageSafe(storageKey,JSON.stringify(value));
      commit();
    }catch(cause){
      try{if(typeof localStorage!=='undefined')for(const [storageKey,value] of previous)if(value===null)localStorage.removeItem(storageKey);else localStorage.setItem(storageKey,value);}
      catch{error.value='角色删除回退失败，请保留当前资料并检查本地存储。';}
      throw cause;
    }
    loadouts.value=next;favorites.value=nextFavorites;effective.value=nextEffective;
  }
  function update(id:string,name:string,account:LocalAccount,character:AccountCharacter) {
    if(!name.trim() || name.length>160)throw new Error('请输入不超过 160 字的方案名称。');
    if(error.value)throw new Error(error.value);
    const existing=loadouts.value.find(item=>item.id===id);
    if(!existing || existing.accountId!==account.id || existing.characterId!==character.id)throw new Error('方案不属于当前账号角色。');
    const ids=new Set(Object.values(character.equipment));
    const snapshot=parseAccount({...account,characters:[character],artifacts:account.artifacts.filter(item=>ids.has(item.id))});
    persist(loadouts.value.map(item=>item.id===id?{...item,name,snapshot}:item));
  }
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(key);
    if (raw) {
      const input = unpackDocument('character-loadouts', JSON.parse(raw));
      if (!Array.isArray(input) || input.length > 50) throw new Error();
      const ids = new Set<string>();
      const next:CharacterLoadout[] = input.map(entry => {
        if (!entry || typeof entry.id !== 'string' || ids.has(entry.id) || typeof entry.name !== 'string' || !entry.name.trim() || entry.name.length > 160) throw new Error();
        ids.add(entry.id);
        const snapshot = parseAccount(entry.snapshot);
        if (snapshot.characters.length !== 1 || snapshot.id !== entry.accountId || snapshot.characters[0].id !== entry.characterId) throw new Error();
        return { id:entry.id, name:entry.name, accountId:entry.accountId, characterId:entry.characterId, snapshot };
      });
      loadouts.value = next;
    }
  } catch {
    removeInvalidStorageKey(key);
    loadouts.value = [];
  }
  function newLoadout(name: string, account: LocalAccount, character: AccountCharacter) {
    if (error.value) throw new Error(error.value);
    if (!name.trim() || name.length > 160) throw new Error('请输入不超过 160 字的方案名称。');
    if (loadouts.value.length >= 50) throw new Error('角色配装方案已达 50 份上限。');
    const selected = new Set(Object.values(character.equipment));
    const snapshot = parseAccount({ ...account, characters:[character], artifacts:account.artifacts.filter(item => selected.has(item.id)) });
    return { id:crypto.randomUUID(), name:name.trim(), accountId:account.id, characterId:character.id, snapshot };
  }
  function save(name: string, account: LocalAccount, character: AccountCharacter) {
    const entry = newLoadout(name, account, character);
    persist([...loadouts.value, entry]);
    return entry.id;
  }
  function adoptPreferred(account: LocalAccount, current: AccountCharacter, name: string, selectedId: string, commit: () => void) {
    if (error.value) throw new Error(error.value);
    const currentSignature = configurationSignature(current);
    const presets = loadouts.value;
    const previous = presets.find(item => item.accountId === account.id && item.characterId === current.id
      && configurationSignature(item.snapshot.characters[0]) === currentSignature);
    if (previous?.id === selectedId) return;
    const alternate = previous ?? newLoadout(name, account, current);
    const marks = { ...favorites.value };
    marks[configurationKey(account.id, current.id, alternate.id)] = favoriteLevel(account.id, current.id, '');
    setPreferredMark(marks, account.id, current.id, favoriteLevel(account.id, current.id, selectedId));
    writeFavorites(marks, () => previous ? commit() : replaceAll([...presets, alternate], commit));
  }
  function loadSnapshot(next: { loadouts: CharacterLoadout[]; favorites: Record<string, number>; effective: Record<string, StatKey[]> }) {
    error.value = '';
    loadouts.value = next.loadouts;
    favorites.value = next.favorites;
    effective.value = next.effective;
    writeStorageSafe(key, JSON.stringify(packDocument('character-loadouts', next.loadouts)));
    writeStorageSafe(favoriteKey, JSON.stringify(next.favorites));
    writeStorageSafe(effectiveKey, JSON.stringify(next.effective));
  }
  return { loadouts, favorites, effective, error, favoriteLevel, setFavorite, save, update, adoptPreferred, removeConfigurations, removeCharacter, replaceAll, effectiveStats, setEffectiveStats, loadSnapshot };
});
