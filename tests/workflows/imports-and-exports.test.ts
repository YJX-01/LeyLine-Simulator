import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createPinia, disposePinia, setActivePinia } from 'pinia';
import { createDefaultEnemy } from '@leyline/engine';
import {
  DATA_VERSION,
  getArtifactMain,
  getBuildSources,
  getCharacter,
  getWeapon,
  loadCatalog,
} from '@leyline/game-data';
import {
  characterHitRef,
  type ArtifactMainTable,
  type Build,
  type CharacterDefinition,
  type WeaponDefinition,
} from '@leyline/schema';
import { APP_VERSION } from '@leyline/schema/version';
import {
  accountSlotLabels,
  cloneAccount,
  createAccount,
  equipArtifact,
  parseAccount,
} from '../../src/web/src/entities/account/model/account';
import { emptyAccountExtras } from '../../src/web/src/entities/account/model/account-bundle';
import { detachArtifact } from '../../src/web/src/entities/account/model/artifacts';
import { buildProfileIndex } from '../../src/web/src/entities/account/model/vault-records';
import { createDamageCalculation, parseDamageCalculator } from '../../src/web/src/entities/combat';
import { confirmEnkaImport, previewEnkaImport } from '../../src/web/src/features/account/import/enka-import';
import { exportMonaArtifacts } from '../../src/web/src/entities/account/model/mona-export';
import {
  confirmMonaImport,
  previewMonaImport,
  previewMonaSetRepairs,
} from '../../src/web/src/features/account/import/mona-import';
import { packDocument, unpackDocument } from '../../src/web/src/shared/lib/content-document';
import { addActorFromBuild, createEmptyProject, importProject } from '../../src/web/src/entities/combat/project/mutations';
import { resetMemoryVaultForTests, saveVaultBatch, setAxisRecovery } from '../../src/web/src/entities/account/storage/account-vault';
import { useAccountStore } from '../../src/web/src/entities/account/stores/account';
import { useTimelineProjectStore } from '../../src/web/src/entities/project/stores/timeline-project';
import { useCharacterLoadoutsStore } from '../../src/web/src/entities/account/stores/character-loadouts';
import { useSavedTeamsStore } from '../../src/web/src/entities/account/stores/saved-teams';
import {
  createLegalArtifact,
  createMemoryStorage,
  createSampleEnkaResponse,
  createSampleMonaExport,
  type EnkaSampleResponse,
  type MonaSampleExport,
} from '../helpers/test-fixtures';

let sets: Awaited<ReturnType<typeof loadCatalog>>['sets'];
let main: ArtifactMainTable;
let buildSources: Pick<Build, 'sources' | 'artifactMainSourceRefs'>;
let odette: CharacterDefinition;
let summitShaper: WeaponDefinition;
let sampleMona: MonaSampleExport;
let sampleEnka: EnkaSampleResponse;

let structuredReady: Promise<void> | undefined;

async function ensureStructuredFixtures() {
  if (!structuredReady) {
    structuredReady = (async () => {
      const [cOdette, wSummit] = await Promise.all([
        getCharacter('odette'),
        getWeapon('summitshaper'),
      ]);
      odette = cOdette;
      summitShaper = wSummit;
    })();
  }
  await structuredReady;
}

