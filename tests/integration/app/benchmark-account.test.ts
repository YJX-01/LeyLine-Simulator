import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { evaluateDamage, resolveBuild, resolveEquipmentPanel } from '@leyline/engine';
import { getArtifactMain, loadCatalog } from '@leyline/game-data';
import {
  canonicalJson,
  characterHitRef,
  formatJson,
  projectSchema,
  type ArtifactMainTable,
  type StatKey,
} from '@leyline/schema';
import {
  maxAccountBundleBytes,
  previewAccountBundleImport,
  summarizeAccountRecord,
  type FullAccountRecord,
} from '../../../src/web/src/domain/account/account-bundle';
import { accountConfigurations, localConfigurationComplete } from '../../../src/web/src/domain/account/account-configurations';
import { validateAccountArtifact } from '../../../src/web/src/domain/account/account-real';
import { reconstructArtifactDistributions } from '../../../src/web/src/domain/account/artifact-rolls';
import { defaultEffectiveStats, effectiveRollBreakdown } from '../../../src/web/src/domain/account/character-loadout-name';
import { buildRollBasis } from '../../../src/web/src/domain/account/effective-roll-basis';
import { matchingTeamConfiguration } from '../../../src/web/src/domain/account/team-members';
import { exportMonaArtifacts } from '../../../src/web/src/domain/imports/mona-export';
import { BENCHMARK_TEAMS, SET_CR_BONUSES, resolveCharacterPreset } from '../../../tools/lib/audit/benchmark/benchmark-account-presets.mjs';
import {
  BENCHMARK_ACCOUNT_ID,
  BENCHMARK_ACCOUNT_NAME,
  BENCHMARK_ACCOUNT_NOTE,
  buildBenchmarkAccountRecord,
} from '../../../tools/lib/audit/benchmark/benchmark-account.mjs';

