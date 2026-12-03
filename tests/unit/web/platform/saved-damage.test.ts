import { beforeEach, describe, expect, it } from 'vitest';
import { getArtifactMain, getArtifactSet, getBuildSources, getCharacter, getWeapon } from '@leyline/game-data';
import { APP_VERSION } from '@leyline/schema/version';
import type { Build, DamageCalculatorDocument } from '@leyline/schema';
import { createDamageCalculation } from '../../../../src/web/src/domain/calculator/damage-calculator';
import { defaultEnemy } from '../../../../src/web/src/domain/workbench/real-project';
import {
  deleteSavedDamage,
  deleteSavedDamageByAccount,
  listSavedDamage,
  loadSavedDamage,
  resetMemorySavedDamageForTests,
  saveDamageSnapshot,
} from '../../../../src/web/src/platform/saved-damage';

async function buildSampleDocument(options: { snapshotAccountId?: string; artifactAccountId?: string } = {}): Promise<DamageCalculatorDocument> {
  const [character, weapon, noblesse, artifactMain, sources] = await Promise.all([
    getCharacter('alyosha'),
    getWeapon('favoniuslance'),
    getArtifactSet('noblesseoblige'),
    getArtifactMain(),
    getBuildSources(),
  ]);
  const build: Build = {
    schemaVersion: APP_VERSION,
    kind: 'calculation-build',
    ...sources,
    dataVersion: APP_VERSION,
    character,
    weapon,
    sets: [noblesse],
    artifacts: options.artifactAccountId
      ? [{
        id: 'flower-1',
        setId: noblesse.id,
        slot: 'flower',
        rarity: 5,
        level: 20,
        mainStat: 'hp',
        substats: [{ stat: 'energyRecharge', value: 0.11 }],
        inventory: { accountId: options.artifactAccountId, itemId: 'inv-flower-1' },
        sourceRefs: [],
      }]
      : [],
    artifactMain,
    level: 90,
    ascension: 6,
    constellation: 0,
    weaponLevel: 90,
    weaponAscension: 6,
    refinement: 1,
    talents: { normal: 6, skill: 9, burst: 9 },
  };
  const doc = createDamageCalculation(
    build,
    {
      hit: {
        definition: { group: 'characters', namespace: character.namespace, id: character.id },
        hitId: 'alyosha.burst.param1',
      },
      crit: 'critical',
      reaction: 'none',
    },
    defaultEnemy(),
  );
  if (options.snapshotAccountId) {
    doc.project.candidate.actors[0].accountSnapshot = {
      accountId: options.snapshotAccountId,
      characterId: character.id,
      weapon: weapon.name,
      artifacts: [],
    };
  }
  return doc;
}

describe('saved-damage account isolation & legacy backfill', () => {
  beforeEach(() => {
    resetMemorySavedDamageForTests();
  });

  it('isolates saved damages per accountId and sorts newest first', async () => {
    const doc = await buildSampleDocument();
    const idA = await saveDamageSnapshot({ accountId: 'account-a', name: '账号A 阿罗夏', value: 1000 }, doc);
    const idB = await saveDamageSnapshot({ accountId: 'account-b', name: '账号B 阿罗夏', value: 2000 }, doc);

    const listA = await listSavedDamage('account-a');
    const listB = await listSavedDamage('account-b');
    expect(listA.map(item => item.id)).toEqual([idA]);
    expect(listB.map(item => item.id)).toEqual([idB]);

    const loadedA = await loadSavedDamage(idA);
    expect(loadedA.actorId).toBe(doc.actorId);
  });

  it('infers & backfills legacy accountId from accountSnapshot or artifact inventory while keeping catalog-only entries', async () => {
    const snapDoc = await buildSampleDocument({ snapshotAccountId: 'account-a' });
    const invDoc = await buildSampleDocument({ artifactAccountId: 'account-b' });
    const catalogDoc = await buildSampleDocument();

    const snapId = await saveDamageSnapshot({ name: '旧快照-账号A', value: 1100 }, snapDoc);
    const invId = await saveDamageSnapshot({ name: '旧配装-账号B', value: 2200 }, invDoc);
    const catalogId = await saveDamageSnapshot({ name: '旧图鉴试算', value: 3300 }, catalogDoc);

    const listA = await listSavedDamage('account-a');
    expect(listA.map(item => item.id)).toEqual(expect.arrayContaining([snapId, catalogId]));
    expect(listA.some(item => item.id === invId)).toBe(false);
    expect(listA.find(item => item.id === snapId)?.accountId).toBe('account-a');
    expect(listA.find(item => item.id === catalogId)?.accountId).toBeUndefined();

    const listB = await listSavedDamage('account-b');
    expect(listB.map(item => item.id)).toEqual(expect.arrayContaining([invId, catalogId]));
    expect(listB.some(item => item.id === snapId)).toBe(false);
    expect(listB.find(item => item.id === invId)?.accountId).toBe('account-b');
  });

  it('deletes all snapshots (including backfilled legacy ones) for a deleted account only', async () => {
    const snapDocA = await buildSampleDocument({ snapshotAccountId: 'account-a' });
    const docB = await buildSampleDocument({ artifactAccountId: 'account-b' });
    const catalogDoc = await buildSampleDocument();

    const aExplicit = await saveDamageSnapshot({ accountId: 'account-a', name: 'A显式', value: 100 }, catalogDoc);
    const aLegacy = await saveDamageSnapshot({ name: 'A旧记录', value: 200 }, snapDocA);
    const bExplicit = await saveDamageSnapshot({ accountId: 'account-b', name: 'B显式', value: 300 }, docB);
    const catalogOnly = await saveDamageSnapshot({ name: '无归属旧记录', value: 400 }, catalogDoc);

    await deleteSavedDamageByAccount('account-a');

    expect((await listSavedDamage('account-a')).map(item => item.id)).toEqual([catalogOnly]);
    expect((await listSavedDamage('account-b')).map(item => item.id)).toEqual(expect.arrayContaining([bExplicit, catalogOnly]));
    await expect(loadSavedDamage(aExplicit)).rejects.toThrow('这条伤害已被删除');
    await expect(loadSavedDamage(aLegacy)).rejects.toThrow('这条伤害已被删除');

    await deleteSavedDamage(bExplicit);
    await expect(loadSavedDamage(bExplicit)).rejects.toThrow('这条伤害已被删除');
  });
});