beforeAll(async () => {
  const [catalog, loadedMain, loadedSources] = await Promise.all([
    loadCatalog(),
    getArtifactMain(),
    getBuildSources(),
  ]);
  sets = catalog.sets;
  main = loadedMain;
  buildSources = loadedSources;
  sampleMona = createSampleMonaExport(20, 20260401);
  sampleEnka = createSampleEnkaResponse('100000001', 20260401);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function makeEnkaAvatar(avatarId: number, skillDepotId: number, skills: number[]) {
  return {
    avatarId,
    skillDepotId,
    propMap: { '4001': { val: '80' }, '1002': { val: '5' } },
    skillLevelMap: Object.fromEntries(skills.map((id, index) => [id, index + 2])),
    equipList: [
      {
        itemId: 11101,
        flat: { rankLevel: 1, itemType: 'ITEM_WEAPON', icon: '' },
        weapon: { level: 1, promoteLevel: 0 },
      },
    ],
  };
}

describe('Mona v1 import, conflict handling, repair, and export roundtrip', () => {
  it('previews, imports, deduplicates, detects local edit conflicts, and blocks switched-account confirms', async () => {
    const raw = JSON.stringify(sampleMona);
    const account = createAccount('莫娜导入测试');
    const preview = await previewMonaImport(raw, account, sets, main);
    expect(preview.additions).toHaveLength(20);
    expect(preview.conflicts).toHaveLength(0);
    expect(preview.skipped).toHaveLength(0);
    expect(preview.additions.filter(item => item.mona?.setIdentityPending)).toHaveLength(1);
    expect(account.artifacts).toHaveLength(0);

    confirmMonaImport(account, preview);
    expect(account.artifacts).toHaveLength(20);

    const repeat = await previewMonaImport(raw, account, sets, main);
    expect(repeat.duplicates).toBe(20);
    expect(repeat.additions).toHaveLength(0);

    const edited = cloneAccount(account);
    edited.artifacts[0].real!.substats[0].value += 0.001;
    const savedValue = edited.artifacts[0].real!.substats[0].value;
    const conflicted = await previewMonaImport(raw, edited, sets, main);
    expect(conflicted.conflicts).toHaveLength(1);
    expect(() => confirmMonaImport(edited, conflicted)).toThrow('实例冲突');
    expect(edited.artifacts[0].real!.substats[0].value).toBe(savedValue);

    const otherAccount = createAccount('已切换账号');
    expect(() => confirmMonaImport(otherAccount, preview)).toThrow('账号已切换');
    expect(otherAccount.artifacts).toEqual([]);
  });

  it('rejects malformed ratios, invalid slots, duplicate IDs, duplicate substats, and level overflow', async () => {
    const account = createAccount();
    const badRatio = structuredClone(sampleMona);
    const ratioTags = new Set(['critical', 'criticalDamage', 'recharge', 'attackPercentage', 'lifePercentage', 'defendPercentage']);
    const ratioEntry = badRatio.flower
      .flatMap(item => item.normalTags)
      .find(tag => ratioTags.has(tag.name));
    expect(ratioEntry).toBeDefined();
    ratioEntry!.value = 3.11;
    const badMain = structuredClone(sampleMona);
    badMain.flower[0].mainTag.name = 'critical';
    const dupId = structuredClone(sampleMona);
    dupId.flower[1].id = dupId.flower[0].id;
    const dupSub = structuredClone(sampleMona);
    dupSub.flower[0].normalTags[1].name = dupSub.flower[0].normalTags[0].name;
    const overflow = structuredClone(sampleMona);
    overflow.flower[0].star = 4;

    for (const variant of [badRatio, badMain, dupId, dupSub]) {
      await expect(previewMonaImport(JSON.stringify(variant), account, sets, main)).rejects.toThrow();
    }
    await expect(previewMonaImport(JSON.stringify(overflow), account, sets, main)).rejects.toThrow('0 到 16');
    await expect(previewMonaImport('{', account, sets, main)).rejects.toThrow('JSON');
    await expect(previewMonaImport('{"version":"1"}', account, sets, main)).rejects.toThrow('部位列表');
    await expect(previewMonaImport(JSON.stringify({ ...sampleMona, version: 2 }), account, sets, main)).rejects.toThrow('字符串');

    const threeStar = structuredClone(sampleMona);
    threeStar.flower[0].star = 3 as 4;
    const skippedPreview = await previewMonaImport(JSON.stringify(threeStar), account, sets, main);
    expect(skippedPreview.skipped).toHaveLength(1);
    expect(skippedPreview.additions).toHaveLength(19);
    expect(account.artifacts).toEqual([]);
  });

  it('repairs unresolved Mona set identities and roundtrips exported artifacts with EM rounding preserved', async () => {
    const cleanMona = structuredClone(sampleMona);
    cleanMona.head[cleanMona.head.length - 1].setName = 'HeavensGift';
    const emSands = cleanMona.sand[0];
    emSands.mainTag = { name: 'elementalMastery', value: 187 };
    emSands.normalTags = emSands.normalTags.filter(tag => tag.name !== 'elementalMastery');

    const account = createAccount();
    const first = await previewMonaImport(JSON.stringify(cleanMona), account, sets, main);
    confirmMonaImport(account, first);
    const emItem = account.artifacts.find(item => item.real?.source?.key === `id:${emSands.id}`)!;
    expect(emItem.mona?.mainValue).toBe(187);
    expect(main[5].elementalMastery[20]).toBe(186.5);

    const target = account.artifacts.find(item => item.mona?.sourceSetName === 'HeavensGift')!;
    const resolvedSetId = target.real!.setId;
    const prior = cloneAccount(account);
    const staleItem = prior.artifacts.find(item => item.id === target.id)!;
    staleItem.real!.setId = 'mona-unresolved-legacy-heavensgift';
    staleItem.mona!.setIdentityPending = true;
    staleItem.name = `HeavensGift（套装待核对） · ${accountSlotLabels[staleItem.slot]}`;
    staleItem.real!.source!.fingerprint = createHash('sha256').update(JSON.stringify({
      setId: staleItem.real!.setId,
      slot: staleItem.slot,
      rarity: staleItem.real!.rarity,
      level: staleItem.real!.level,
      main: { stat: staleItem.real!.mainStat, value: staleItem.mona!.mainValue },
      substats: staleItem.real!.substats.map(({ stat, value }) => ({ stat, value })),
    })).digest('hex');

    const repairPreview = await previewMonaSetRepairs(prior, sets);
    expect(repairPreview.updates).toHaveLength(1);
    confirmMonaImport(prior, repairPreview, true);
    expect(prior.artifacts.find(item => item.id === target.id)?.real?.setId).toBe(resolvedSetId);
    expect((await previewMonaImport(JSON.stringify(cleanMona), prior, sets, main)).duplicates).toBe(20);

    // Export skips detached snapshots, refreshes stale mainValue, reports unmapped sets, and roundtrips cleanly.
    const exportAccount = createAccount();
    exportAccount.artifacts = [
      ...account.artifacts.slice(0, 5),
      detachArtifact(account.artifacts[0]),
    ];
    const edited = exportAccount.artifacts[0];
    edited.real!.level = 16;
    edited.mona = { mainValue: 4780, omit: true };
    const exported = exportMonaArtifacts(exportAccount, main, sets);
    expect(exported.exportedCount).toBe(5);
    expect(exported.skippedCount).toBe(1);
    expect(exported.unmappedCount).toBe(0);
    expect(exported.document.flower[0].omit).toBe(true);
    expect(exported.document.flower[0].mainTag.value).toBe(main[5][edited.real!.mainStat][16]);

    const reopened = await previewMonaImport(JSON.stringify(exported.document), createAccount(), sets, main);
    expect(reopened.additions).toHaveLength(5);
    expect(reopened.conflicts).toHaveLength(0);

    const customPiece = createLegalArtifact({ id: 'custom-set-art', setId: 'custombrandnewset', slot: 'flower', seed: 55 });
    const unmappedAccount = createAccount();
    unmappedAccount.artifacts = [{ id: customPiece.id, name: '新套装', slot: 'flower', attack: 0, real: customPiece }];
    const unmappedExport = exportMonaArtifacts(unmappedAccount, main, [...sets, { id: 'custombrandnewset', name: '未来新圣遗物' }]);
    expect(unmappedExport.unmappedCount).toBe(1);
    expect(unmappedExport.unmappedSetNames).toEqual(['未来新圣遗物']);
  });
});

describe('Enka showcase import and multi-form characters', () => {
  it('isolates snapshot imports from inventory, syncs physical IDs safely, and handles slot removal', async () => {
    const account = createAccount();
    const preview = await previewEnkaImport(sampleEnka, sampleEnka.uid, account);
    expect(preview.rows).toHaveLength(4);
    expect(preview.skipped).toEqual([]);
    expect(account.characters).toHaveLength(0);

    confirmEnkaImport(account, preview, preview.rows.map(row => row.character.id));
    expect(account.artifacts).toHaveLength(0);
    expect(parseAccount(account)).toEqual(account);

    const stale = await previewEnkaImport(sampleEnka, sampleEnka.uid, account);
    const mutated = cloneAccount(account);
    mutated.characters[0].name += '（已改）';
    expect(() => confirmEnkaImport(mutated, stale, [stale.rows[0].character.id])).toThrow('预览后角色资料已变化');

    const syncAccount = createAccount();
    const syncPreview = await previewEnkaImport(sampleEnka, sampleEnka.uid, syncAccount);
    confirmEnkaImport(syncAccount, syncPreview, syncPreview.rows.map(row => row.character.id), true);
    expect(syncAccount.artifacts).toHaveLength(20);
    expect(syncAccount.characters.every(ch => Object.keys(ch.equipment).length === 5)).toBe(true);

    const [first, second] = syncAccount.characters;
    const oldFlower = first.equipment.flower!;
    equipArtifact(syncAccount, first.id, second.equipment.flower!);
    expect(parseAccount(syncAccount)).toEqual(syncAccount);

    // Removing flower in showcase clears equipped slot while keeping the physical item in inventory.
    const removedFlower = structuredClone(sampleEnka);
    const targetAvatar = removedFlower.avatarInfoList[0] as { equipList: { flat: { equipType?: string } }[] };
    targetAvatar.equipList = targetAvatar.equipList.filter(item => item.flat.equipType !== 'EQUIP_BRACER');
    const afterUnequip = await previewEnkaImport(removedFlower, sampleEnka.uid, syncAccount);
    confirmEnkaImport(syncAccount, afterUnequip, [first.id], true);
    expect(syncAccount.characters[0].equipment.flower).toBeUndefined();
    expect(syncAccount.artifacts.some(item => item.id === oldFlower)).toBe(true);
  });

  it('recognizes multi-form manekin and traveler entries while skipping base and unknown forms', async () => {
    const account = createAccount();
    for (const [depot, burst, id] of [[11702, 111751, 'manekin-pyro'], [11705, 111754, 'manekin-cryo']] as const) {
      const res = await previewEnkaImport({
        playerInfo: {},
        avatarInfoList: [makeEnkaAvatar(10000117, depot, [11171, 11172, burst])],
      }, '123456789', account);
      expect(res.skipped).toEqual([]);
      expect(res.rows.map(r => r.character.build?.character.id)).toEqual([id]);
      confirmEnkaImport(account, res, [res.rows[0].character.id]);
    }
    expect(account.characters.map(c => c.build?.character.id)).toEqual(['manekin-pyro', 'manekin-cryo']);

    const badForms = await previewEnkaImport({
      playerInfo: {},
      avatarInfoList: [
        makeEnkaAvatar(10000117, 11701, [11171]),
        makeEnkaAvatar(10000117, 11702, [11171, 11172]),
      ],
    }, '123456789', createAccount());
    expect(badForms.rows).toEqual([]);
    expect(badForms.skipped).toEqual([
      expect.stringContaining('无法表达不存在的天赋'),
      expect.stringContaining('缺少天赋等级'),
    ]);

    const mixedTraveler = await previewEnkaImport({
      playerInfo: {},
      avatarInfoList: [
        makeEnkaAvatar(10000007, 799, [100554, 10127, 10128]),
        makeEnkaAvatar(10000007, 705, [100554, 10127, 10128]),
      ],
    }, '123456789', createAccount());
    expect(mixedTraveler.skipped).toEqual([expect.stringContaining('799')]);
    expect(mixedTraveler.rows.map(r => r.character.build?.character.id)).toEqual(['lumine-cryo']);
  });
});

describe('document format compatibility', () => {
  it('deduplicates content hashes, rejects tampered entries, isolates parsed accounts, and blocks retired tags', async () => {
    await ensureStructuredFixtures();
    const build: Build = {
      kind: 'calculation-build',
      ...structuredClone(buildSources),
      dataVersion: DATA_VERSION,
      character: odette,
      weapon: summitShaper,
      sets: [],
      artifacts: [],
      artifactMain: main,
      level: 90,
      ascension: 6,
      constellation: 0,
      weaponLevel: 90,
      weaponAscension: 6,
      refinement: 1,
      talents: { normal: 10, skill: 10, burst: 10 },
    };
    const doc = createDamageCalculation(
      build,
      { hit: characterHitRef(odette, 'odette.skill.param6'), crit: 'noncritical', reaction: 'none' },
      createDefaultEnemy(),
    );
    doc.baseline = structuredClone(doc.project);
    const samePacked = packDocument('damage-calculator', doc);
    expect(Object.keys(samePacked.content.characters)).toHaveLength(1);
    expect(Object.keys(samePacked.content.weapons)).toHaveLength(1);

    const legacyChar = structuredClone(odette);
    const linear = legacyChar.metadata.formulas?.find(entry => entry.id === 'odette.overstreamed-attack');
    if (linear?.template.id !== 'linear-bonus') throw new Error('Expected Odette linear-bonus formula');
    linear.template.offset = 0;
    linear.template.cap = 0.3;
    doc.baseline.candidate.actors[0].build!.character = legacyChar;
    const dualPacked = packDocument('damage-calculator', doc);
    expect(Object.keys(dualPacked.content.characters)).toHaveLength(2);
    const reopened = parseDamageCalculator(JSON.stringify(dualPacked));
    const baseCap = reopened.baseline!.candidate.actors[0].build!.character.metadata.formulas
      ?.find(entry => entry.id === 'odette.overstreamed-attack');
    expect(baseCap?.template.id === 'linear-bonus' ? baseCap.template.cap : null).toBe(0.3);

    const tampered = packDocument('damage-calculator', doc);
    const charKey = Object.keys(tampered.content.characters)[0];
    (tampered.content.characters[charKey] as { identity: { name: string } }).identity.name = 'tampered';
    expect(() => unpackDocument('damage-calculator', tampered)).toThrow('角色内容与文件引用不一致');

    const account = createAccount('隔离测试号');
    account.characters.push({ id: 'c1', name: '奥黛特', attack: 0, weapon: 'summitshaper', equipment: {}, build });
    const accPacked = packDocument('account', account);
    const parsedA = parseAccount(unpackDocument('account', accPacked));
    const parsedB = parseAccount(unpackDocument('account', accPacked));
    parsedA.name = '改名';
    parsedA.characters[0].build!.level = 80;
    expect(account.name).toBe('隔离测试号');
    expect(parsedB.characters[0].build!.level).toBe(90);
    expect(Object.isFrozen(parsedA.characters[0].build!.character)).toBe(true);

    const softwareVersion = JSON.parse(readFileSync('package.json', 'utf8')).version;
    expect(APP_VERSION).toBe(softwareVersion);
    expect(() => parseAccount({ ...account, schemaVersion: softwareVersion })).toThrow();

    // Legacy localStorage keys are ignored; vault restores current snapshots cleanly.
    const storage = createMemoryStorage();
    storage.setItem('leyline-account-v1', JSON.stringify({ ...account, schemaVersion: 1 }));
    vi.stubGlobal('localStorage', storage);
    resetMemoryVaultForTests();
    const project = createEmptyProject('axis-compat');
    addActorFromBuild(project, build);
    const fullRecord = {
      meta: { id: account.id, name: account.name, order: 0, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
      account,
      extras: {
        ...emptyAccountExtras(),
        loadouts: [{ id: 'p1', name: '奥黛特', accountId: account.id, characterId: 'c1', snapshot: account }],
        teams: [{ id: project.id, name: '奥黛特队', accountId: account.id, project }],
      },
    };
    await saveVaultBatch({ activeAccountId: account.id, profiles: [buildProfileIndex(fullRecord)] }, [fullRecord]);
    setAxisRecovery(account.id, JSON.stringify(packDocument('axis-recovery', { project, savedProject: null })));

    const pinia = createPinia();
    setActivePinia(pinia);
    try {
      await useAccountStore().hydrate();
      expect(useAccountStore().account.id).toBe(account.id);
      expect(useCharacterLoadoutsStore().loadouts).toHaveLength(1);
      expect(useSavedTeamsStore().teams).toHaveLength(1);
      const axis = useTimelineProjectStore();
      expect(axis.recover()).toBe(true);
      expect(importProject(JSON.stringify(packDocument('axis', axis.project)))).toEqual(project);
    } finally {
      disposePinia(pinia);
    }
  });
});
