import {describe,it,expect} from 'vitest';
import {createPinia,setActivePinia} from 'pinia';
import {hasRecordedReference,readRecordedReference} from '../../../helpers/recorded-reference';
import {createAccount,parseAccount,equipArtifact} from '../../../../src/web/src/domain/account/account';
import {previewEnkaImport,confirmEnkaImport} from '../../../../src/web/src/domain/imports/enka-import';
import {artifactReferences,copyArtifact,removeInventoryArtifact} from '../../../../src/web/src/domain/account/artifact-references';
import {resetMemoryVaultForTests} from '../../../../src/web/src/platform/account-vault';
import {useAccountStore} from '../../../../src/web/src/stores/account/account';
import {useArtifactCombinationsStore} from '../../../../src/web/src/stores/library/artifact-combinations';
const path='.references/enka/official-example.json';
describe.skipIf(!hasRecordedReference(path))('recorded item metadata and reference operations',()=>{
  it('keeps actual numeric content and original identity while a deliberate copy receives a new identity',async()=>{
    const account=createAccount(),preview=await previewEnkaImport(JSON.parse(readRecordedReference(path)),'618285856',account);confirmEnkaImport(account,preview,preview.rows.map(row=>row.character.id),true);const item=account.artifacts[0],before=JSON.stringify(item);item.alias='原件别名';expect(parseAccount(account).artifacts[0].alias).toBe('原件别名');
    const copy=copyArtifact(item);expect(copy.id).not.toBe(item.id);expect(copy.real!.id).toBe(copy.id);expect(copy.name).toBe(item.name);expect(copy.slot).toBe(item.slot);expect(copy.real!.setId).toBe(item.real!.setId);expect(copy.real!.substats.map(({stat,value})=>({stat,value}))).toEqual(item.real!.substats.map(({stat,value})=>({stat,value})));expect(copy.real!.source).toBeUndefined();expect(copy.mona).toBeUndefined();expect(copy.rollSource).toBe('inferred');expect(copy.alias).toBe('原件别名 · 副本1');delete item.alias;expect(JSON.stringify(item)).toBe(before);
    // Explicit UI-style attachment of an observed item, not a claimed player inventory export.
    const role=account.characters.find(character=>character.showcase!.build.artifacts.some(piece=>piece.slot===item.slot && piece.setId===item.real!.setId))!;equipArtifact(account,role.id,item.id);const configurations=[{id:'current-'+role.id,character:role,source:account,presetId:''}],combination={id:'recorded-item-reference',accountId:account.id,referenceName:role.name,items:[item],stats:[]};const references=artifactReferences(account,configurations,[combination],item.id);expect(references.map(reference=>reference.kind)).toEqual(['character','configuration','combination']);
    const beforeAccount=JSON.stringify(account),removed=removeInventoryArtifact(account,item.id);expect(removed.artifacts.some(artifact=>artifact.id===item.id)).toBe(false);const worn=removed.artifacts.find(piece=>piece.id===removed.characters.find(character=>character.id===role.id)!.equipment[item.slot]);expect(worn?.inventoryId).toBeNull();expect(worn?.real?.substats).toEqual(item.real!.substats);expect(JSON.stringify(account)).toBe(beforeAccount);expect(combination.items[0].id).toBe(item.id);
  });
  it('isolates three-level favorites by account and rolls back a failed deletion commit',async()=>{
    resetMemoryVaultForTests();
    setActivePinia(createPinia());
    const accountStore=useAccountStore(),store=useArtifactCombinationsStore(),account=createAccount(),preview=await previewEnkaImport(JSON.parse(readRecordedReference(path)),'618285856',account);
    confirmEnkaImport(account,preview,preview.rows.map(row=>row.character.id),true);
    await accountStore.hydrate();
    accountStore.commitEdit(account);
    const item=account.artifacts[0];
    for(const level of [1,2,3]){store.setArtifactFavorite(account.id,item.id,level);expect(store.artifactFavoriteLevel(account.id,item.id)).toBe(level);}
    expect(store.artifactFavoriteLevel('unrelated-account-format-boundary',item.id)).toBe(0);
    expect(()=>store.setArtifactFavorite(account.id,item.id,4)).toThrow('收藏等级无效');
    expect(()=>store.removeArtifactFavorite(account.id,item.id,()=>{throw new Error('write failed');})).toThrow('write failed');
    expect(store.artifactFavoriteLevel(account.id,item.id)).toBe(3);
    await accountStore.flushActive();
    setActivePinia(createPinia());
    await useAccountStore().hydrate();
    expect(useArtifactCombinationsStore().artifactFavoriteLevel(account.id,item.id)).toBe(3);
  });
});
