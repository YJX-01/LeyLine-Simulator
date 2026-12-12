import { storageKeyFor } from '@leyline/schema/version';
import {defineStore} from 'pinia';
import {ref} from 'vue';
import { removeInvalidStorageKey } from '../platform/local-cache-cleanup';
const key=storageKeyFor('artifact-favorites');
export const useArtifactFavoritesStore=defineStore('artifact-favorites',()=>{
  const levels=ref<Record<string,number>>({});
  try{
    const rawText=typeof localStorage==='undefined'?null:localStorage.getItem(key);
    if(rawText!==null){
      const raw=JSON.parse(rawText);
      if(!raw || typeof raw!=='object' || Array.isArray(raw))removeInvalidStorageKey(key);
      else for(const [id,value] of Object.entries(raw))if(Number.isInteger(value) && Number(value)>=1 && Number(value)<=3)levels.value[id]=Number(value);
    }
  }catch{ removeInvalidStorageKey(key); }
  function level(accountId:string,itemId:string){return levels.value[`${accountId}/${itemId}`] ?? 0;}
  function set(accountId:string,itemId:string,value:number){if(!Number.isInteger(value) || value<0 || value>3)throw new Error('收藏等级无效。');const next={...levels.value},id=`${accountId}/${itemId}`;if(value)next[id]=value;else delete next[id];if(typeof localStorage!=='undefined')localStorage.setItem(key,JSON.stringify(next));levels.value=next;}
  function remove(accountId:string,itemId:string,commit:()=>void){const before=levels.value;set(accountId,itemId,0);try{commit();}catch(cause){if(typeof localStorage!=='undefined')localStorage.setItem(key,JSON.stringify(before));levels.value=before;throw cause;}}
  function loadSnapshot(next:Record<string,number>){levels.value=next;if(typeof localStorage!=='undefined'){try{localStorage.setItem(key,JSON.stringify(next));}catch{try{localStorage.removeItem(key);}catch{/* ignore */}}}}
  return {levels,level,set,remove,loadSnapshot};
});
