import { storageKeyFor } from '@leyline/schema/version';
import {readRollBasis,type EffectiveRollBasis} from '../../domain/account/effective-roll-basis';
import { defineStore } from 'pinia';
import { ref } from 'vue';
import type { StatKey } from '@leyline/schema';
import { parseAccount, type AccountArtifact, type LocalAccount } from '../../domain/account/account';
import { combinationSignature, normalizeEffectiveStats, type ArtifactCombination } from '../../domain/account/artifact-combinations';
import { effectiveStatOptions } from '../../domain/account/character-loadout-name';
import { removeInvalidStorageKey } from '../../platform/local-cache-cleanup';
const key=storageKeyFor('artifact-combinations');
const artifactFavoritesKey=storageKeyFor('artifact-favorites');
export const useArtifactCombinationsStore=defineStore('artifact-combinations',()=>{
  const combinations=ref<ArtifactCombination[]>([]),error=ref('');
  const artifactFavorites=ref<Record<string,number>>({});
  let stored:string|null=null;
  let mirrorSynchronized=true;
  try {
    const rawText=typeof localStorage==='undefined'?null:localStorage.getItem(artifactFavoritesKey);
    if(rawText!==null){
      const raw=JSON.parse(rawText);
      if(!raw || typeof raw!=='object' || Array.isArray(raw))removeInvalidStorageKey(artifactFavoritesKey);
      else for(const [id,value] of Object.entries(raw))if(Number.isInteger(value) && Number(value)>=1 && Number(value)<=3)artifactFavorites.value[id]=Number(value);
    }
  } catch { removeInvalidStorageKey(artifactFavoritesKey); }
  try {
    stored=typeof localStorage==='undefined'?null:localStorage.getItem(key);
    const raw=JSON.parse(stored ?? '[]');
    if(!Array.isArray(raw) || raw.length>200)throw new Error();
    const ids=new Set<string>();
    combinations.value=raw.map(entry=>{
      if(!entry || typeof entry.id!=='string' || !entry.id || entry.id.length>200 || ids.has(entry.id) || typeof entry.accountId!=='string' || typeof entry.referenceName!=='string' || entry.referenceName.length>200 || !Array.isArray(entry.items) || !entry.items.length || entry.items.length>5 || !Array.isArray(entry.stats) || !entry.stats.length || !entry.stats.every((stat:StatKey)=>effectiveStatOptions.includes(stat)))throw new Error();
      if(entry.nameMode!==undefined && !['auto','custom'].includes(entry.nameMode))throw new Error();
      if(entry.favorite!==undefined && (!Number.isInteger(entry.favorite) || entry.favorite<0 || entry.favorite>3))throw new Error();
      if(entry.name!==undefined && (typeof entry.name!=='string' || !entry.name.trim() || entry.name.length>160))throw new Error();
      ids.add(entry.id);
      const account=parseAccount({kind:'account',id:entry.accountId,name:'组合',characters:[],artifacts:entry.items});
      if(new Set(account.artifacts.map(item=>item.slot)).size!==account.artifacts.length)throw new Error();
      return {id:entry.id,accountId:entry.accountId,items:account.artifacts,stats:normalizeEffectiveStats(entry.stats),referenceName:entry.referenceName,...(entry.nameMode===undefined?{}:{nameMode:entry.nameMode}),basis:readRollBasis(entry.basis),...(entry.name===undefined?{}:{name:entry.name}),...(entry.favorite===undefined?{}:{favorite:entry.favorite})};
    });
  } catch {
    removeInvalidStorageKey(key);
    stored = null;
    combinations.value = [];
  }
  function writeMirror(next:ArtifactCombination[],checkConflict=false) {
    const text=JSON.stringify(next);
    if(typeof localStorage==='undefined'){stored=text;return;}
    if(checkConflict && mirrorSynchronized && localStorage.getItem(key)!==stored)throw new Error('组合库已在其他窗口更新，请重新打开应用。');
    try {
      localStorage.setItem(key,text);stored=text;mirrorSynchronized=true;
    } catch {
      try{localStorage.removeItem(key);}catch{/* Keep IndexedDB authoritative when localStorage quota is full. */}
      stored=null;mirrorSynchronized=false;
    }
  }
  function persist(next:ArtifactCombination[]) {
    if(error.value)throw new Error(error.value);
    const text=JSON.stringify(next);
    if(new TextEncoder().encode(text).byteLength>8*1024*1024)throw new Error('组合资料超过本地保存上限，请先导出备份并整理。');
    writeMirror(next,true);
    combinations.value=next;
  }
  function loadSnapshot(next:ArtifactCombination[]) {
    error.value='';
    combinations.value=next;
    writeMirror(next,false);
  }
  function save(account:LocalAccount,items:AccountArtifact[],stats:StatKey[],referenceName='',id='',commit?:()=>void,name?:string,basis?:EffectiveRollBasis,copy=false) {
    if(copy)id='';
    if(name!==undefined && (!name.trim() || name.length>160))throw new Error('请输入1至160字的组合名称，或使用自动命名。');
    if(!items.length)throw new Error('请至少选择一件圣遗物。');
    if(!normalizeEffectiveStats(stats).length)throw new Error('请选择组合的有效属性。');
    const snapshot=parseAccount({...account,characters:[],artifacts:items});
    if(items.length>5 || new Set(items.map(item=>item.slot)).size!==items.length)throw new Error('每个部位只能选择一件圣遗物。');
    if(id && !combinations.value.some(entry=>entry.id===id && entry.accountId===account.id))throw new Error('组合已不存在，请重新打开。');
    const referenceBasis=readRollBasis(basis);
    const normalized=normalizeEffectiveStats(stats),signature=combinationSignature(items,normalized,referenceBasis,referenceName);
    const duplicate=!id && !copy && combinations.value.find(entry=>entry.accountId===account.id && entry.id!==id && combinationSignature(entry.items,entry.stats,entry.basis,entry.referenceName)===signature);
    if(duplicate){commit?.();return {id:duplicate.id,duplicate:true};}
    if(!id && combinations.value.length>=200)throw new Error('组合已达200份，请先导出备份并整理。');
    const favorite=id?combinations.value.find(entry=>entry.id===id && entry.accountId===account.id)?.favorite:undefined;
    const entry={id:id || crypto.randomUUID(),accountId:account.id,items:snapshot.artifacts,stats:normalized,referenceName,nameMode:name===undefined?'auto' as const:'custom' as const,basis:referenceBasis,...(name===undefined?{}:{name:name.trim()}),...(favorite===undefined?{}:{favorite})};
    const before=combinations.value;
    persist(id?before.map(item=>item.id===id?entry:item):[...before,entry]);
    try{commit?.();}catch(cause){try{persist(before);}catch{error.value='组合保存回退失败，请保留当前资料并检查本地存储。';}throw cause;}
    return {id:entry.id,duplicate:false};
  }
  function remove(accountId:string,id:string) {
    if(!combinations.value.some(item=>item.id===id && item.accountId===accountId))throw new Error('组合已不存在，请重新打开。');
    persist(combinations.value.filter(item=>item.accountId!==accountId || item.id!==id));
  }
  function setFavorite(accountId:string,id:string,value:number) {
    if(!Number.isInteger(value) || value<0 || value>3)throw new Error('收藏等级无效。');
    if(!combinations.value.some(item=>item.id===id && item.accountId===accountId))throw new Error('组合已不存在，请重新打开。');
    persist(combinations.value.map(item=>item.id===id && item.accountId===accountId?{...item,favorite:value}:item));
  }
  function artifactFavoriteLevel(accountId:string,itemId:string){return artifactFavorites.value[`${accountId}/${itemId}`] ?? 0;}
  function setArtifactFavorite(accountId:string,itemId:string,value:number){
    if(!Number.isInteger(value) || value<0 || value>3)throw new Error('收藏等级无效。');
    const next={...artifactFavorites.value},id=`${accountId}/${itemId}`;
    if(value)next[id]=value;else delete next[id];
    if(typeof localStorage!=='undefined')localStorage.setItem(artifactFavoritesKey,JSON.stringify(next));
    artifactFavorites.value=next;
  }
  function removeArtifactFavorite(accountId:string,itemId:string,commit:()=>void){
    const before=artifactFavorites.value;
    setArtifactFavorite(accountId,itemId,0);
    try{commit();}catch(cause){
      if(typeof localStorage!=='undefined')localStorage.setItem(artifactFavoritesKey,JSON.stringify(before));
      artifactFavorites.value=before;
      throw cause;
    }
  }
  function loadArtifactFavoritesSnapshot(next:Record<string,number>){
    artifactFavorites.value=next;
    if(typeof localStorage!=='undefined'){
      try{localStorage.setItem(artifactFavoritesKey,JSON.stringify(next));}
      catch{try{localStorage.removeItem(artifactFavoritesKey);}catch{/* ignore */}}
    }
  }
  function replaceAll(next:ArtifactCombination[],commit:()=>void){const before=combinations.value;persist(next);try{commit();}catch(cause){persist(before);throw cause;}}
  return {combinations,error,artifactFavorites,save,remove,replaceAll,setFavorite,loadSnapshot,artifactFavoriteLevel,setArtifactFavorite,removeArtifactFavorite,loadArtifactFavoritesSnapshot};
});