describe('full-C6 benchmark account generator', () => {
  let generatedRecord: FullAccountRecord;
  let importedRecord: FullAccountRecord;
  let packedText = '';
  let mainTable: ArtifactMainTable;
  let setsCatalog: Awaited<ReturnType<typeof loadCatalog>>['sets'];

  beforeAll(async () => {
    const [{ record, bundle }, main, catalog] = await Promise.all([
      buildBenchmarkAccountRecord(),
      getArtifactMain(),
      loadCatalog(),
    ]);
    generatedRecord = record as unknown as FullAccountRecord;
    packedText = formatJson(bundle);
    mainTable = main;
    setsCatalog = catalog.sets;

    const preview = previewAccountBundleImport(packedText, []);
    expect(preview.entries).toHaveLength(1);
    importedRecord = preview.entries[0].record;
  }, 60_000);

  it('produces a valid account-bundle within 32 MiB and clean counts', () => {
    const bytes = new TextEncoder().encode(packedText).byteLength;
    expect(bytes).toBeLessThan(maxAccountBundleBytes);

    expect(importedRecord.meta.id).toBe(BENCHMARK_ACCOUNT_ID);
    expect(importedRecord.meta.name).toBe(BENCHMARK_ACCOUNT_NAME);
    expect(importedRecord.meta.note).toBe(BENCHMARK_ACCOUNT_NOTE);
    expect((importedRecord.meta.note ?? '').length).toBeLessThanOrEqual(40);

    const summary = summarizeAccountRecord(importedRecord);
    expect(summary.characters).toBe(154);
    expect(summary.readyCharacters).toBe(154);
    expect(summary.artifacts).toBe(770);
    expect(summary.teams).toBe(35);
    expect(summary.detachedReferences).toBe(0);
    expect(summary.pendingMonaSets).toBe(0);

    for (const label of [
      importedRecord.meta.name,
      importedRecord.meta.note ?? '',
      importedRecord.account.name,
      ...importedRecord.extras.teams.map(team => team.name),
    ]) {
      expect(label).not.toContain('·');
    }
  });

  it('equips all 154 characters at Lv.90 A6 max constellations, Lv.90 R5/maxR weapons, and tiered effective rolls without CR overcap', () => {
    const artifactById = new Map(importedRecord.account.artifacts.map(item => [item.id, item]));
    const setIdsByCharacter = new Map<string, string[]>();
    const rollTargets = new Map([[2, 24], [3, 24], [4, 28], [5, 32]]);

    for (const char of importedRecord.account.characters) {
      expect(localConfigurationComplete(importedRecord.account, char)).toBe(true);
      const build = char.build!;
      const charDef = build.character;
      const weaponDef = build.weapon!;
      const preset = resolveCharacterPreset(charDef);

      expect(build.level).toBe(90);
      expect(build.ascension).toBe(6);
      expect(build.constellation).toBe(charDef.constellations.length);
      expect(build.talents.normal).toBe(10);
      expect(build.talents.skill).toBe(charDef.talents.some(t => t.category === 'skill') ? 10 : 1);
      expect(build.talents.burst).toBe(charDef.talents.some(t => t.category === 'burst') ? 10 : 1);

      expect(build.weaponLevel).toBe(90);
      expect(build.weaponAscension).toBe(Math.min(6, weaponDef.promotion.length - 1));
      expect(build.refinement).toBe(Math.min(5, weaponDef.maxRefinement ?? 5));
      expect(weaponDef.id).toBe(preset.weapon);
      expect(weaponDef.weaponType).toBe(charDef.identity.weaponType);

      const equippedIds = Object.values(char.equipment);
      expect(equippedIds).toHaveLength(5);
      const equippedItems = equippedIds.map(id => artifactById.get(id)!);
      setIdsByCharacter.set(char.id, equippedItems.map(item => item.real!.setId));

      const effectiveKey = `${BENCHMARK_ACCOUNT_ID}/${char.id}`;
      const tracked: StatKey[] = importedRecord.extras.effectiveStats[effectiveKey]
        ?? defaultEffectiveStats(char.name);
      const breakdown = effectiveRollBreakdown(equippedItems, buildRollBasis(build));
      const effectiveGroups = breakdown.filter(group => group.members.some(stat => tracked.includes(stat)));
      const effectiveTotal = effectiveGroups.reduce((sum, group) => sum + (group.value ?? 0), 0);
      if (charDef.id === 'vodyanitsa') {
        expect(effectiveGroups.map(group => group.stat)).toEqual(['hp']);
        const substats = equippedItems.flatMap(item => item.real!.substats);
        for (const stat of ['hp', 'hpPercent']) {
          expect(substats.filter(sub => sub.stat === stat).reduce((sum, sub) => sum + (sub.rolls ?? 0), 0)).toBe(12);
        }
      } else {
        const target = rollTargets.get(effectiveGroups.length);
        expect(target, char.name).toBeDefined();
        expect(Math.abs(effectiveTotal - target!), char.name).toBeLessThanOrEqual(0.5);
      }
      if (charDef.id === 'skirk') {
        expect(effectiveGroups.map(group => group.stat).sort()).toEqual(['attack', 'critDamage', 'critRate']);
      }

      const baseCr = resolveEquipmentPanel(build).stats.critRate ?? 0;
      const setBonusCr = [...new Set(equippedItems.map(item => item.real!.setId))]
        .reduce((sum, setId) => sum + ((SET_CR_BONUSES as Record<string, number>)[setId] ?? 0), 0);
      const artifactCr = equippedItems.reduce((sum, item) => {
        const main = item.real!.mainStat === 'critRate' ? mainTable[5].critRate[20] : 0;
        const sub = item.real!.substats.find(s => s.stat === 'critRate')?.value ?? 0;
        return sum + main + sub;
      }, 0);

      if (preset.circlet === 'critAuto') {
        expect(baseCr + setBonusCr + artifactCr).toBeLessThanOrEqual(1.0);
      }
    }

    expect(setIdsByCharacter.size).toBe(154);
  });

  it('generates 770 valid 5-star +20 artifacts with recorded 85%-average 4-tier distributions', () => {
    let qualitySum = 0;
    let substatCount = 0;

    for (const item of importedRecord.account.artifacts) {
      expect(item.inventoryId).toBeUndefined();
      expect(item.rollSource).toBe('manual');
      expect(item.real).toBeDefined();
      const real = item.real!;
      validateAccountArtifact(real);

      expect(real.rarity).toBe(5);
      expect(real.level).toBe(20);
      expect(real.substats).toHaveLength(4);
      expect(new Set(real.substats.map(sub => sub.stat)).size).toBe(4);
      expect(real.substats.some(sub => sub.stat === real.mainStat)).toBe(false);

      const totalRolls = real.substats.reduce((sum, sub) => sum + (sub.rolls ?? 0), 0);
      expect(totalRolls).toBe(9);
      for (const sub of real.substats) {
        expect(sub.rolls).toBeGreaterThanOrEqual(1);
        expect(sub.rolls).toBeLessThanOrEqual(6);
      }

      const dists = reconstructArtifactDistributions(real);
      expect(dists).toHaveLength(4);
      for (const dist of dists) {
        expect(dist).toBeDefined();
        expect(dist!.source).toBe('recorded');
        qualitySum += dist!.qualityRange.expected;
        substatCount += 1;
      }
    }

    const averageQuality = qualitySum / substatCount;
    expect(averageQuality).toBeGreaterThanOrEqual(0.84);
    expect(averageQuality).toBeLessThanOrEqual(0.86);
  });

  it('preserves benchmark team and member order with zero artifact conflicts and matching live configurations', { timeout: 20_000 }, () => {
    expect(importedRecord.extras.teams).toHaveLength(BENCHMARK_TEAMS.length);
    const configs = accountConfigurations(importedRecord.account, []);
    const configByCharacterId = new Map(configs.map(config => [config.character.id, config]));

    for (let teamIndex = 0; teamIndex < importedRecord.extras.teams.length; teamIndex++) {
      const team = importedRecord.extras.teams[teamIndex];
      const preset = BENCHMARK_TEAMS[teamIndex]!;
      expect(team.id).toBe(`bench-team-${preset.id}`);
      const parsedProject = projectSchema.parse(team.project);
      expect(parsedProject.candidate.actors).toHaveLength(4);
      expect(team.slots).toHaveLength(4);

      const artifactIds = new Set<string>();
      for (let slotIndex = 0; slotIndex < parsedProject.candidate.actors.length; slotIndex++) {
        const actor = parsedProject.candidate.actors[slotIndex];
        const slot = team.slots![slotIndex]!;
        const fullBuild = actor.build!;
        expect(fullBuild.character.id).toBe(preset.members[slotIndex]);
        if (teamIndex === 0) {
          const panel = resolveBuild(fullBuild);
          expect(panel.issues.filter(issue => issue.code === 'invalid-input')).toEqual([]);
          const fullMatched = matchingTeamConfiguration(fullBuild, configs);
          expect(fullMatched?.characterId).toBe(slot.configuration!.characterId);
        }

        const expectedConfig = configByCharacterId.get(slot.configuration!.characterId);
        expect(expectedConfig).toBeDefined();
        const matched = matchingTeamConfiguration(fullBuild, [expectedConfig!]);
        expect(matched).toBeDefined();
        expect(matched!.accountId).toBe(BENCHMARK_ACCOUNT_ID);
        expect(matched!.presetId).toBe('');

        expect(fullBuild.artifacts).toHaveLength(5);
        for (const piece of fullBuild.artifacts) {
          expect(artifactIds.has(piece.id)).toBe(false);
          artifactIds.add(piece.id);
        }
      }
      expect(artifactIds.size).toBe(20);
    }
  });

  it('roundtrips all 770 artifacts through Mona export and evaluates classic and 6.x character hits', () => {
    const monaResult = exportMonaArtifacts(importedRecord.account, mainTable, setsCatalog);
    expect(monaResult.exportedCount).toBe(770);
    expect(monaResult.skippedCount).toBe(0);
    expect(monaResult.unmappedCount).toBe(0);
    expect(monaResult.unmappedSetNames).toEqual([]);

    const sampleIds = [
      'bench-char-raidenshogun',
      'bench-char-hutao',
      'bench-char-neuvillette',
      'bench-char-mavuika',
      'bench-char-skirk',
      'bench-char-flins',
      'bench-char-nefer',
      'bench-char-zibai',
      'bench-char-varka',
      'bench-char-vesna',
      'bench-char-sandrone',
      'bench-char-mitya',
    ];

    const actorsById = new Map(
      importedRecord.extras.teams
        .flatMap(team => team.project.candidate.actors)
        .map(actor => [actor.build!.character.id, actor.build!]),
    );

    for (const accountCharId of sampleIds) {
      const charId = accountCharId.replace('bench-char-', '');
      const fullBuild = actorsById.get(charId);
      expect(fullBuild).toBeDefined();
      const firstHit = fullBuild!.character.talents.flatMap(t => t.hits).find(h => h.id);
      expect(firstHit).toBeDefined();
      const result = evaluateDamage(fullBuild!, {
        hit: characterHitRef(fullBuild!.character, firstHit!.id),
        crit: 'expected',
        reaction: null,
      });
      expect(result.status).not.toBe('invalid');
    }
  });

  it.skipIf(!existsSync('artifacts/full-c6-benchmark.account.json'))(
    'matches the CLI-generated artifacts/full-c6-benchmark.account.json structure',
    () => {
      const rawDisk = readFileSync(resolve(process.cwd(), 'artifacts/full-c6-benchmark.account.json'), 'utf8');
      const diskPreview = previewAccountBundleImport(rawDisk, []);
      expect(diskPreview.entries).toHaveLength(1);
      expect(canonicalJson(diskPreview.entries[0].record.meta)).toBe(canonicalJson(generatedRecord.meta));
      expect(diskPreview.entries[0].summary).toEqual(summarizeAccountRecord(generatedRecord));
    },
  );
});
