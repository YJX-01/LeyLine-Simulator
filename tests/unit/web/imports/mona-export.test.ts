import { existsSync, readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { getArtifactMain, loadCatalog } from '@leyline/game-data';
import type { ArtifactMainTable, StatKey } from '@leyline/schema';
import { createAccount, type AccountArtifact, type AccountSlot } from '../../../../src/web/src/domain/account/account';
import { detachArtifact } from '../../../../src/web/src/domain/account/artifact-references';
import { exportMonaArtifacts } from '../../../../src/web/src/domain/imports/mona-export';
import { confirmMonaImport, previewMonaImport } from '../../../../src/web/src/domain/imports/mona-import';

describe('Mona v1 artifact export', () => {
  let sets: Awaited<ReturnType<typeof loadCatalog>>['sets'];
  let main: ArtifactMainTable;

  beforeAll(async () => {
    [sets, main] = await Promise.all([loadCatalog().then(catalog => catalog.sets), getArtifactMain()]);
  });

  function makeArtifact(params: {
    id: string;
    setId: string;
    slot: AccountSlot;
    level: number;
    mainStat: StatKey;
    substats: { stat: StatKey; value: number }[];
    omit?: boolean;
    mainValue?: number;
  }): AccountArtifact {
    return {
      id: params.id,
      name: `测试 · ${params.slot}`,
      slot: params.slot,
      attack: 0,
      real: {
        id: params.id,
        setId: params.setId,
        slot: params.slot,
        rarity: 5,
        level: params.level,
        mainStat: params.mainStat,
        substats: params.substats,
      },
      ...(params.omit !== undefined || params.mainValue !== undefined
        ? {
            mona: {
              mainValue: params.mainValue ?? main[5][params.mainStat][params.level],
              omit: params.omit ?? false,
            },
          }
        : {}),
    };
  }

  it('exports all slots and stats cleanly, skips detached snapshots, and roundtrips through previewMonaImport', async () => {
    const account = createAccount('导出测试');
    const physical: AccountArtifact[] = [
      makeArtifact({
        id: 'a1',
        setId: 'emblemofseveredfate',
        slot: 'flower',
        level: 20,
        mainStat: 'hp',
        substats: [
          { stat: 'critRate', value: 0.105 },
          { stat: 'critDamage', value: 0.21 },
          { stat: 'energyRecharge', value: 0.11 },
          { stat: 'elementalMastery', value: 23 },
        ],
        omit: true,
      }),
      makeArtifact({
        id: 'a2',
        setId: 'gladiatorsfinale',
        slot: 'plume',
        level: 20,
        mainStat: 'attack',
        substats: [
          { stat: 'hp', value: 299 },
          { stat: 'hpPercent', value: 0.058 },
          { stat: 'critRate', value: 0.039 },
          { stat: 'attackPercent', value: 0.099 },
        ],
      }),
      makeArtifact({
        id: 'a3',
        setId: 'viridescentvenerer',
        slot: 'sands',
        level: 20,
        mainStat: 'elementalMastery',
        mainValue: 187,
        substats: [
          { stat: 'attack', value: 19 },
          { stat: 'defense', value: 21 },
          { stat: 'defensePercent', value: 0.073 },
        ],
      }),
      makeArtifact({
        id: 'a4',
        setId: 'crimsonwitchofflames',
        slot: 'goblet',
        level: 20,
        mainStat: 'pyroBonus',
        substats: [{ stat: 'critRate', value: 0.039 }],
      }),
      makeArtifact({
        id: 'a5',
        setId: 'noblesseoblige',
        slot: 'circlet',
        level: 20,
        mainStat: 'healingBonus',
        substats: [{ stat: 'energyRecharge', value: 0.065 }],
      }),
    ];
    const detached = detachArtifact(physical[0]);
    account.artifacts = [...physical, detached];

    const result = exportMonaArtifacts(account, main, sets);
    expect(result.exportedCount).toBe(5);
    expect(result.skippedCount).toBe(1);
    expect(result.unmappedCount).toBe(0);
    expect(result.document.version).toBe('1');
    expect(result.document.flower[0].omit).toBe(true);
    expect(result.document.sand[0].mainTag).toEqual({ name: 'elementalMastery', value: 187 });

    const target = createAccount('导入测试');
    const preview = await previewMonaImport(JSON.stringify(result.document), target, sets, main);
    expect(preview.additions).toHaveLength(5);
    expect(preview.conflicts).toHaveLength(0);
    expect(preview.skipped).toHaveLength(0);
    expect(preview.additions.filter(item => item.mona?.setIdentityPending)).toHaveLength(0);
  });

  it('keeps exporting unmapped/new sets and reports unmappedCount and set names', () => {
    const account = createAccount('新套装导出');
    account.artifacts = [
      makeArtifact({
        id: 'custom-1',
        setId: 'custombrandnewset',
        slot: 'flower',
        level: 20,
        mainStat: 'hp',
        substats: [{ stat: 'critRate', value: 0.039 }],
      }),
    ];

    const result = exportMonaArtifacts(account, main, [...sets, { id: 'custombrandnewset', name: '未来新圣遗物' }]);
    expect(result.exportedCount).toBe(1);
    expect(result.unmappedCount).toBe(1);
    expect(result.unmappedSetNames).toEqual(['未来新圣遗物']);
    expect(result.document.flower[0].setName).toBe('custombrandnewset');
  });

  it('replaces stale mona.mainValue when artifact level or mainStat was edited locally', async () => {
    const account = createAccount('编辑后导出');
    account.artifacts = [
      makeArtifact({
        id: 'edited-1',
        setId: 'emblemofseveredfate',
        slot: 'flower',
        level: 16,
        mainStat: 'hp',
        mainValue: 4780,
        substats: [{ stat: 'critRate', value: 0.039 }],
      }),
    ];

    const result = exportMonaArtifacts(account, main, sets);
    expect(result.document.flower[0].mainTag.value).toBe(main[5].hp[16]);
    const preview = await previewMonaImport(JSON.stringify(result.document), createAccount(), sets, main);
    expect(preview.additions).toHaveLength(1);
  });

  it.skipIf(!existsSync('.references/artifacts_mona.json'))('roundtrips the entire recorded Mona inventory cleanly', async () => {
    const raw = readFileSync('.references/artifacts_mona.json', 'utf8');
    const account = createAccount();
    confirmMonaImport(account, await previewMonaImport(raw, account, sets, main));
    const exported = exportMonaArtifacts(account, main, sets);
    expect(exported.exportedCount).toBe(458);
    expect(exported.unmappedCount).toBe(0);

    const reopened = await previewMonaImport(JSON.stringify(exported.document), createAccount(), sets, main);
    expect(reopened.additions).toHaveLength(458);
    expect(reopened.conflicts).toHaveLength(0);
    expect(reopened.skipped).toHaveLength(0);
  });
});
