import { beforeAll, describe, expect, it } from 'vitest';
import { getArtifactMain, getBuildSources, getCharacter, getWeapon } from '@leyline/game-data';
import type { Build } from '@leyline/schema';
import { createAccount, equipArtifact, type AccountArtifact } from '../../../../src/web/src/domain/account/account';
import { calculationArtifact } from '../../../../src/web/src/domain/account/build-snapshot';
import {
  clearAccountRecord,
  cloneAccountRecord,
  packAccountBundle,
  previewAccountBundleImport,
  summarizeAccountRecord,
  type FullAccountRecord,
} from '../../../../src/web/src/domain/account/account-bundle';
import { buildRollBasis } from '../../../../src/web/src/domain/account/effective-roll-basis';
import { createEmptyProject } from '../../../../src/web/src/domain/workbench/workbench-project';
import { addActorFromBuild } from '../../../../src/web/src/domain/workbench/real-project';
import { packDocument } from '../../../../src/web/src/domain/shared/content-document';

describe('account bundle domain operations', () => {
  let sampleBuild: Build;

  beforeAll(async () => {
    const [character, weapon, artifactMain, sources] = await Promise.all([
      getCharacter('amber'),
      getWeapon('skywardharp'),
      getArtifactMain(),
      getBuildSources(),
    ]);
    sampleBuild = {
      schemaVersion: '0.5.0',
      kind: 'calculation-build',
      ...sources,
      dataVersion: '0.5.0',
      character,
      weapon,
      sets: [],
      artifacts: [],
      artifactMain,
      level: 90,
      ascension: 6,
      constellation: 2,
      weaponLevel: 90,
      weaponAscension: 6,
      refinement: 1,
      talents: { normal: 8, skill: 8, burst: 8 },
    };
  });

  function createPopulatedRecord(): FullAccountRecord {
    const account = createAccount('主号');
    account.uid = '618285856';
    const flower: AccountArtifact = {
      id: 'flower-1',
      name: '测试之花',
      slot: 'flower',
      attack: 0,
      real: {
        id: 'flower-1',
        setId: 'emblemofseveredfate',
        slot: 'flower',
        rarity: 5,
        level: 20,
        mainStat: 'hp',
        substats: [{ stat: 'critRate', value: 0.105 }],
      },
    };
    const plume: AccountArtifact = {
      id: 'plume-unworn',
      name: '未佩戴之羽',
      slot: 'plume',
      attack: 0,
      real: {
        id: 'plume-unworn',
        setId: 'emblemofseveredfate',
        slot: 'plume',
        rarity: 5,
        level: 20,
        mainStat: 'attack',
        substats: [{ stat: 'critDamage', value: 0.21 }],
      },
    };
    account.artifacts = [flower, plume];
    account.characters = [
      {
        id: 'char-amber',
        name: '安柏',
        attack: 0,
        weapon: '天空之翼',
        equipment: {},
        build: structuredClone(sampleBuild),
        showcase: {
          uid: '618285856',
          avatarId: 10000021,
          fetchedAt: '2026-12-01T10:00:00.000Z',
          rawHash: 'a'.repeat(64),
          build: structuredClone(sampleBuild) as Build & { weapon: NonNullable<Build['weapon']> },
        },
      },
      {
        id: 'char-showcase-only',
        name: '仅展柜角色',
        attack: 0,
        weapon: '',
        equipment: {},
        showcase: {
          uid: '618285856',
          avatarId: 10000022,
          fetchedAt: '2026-12-02T12:00:00.000Z',
          rawHash: 'b'.repeat(64),
          build: structuredClone(sampleBuild) as Build & { weapon: NonNullable<Build['weapon']> },
        },
      },
    ];
    equipArtifact(account, 'char-amber', 'flower-1');

    const presetSnapshot = {
      ...account,
      characters: [{ ...account.characters[0], showcase: undefined }],
      artifacts: [flower],
    };

    const project = createEmptyProject();
    const actorId = addActorFromBuild(project, structuredClone(sampleBuild), '安柏');
    project.candidate.actors[0].build!.artifacts = [
      calculationArtifact(flower.real!, account.id),
    ];

    const now = '2026-12-02T00:00:00.000Z';
    return {
      meta: {
        id: account.id,
        name: account.name,
        uid: account.uid,
        note: '官服大号',
        pinned: true,
        order: 0,
        createdAt: now,
        updatedAt: now,
        lastExportedAt: now,
      },
      account,
      extras: {
        loadouts: [
          {
            id: 'preset-1',
            name: '备选方案',
            accountId: account.id,
            characterId: 'char-amber',
            snapshot: presetSnapshot,
          },
        ],
        combinations: [
          {
            id: 'combo-1',
            accountId: account.id,
            items: [flower],
            stats: ['critRate'],
            referenceName: '安柏',
            basis: buildRollBasis(sampleBuild),
            favorite: 2,
          },
        ],
        teams: [
          {
            id: 'team-1',
            accountId: account.id,
            name: '安柏队',
            project,
            favorite: 1,
            slots: [{ actorId, configuration: { accountId: account.id, characterId: 'char-amber', presetId: 'preset-1' } }, null, null, null],
          },
        ],
        characterFavorites: {
          [JSON.stringify([account.id, 'char-amber', ''])]: 3,
          [JSON.stringify([account.id, 'char-amber', 'preset-1'])]: 2,
          [JSON.stringify([account.id, 'char-showcase-only', ''])]: 1,
        },
        artifactFavorites: {
          [`${account.id}/flower-1`]: 3,
        },
        effectiveStats: {
          [`${account.id}/char-amber`]: ['critRate', 'critDamage'],
          [`${account.id}/char-showcase-only`]: ['energyRecharge'],
        },
      },
    };
  }

  it('packs and previews multi-account bundles as well as legacy single account documents', () => {
    const record = createPopulatedRecord();
    const bundle = packAccountBundle([record], 'all', record.meta.id);
    const preview = previewAccountBundleImport(JSON.stringify(bundle), [{ id: record.meta.id, name: record.meta.name }]);
    expect(preview.sourceKind).toBe('account-bundle');
    expect(preview.scope).toBe('all');
    expect(preview.activeAccountId).toBe(record.meta.id);
    expect(preview.entries).toHaveLength(1);
    expect(preview.entries[0].conflictWith).toEqual({ id: record.meta.id, name: record.meta.name });
    expect(preview.entries[0].summary).toMatchObject({
      characters: 2,
      showcaseCharacters: 2,
      configurations: 2,
      artifacts: 2,
      combinations: 1,
      teams: 1,
      lastShowcaseSyncAt: '2026-12-02T12:00:00.000Z',
    });

    const legacy = packDocument('account', record.account);
    const legacyPreview = previewAccountBundleImport(JSON.stringify(legacy), []);
    expect(legacyPreview.sourceKind).toBe('account');
    expect(legacyPreview.entries).toHaveLength(1);
    expect(legacyPreview.entries[0].record.account.id).toBe(record.account.id);
    expect(legacyPreview.entries[0].record.extras.teams).toEqual([]);
  });

  it('clones an account record with fully remapped IDs and cleared UID/pinned/export metadata', () => {
    const source = createPopulatedRecord();
    const cloned = cloneAccountRecord(source, [source.meta.name], 1);

    expect(cloned.meta.id).not.toBe(source.meta.id);
    expect(cloned.account.id).toBe(cloned.meta.id);
    expect(cloned.meta.name).toBe('主号 副本');
    expect(cloned.meta.uid).toBeUndefined();
    expect(cloned.account.uid).toBeUndefined();
    expect(cloned.meta.pinned).toBeUndefined();
    expect(cloned.meta.lastExportedAt).toBeUndefined();
    expect(cloned.meta.note).toBe('官服大号');

    const newLoadout = cloned.extras.loadouts[0];
    expect(newLoadout.id).not.toBe('preset-1');
    expect(newLoadout.accountId).toBe(cloned.meta.id);
    expect(newLoadout.snapshot.id).toBe(cloned.meta.id);
    expect(cloned.extras.combinations[0].accountId).toBe(cloned.meta.id);
    expect(cloned.extras.combinations[0].id).not.toBe('combo-1');
    expect(cloned.extras.teams[0].accountId).toBe(cloned.meta.id);
    expect(cloned.extras.teams[0].slots?.[0]?.configuration).toEqual({
      accountId: cloned.meta.id,
      characterId: 'char-amber',
      presetId: newLoadout.id,
    });
    expect(cloned.extras.teams[0].project.candidate.actors[0].build?.artifacts[0].inventory?.accountId).toBe(cloned.meta.id);
    expect(cloned.extras.artifactFavorites[`${cloned.meta.id}/flower-1`]).toBe(3);
    expect(cloned.extras.effectiveStats[`${cloned.meta.id}/char-amber`]).toEqual(['critRate', 'critDamage']);
    expect(cloned.extras.characterFavorites[JSON.stringify([cloned.meta.id, 'char-amber', newLoadout.id])]).toBe(2);
  });

  it('supports granular clearing for artifacts only, showcase only, and full clear', () => {
    const source = createPopulatedRecord();

    // Clear artifacts only: keeps worn artifacts as detached snapshots, removes unworn items.
    const artifactsCleared = clearAccountRecord(source, {
      artifacts: true,
      characters: false,
      showcase: false,
      combinations: false,
      teams: false,
    });
    expect(artifactsCleared.account.artifacts).toHaveLength(1);
    expect(artifactsCleared.account.artifacts[0].inventoryId).toBeNull();
    expect(artifactsCleared.extras.loadouts[0].snapshot.artifacts[0].inventoryId).toBeNull();
    expect(artifactsCleared.extras.combinations[0].items[0].inventoryId).toBeNull();
    expect(artifactsCleared.extras.artifactFavorites).toEqual({});
    expect(summarizeAccountRecord(artifactsCleared).artifacts).toBe(0);
    expect(summarizeAccountRecord(artifactsCleared).detachedReferences).toBe(3);

    // Clear showcase only: keeps local Amber without showcase, removes showcase-only character & extras.
    const showcaseCleared = clearAccountRecord(source, {
      artifacts: false,
      characters: false,
      showcase: true,
      combinations: false,
      teams: false,
    });
    expect(showcaseCleared.account.characters.map(c => c.id)).toEqual(['char-amber']);
    expect(showcaseCleared.account.characters[0].showcase).toBeUndefined();
    expect(showcaseCleared.extras.effectiveStats[`${source.meta.id}/char-showcase-only`]).toBeUndefined();
    expect(showcaseCleared.extras.characterFavorites[JSON.stringify([source.meta.id, 'char-showcase-only', ''])]).toBeUndefined();

    // Full clear: wipes everything while keeping account shell and metadata.
    const fullCleared = clearAccountRecord(source, {
      artifacts: true,
      characters: true,
      showcase: true,
      combinations: true,
      teams: true,
    });
    expect(fullCleared.account.id).toBe(source.meta.id);
    expect(fullCleared.account.uid).toBe(source.meta.uid);
    expect(fullCleared.account.characters).toEqual([]);
    expect(fullCleared.account.artifacts).toEqual([]);
    expect(fullCleared.extras.teams).toEqual([]);
    expect(fullCleared.extras.combinations).toEqual([]);
  });
});
