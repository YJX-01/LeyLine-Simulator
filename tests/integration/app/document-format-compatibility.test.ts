import { APP_VERSION } from '@leyline/schema/version';
import { packDocument, unpackDocument } from '../../../src/web/src/domain/shared/content-document';
import { exportCharacterSnapshot } from '../../../src/web/src/domain/imports/structured-character-import';
import { existsSync, readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { createPinia, disposePinia, setActivePinia } from 'pinia';
import { createAccount, parseAccount } from '../../../src/web/src/domain/account/account';
import { emptyAccountExtras } from '../../../src/web/src/domain/account/account-record';
import { buildProfileIndex } from '../../../src/web/src/domain/account/vault-records';
import { previewEnkaImport } from '../../../src/web/src/domain/imports/enka-import';
import { createEmptyProject, importProject } from '../../../src/web/src/domain/workbench/project-mutations';
import { addActorFromBuild } from '../../../src/web/src/domain/workbench/project-mutations';
import { parseCharacterDefinition } from '../../../src/web/src/domain/imports/character-definition';
import { resetMemoryVaultForTests, saveVaultBatch, setAxisRecovery } from '../../../src/web/src/platform/account-vault';
import { useAccountStore } from '../../../src/web/src/stores/account/account';
import { useCharacterLoadoutsStore } from '../../../src/web/src/stores/library/character-loadouts';
import { useSavedTeamsStore } from '../../../src/web/src/stores/library/saved-teams';
import { useAxisWorkspaceStore } from '../../../src/web/src/stores/axis/axis-workspace';

afterEach(() => vi.unstubAllGlobals());

async function prepareRecordedDocuments() {
  const account=createAccount();
  const response=JSON.parse(readFileSync('.references/enka/official-example.json','utf8'));
  const preview=await previewEnkaImport(response,'618285856',account);
  account.characters=preview.rows.map(row=>row.character);
  const build=account.characters[0].showcase!.build;
  const project=createEmptyProject();
  addActorFromBuild(project,build);
  return {account,build,project};
}

let recordedDocumentsPromise: ReturnType<typeof prepareRecordedDocuments> | undefined;
async function recordedDocuments() {
  return structuredClone(await (recordedDocumentsPromise ??= prepareRecordedDocuments()));
}

it.skipIf(!existsSync('.references/enka/official-example.json'))('accepts slim current documents and rejects retired version tags without mutating snapshots', async () => {
  const {account,build,project}=await recordedDocuments();
  const before=JSON.stringify({account,build,project});
  const axisFile = packDocument('axis', project);
  const accountFile = packDocument('account', account);
  const characterFile = JSON.parse(exportCharacterSnapshot(build.character));
  const softwareVersion = JSON.parse(readFileSync('package.json', 'utf8')).version;
  expect(APP_VERSION).toBe(softwareVersion);
  for (const file of [axisFile, accountFile, characterFile, build, build.weapon, build.character.calculation.bundle]) {
    expect('schemaVersion' in (file as object)).toBe(false);
  }
  expect('runtimeVersion' in build.character.calculation.bundle).toBe(false);
  expect(parseAccount(unpackDocument('account', accountFile))).toEqual(account);
  expect(importProject(JSON.stringify(axisFile))).toEqual(project);
  expect(parseCharacterDefinition(JSON.stringify(characterFile), [build.character])).toEqual(build.character);

  // Strict schemas reject retired schemaVersion tags on documents and character definitions.
  expect(() => parseAccount({ ...account, schemaVersion: softwareVersion })).toThrow();
  expect(() => parseCharacterDefinition(JSON.stringify({ ...characterFile, schemaVersion: softwareVersion }), [build.character])).toThrow();
  expect(JSON.stringify({account,build,project})).toBe(before);
});

it.skipIf(!existsSync('.references/enka/official-example.json'))('ignores retired storage namespaces and leaves their original bytes untouched', async () => {
  const {account,project}=await recordedDocuments();
  const old=new Map([
    ['leyline-account-v1',JSON.stringify({...account,schemaVersion:1})],
    ['leyline-character-loadouts-v1','[]'],['leyline-saved-teams-v1','[]'],
    ['leyline-axis-recovery-v1',JSON.stringify({schemaVersion:1,project})],
  ]);
  const memory=new Map(old),reads:string[]=[];
  vi.stubGlobal('localStorage',{getItem:(key:string)=>{reads.push(key);return memory.get(key)??null;},setItem:(key:string,value:string)=>memory.set(key,value)});
  const pinia=createPinia();setActivePinia(pinia);
  try {
    expect(useAccountStore().account.characters).toEqual([]);
    expect(useCharacterLoadoutsStore().loadouts).toEqual([]);
    expect(useSavedTeamsStore().teams).toEqual([]);
    expect(useAxisWorkspaceStore().recoveryAvailable).toBe(false);
    for(const [key,value] of old){expect(reads).not.toContain(key);expect(memory.get(key)).toBe(value);}
  } finally {disposePinia(pinia);}
});

it.skipIf(!existsSync('.references/enka/official-example.json'))('restores current account, configuration, team and recovery snapshots directly from the single vault', async () => {
  resetMemoryVaultForTests();
  const {account,project}=await recordedDocuments(),character=account.characters[0];
  const configurations=[{id:character.id,name:character.name,accountId:account.id,characterId:character.id,snapshot:{...account,characters:[character]}}];
  const teams=[{id:project.id,name:character.name,accountId:account.id,project}];
  const now=new Date().toISOString();
  const fullRecord={
    meta:{id:account.id,name:account.name,order:0,createdAt:now,updatedAt:now},
    account,
    extras:{...emptyAccountExtras(),loadouts:configurations,teams},
  };
  await saveVaultBatch({activeAccountId:account.id,profiles:[buildProfileIndex(fullRecord)]},[fullRecord]);
  setAxisRecovery(account.id,JSON.stringify(packDocument('axis-recovery',{project,savedProject:null})));
  const pinia=createPinia();setActivePinia(pinia);
  try {
    await useAccountStore().hydrate();
    expect(useAccountStore().account).toEqual(account);
    expect(useCharacterLoadoutsStore().loadouts).toEqual(configurations);
    expect(useSavedTeamsStore().teams).toEqual(teams);
    const workspace=useAxisWorkspaceStore();expect(workspace.recover()).toBe(true);expect(workspace.project).toEqual(project);
  } finally {disposePinia(pinia);}
});
