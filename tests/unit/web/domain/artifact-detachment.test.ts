import {storageKeyFor} from '@leyline/schema/version';
import {describe,it,expect,vi} from 'vitest';
import {createPinia,setActivePinia} from 'pinia';
import {hasRecordedReference,readRecordedReference} from '../../../helpers/recorded-reference';
import {previewEnkaImport,confirmEnkaImport} from '../../../../src/web/src/domain/imports/enka-import';
import {createAccount,equipArtifact,parseAccount} from '../../../../src/web/src/domain/account/account';
import {planShowcaseInventory,showcaseArtifact} from '../../../../src/web/src/domain/account/showcase-inventory';
import {copyArtifact,detachArtifact} from '../../../../src/web/src/domain/account/artifact-references';
import {persistArtifactRolls,preferredUpgradeCounts} from '../../../../src/web/src/domain/account/artifact-rolls';
import {useAccountStore} from '../../../../src/web/src/stores/account/account';
import {useCharacterLoadoutsStore} from '../../../../src/web/src/stores/library/character-loadouts';
import {useArtifactCombinationsStore} from '../../../../src/web/src/stores/library/artifact-combinations';
import {useArtifactRemoval} from '../../../../src/web/src/composables/ui/use-artifact-removal';
import {useInventoryHistoryMerge} from '../../../../src/web/src/composables/ui/use-inventory-history-merge';
import {loadAccountGameData} from '../../../../src/web/src/domain/account/account-presentation';
import {previewMonaImport,confirmMonaImport} from '../../../../src/web/src/domain/imports/mona-import';
const path='.references/enka/official-example.json';
const inventoryPath = '.references/artifacts_mona.json';
const playerShowcase = '.references/enka/uid-107590923.json';
it.skipIf(!hasRecordedReference(inventoryPath) || !hasRecordedReference(playerShowcase))('matches recorded Mona and Enka pieces across display rounding, upgrades to exact 4-tier sums while retaining physical IDs and keeping Mona re-imports conflict-free', async () => {
  const account = createAccount(), data = await loadAccountGameData();
  const inventory = await previewMonaImport(readRecordedReference(inventoryPath), account, data.catalog.sets, data.main);
  confirmMonaImport(account, inventory);
  const before = account.artifacts.length;
  const preview = await previewEnkaImport(JSON.parse(readRecordedReference(playerShowcase)), '107590923', account);
  const roles = preview.rows.map(row => row.character);
  const plan = planShowcaseInventory(account, roles);
  // All 60 observed pieces match the Mona inventory, including avatar 10000116's half-value 62.5 DEF sands (Enka 62 vs UI 63).
  expect([plan.matched, plan.added]).toEqual([60, 0]);
  const role = roles.find(role => role.showcase!.avatarId === 10000143)!;
  const expected = ['7356583031583997','7583025891101129','1049847574026174','1435275503059808','4716894979347650']
    .map(id => account.artifacts.find(piece => piece.real?.source?.key === 'id:' + id)!);
  expect(plan.items[role.id].map(piece => piece.id)).toEqual(expected.map(piece => piece.id));
  const stats = (piece: typeof expected[number]) => piece.real!.substats.map(sub => [sub.stat, sub.value]);
  const exactFlower = showcaseArtifact(role, 'flower')!;
  expect(stats(plan.items[role.id][0])).toEqual(stats(exactFlower));
  expect(plan.items[role.id][0].real!.substats.map(sub => sub.tiers)).toEqual(exactFlower.real!.substats.map(sub => sub.tiers));
  expect(plan.items[role.id][0].rollSource).toBe('showcase');
  const mastery = plan.items[roles.find(role => role.showcase!.avatarId === 10000107)!.id].find(piece => piece.slot === 'sands')!;
  expect(mastery.mona?.mainValue).toBe(187);
  expect(data.main[5].elementalMastery[20]).toBe(186.5);
  confirmEnkaImport(account, preview, roles.map(role => role.id), true);
  expect(account.artifacts).toHaveLength(before);
  const ineffaSands = account.artifacts.find(piece => piece.real?.source?.key === 'id:1817434758700021')!;
  expect(ineffaSands.rollSource).toBe('showcase');
  expect(ineffaSands.real!.substats[0]).toEqual({ stat: 'defense', value: 62.5, rolls: 3, tiers: [0, 1, 1, 1] });
  expect(account.characters.find(entry => entry.id === role.id)!.equipment.flower).toBe(expected[0].id);
  expect(planShowcaseInventory(account, account.characters).added).toBe(0);
  const repeated = await previewMonaImport(readRecordedReference(inventoryPath), account, data.catalog.sets, data.main);
  expect(repeated.duplicates).toBe(before);
  expect(repeated.conflicts).toEqual([]);
  confirmMonaImport(account, repeated);
  expect(account.artifacts.find(piece => piece.id === ineffaSands.id)!.real!.substats[0]).toEqual({ stat: 'defense', value: 62.5, rolls: 3, tiers: [0, 1, 1, 1] });
});
describe.skipIf(!hasRecordedReference(path))('observed artifact identity and persisted history',()=>{
  async function recorded(){const account=createAccount(),preview=await previewEnkaImport(JSON.parse(readRecordedReference(path)),'618285856',account);confirmEnkaImport(account,preview,preview.rows.map(row=>row.character.id),true);return account;}
  it('shows showcase items as unstored after inventory deletion without changing their snapshot',async()=>{
    const account=await recorded(),role=account.characters[0],before=JSON.stringify(role.showcase),raw=showcaseArtifact(role,'flower')!,physical=planShowcaseInventory(account,[role],['flower']).items[role.id][0];
    expect(physical.id).not.toBe(raw.id);
    expect(showcaseArtifact(role,'flower',account)?.inventoryId).toBeUndefined();
    account.artifacts=[];
    expect(showcaseArtifact(role,'flower',account)?.inventoryId).toBeNull();
    // A detached worn snapshot and an explicit copy of that observed item are not inventory matches.
    account.artifacts=[detachArtifact(physical),copyArtifact(physical)];
    expect(showcaseArtifact(role,'flower',account)?.inventoryId).toBeNull();
    // A boundary derived by reversing only the recorded substat order must not match.
    const reordered=structuredClone(physical);reordered.real!.substats.reverse();account.artifacts.push(reordered);
    expect(showcaseArtifact(role,'flower',account)?.inventoryId).toBeNull();
    account.artifacts.push(structuredClone(physical));
    const resolved=showcaseArtifact(role,'flower',account)!;
    expect(resolved.inventoryId).toBeUndefined();expect(resolved.id).toBe(raw.id);
    expect(JSON.stringify(role.showcase)).toBe(before);
  });
  it('persists inference then replaces only ordered exact matches with observed showcase history',async()=>{
    const account=await recorded(),source=JSON.parse(JSON.stringify(account)),item=account.artifacts[0],sourceItem=source.artifacts[0];
    for(const sub of item.real!.substats)delete sub.rolls;delete item.rollSource;
    const expected=preferredUpgradeCounts(item.real!).map(count=>count!.min+1);persistArtifactRolls(item);expect(item.rollSource).toBe('inferred');expect(item.real!.substats.map(sub=>sub.rolls)).toEqual(expected);expect(parseAccount(account).artifacts[0].rollSource).toBe('inferred');
    item.alias='保留别名';const plan=planShowcaseInventory(account,account.characters);expect(plan.added).toBe(0);expect(plan.matched).toBe(source.artifacts.length);expect(plan.next.artifacts[0].id).toBe(item.id);expect(plan.next.artifacts[0].alias).toBe('保留别名');expect(plan.next.artifacts[0].rollSource).toBe('showcase');expect(plan.next.artifacts[0].real!.substats.map(sub=>sub.rolls)).toEqual(sourceItem.real.substats.map((sub:{rolls:number})=>sub.rolls));
    // Ordered-stat boundary derived solely by reversing the recorded item's display order.
    item.real!.substats.reverse();expect(planShowcaseInventory(account,account.characters).added).toBe(1);
    const copy=copyArtifact(sourceItem,source.artifacts),copy2=copyArtifact(sourceItem,[...source.artifacts,copy]);expect(copy2.alias).not.toBe(copy.alias);expect(copy2.id).not.toBe(copy.id);
  });
  it('merges the default original rather than a deliberately saved copy',async()=>{
    const account=await recorded(),original=account.artifacts[0],copy=copyArtifact(original,account.artifacts);account.artifacts.unshift(copy);
    const plan=planShowcaseInventory(account,account.characters);expect(plan.items[account.characters[0].id].some(item=>item.id===original.id)).toBe(true);expect(plan.items[account.characters[0].id].some(item=>item.id===copy.id)).toBe(false);expect(copy.isCopy).toBe(true);
  });
  it('deletion keeps detached configuration/combination values, removes inventory identity and rolls back failed writes',async()=>{
    const accountKey=storageKeyFor('account'),combinationsKey=storageKeyFor('artifact-combinations'),loadoutsKey=storageKeyFor('character-loadouts');
    const memory=new Map<string,string>();let failAccountWrite=false;vi.stubGlobal('localStorage',{getItem:(key:string)=>memory.get(key) ?? null,setItem:(key:string,value:string)=>{if(failAccountWrite && key===accountKey){failAccountWrite=false;throw new Error('storage failure');}memory.set(key,value);},removeItem:(key:string)=>memory.delete(key)});
    try{
      setActivePinia(createPinia());const account=useAccountStore(),loadouts=useCharacterLoadoutsStore(),groups=useArtifactCombinationsStore(),record=await recorded(),item=record.artifacts[0],role=record.characters[0];equipArtifact(record,role.id,item.id);equipArtifact(record,record.characters[1].id,item.id);account.commitEdit(record);
      const preset=loadouts.save(role.name,record,role),group=groups.save(record,[item],['critRate'],role.name).id,values=item.real!.substats.map(({stat,value})=>({stat,value}));
      // Degrade saved combination snapshot to display rounding without history, then verify merge restores exact values & tiers.
      const savedPiece=groups.combinations[0].items[0];
      for(const sub of savedPiece.real!.substats){const scale=['hp','attack','defense','elementalMastery'].includes(sub.stat)?1:1000;sub.value=Math.round(sub.value*scale+1e-7)/scale;delete sub.rolls;delete sub.tiers;}
      savedPiece.rollSource='inferred';
      useInventoryHistoryMerge()(record);expect(groups.combinations[0].items[0].rollSource).toBe('showcase');expect(groups.combinations[0].items[0].real!.substats).toEqual(item.real!.substats);
      const beforeFailure=JSON.stringify([account.account,loadouts.loadouts,groups.combinations]),storedGroups=memory.get(combinationsKey),storedLoadouts=memory.get(loadoutsKey);failAccountWrite=true;expect(()=>useArtifactRemoval()(item.id)).toThrow('本地保存失败');expect(JSON.stringify([account.account,loadouts.loadouts,groups.combinations])).toBe(beforeFailure);expect(memory.get(combinationsKey)).toBe(storedGroups);expect(memory.get(loadoutsKey)).toBe(storedLoadouts);
      useArtifactRemoval()(item.id);expect(account.account.artifacts.some(piece=>piece.id===item.id)).toBe(false);const worn=account.account.artifacts.find(piece=>piece.id===account.account.characters[0].equipment[item.slot]);expect(account.account.characters[1].equipment[item.slot]).toBe(worn?.id);expect(worn?.inventoryId).toBeNull();expect(worn?.real!.substats.map(({stat,value})=>({stat,value}))).toEqual(values);
      const snapshot=groups.combinations.find(item=>item.id===group)!.items[0];expect(snapshot.inventoryId).toBeNull();expect(snapshot.id).not.toBe(item.id);expect(snapshot.real!.substats.map(({stat,value})=>({stat,value}))).toEqual(values);expect(loadouts.loadouts.find(item=>item.id===preset)!.snapshot.artifacts[0].inventoryId).toBeNull();
      setActivePinia(createPinia());expect(useArtifactCombinationsStore().combinations[0].items[0].inventoryId).toBeNull();expect(useCharacterLoadoutsStore().loadouts[0].snapshot.artifacts[0].inventoryId).toBeNull();
      const original=JSON.stringify(useArtifactCombinationsStore().combinations),storage=memory.get(combinationsKey);expect(()=>useArtifactCombinationsStore().replaceAll([],()=>{throw new Error('storage failure');})).toThrow('storage failure');expect(JSON.parse(JSON.stringify(useArtifactCombinationsStore().combinations))).toEqual(JSON.parse(original));expect(JSON.parse(memory.get(combinationsKey)!)).toEqual(JSON.parse(storage!));
    }finally{vi.unstubAllGlobals();}
  });
});
