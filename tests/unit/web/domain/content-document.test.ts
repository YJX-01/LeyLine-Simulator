import { describe, expect, it } from 'vitest';
import { DATA_VERSION, getArtifactMain, getBuildSources, getCharacter, getWeapon } from '@leyline/game-data';
import type { Build } from '@leyline/schema';
import { packDocument, unpackDocument } from '../../../../src/web/src/domain/shared/content-document';
import { createDamageCalculation, parseDamageCalculator } from '../../../../src/web/src/domain/calculator/damage-calculator';
import { defaultEnemy } from '../../../../src/web/src/domain/workbench/real-project';

async function sampleBuild(): Promise<Build> {
  return {
    schemaVersion: '0.5.0',
    kind: 'calculation-build',
    ...await getBuildSources(),
    dataVersion: DATA_VERSION,
    character: await getCharacter('odette'),
    weapon: await getWeapon('summitshaper'),
    sets: [],
    artifacts: [],
    artifactMain: await getArtifactMain(),
    level: 90,
    ascension: 6,
    constellation: 0,
    weaponLevel: 90,
    weaponAscension: 6,
    refinement: 1,
    talents: { normal: 10, skill: 10, burst: 10 },
  };
}

describe('content-hash deduplication and integrity in packDocument/unpackDocument', () => {
  it('deduplicates identical character and weapon snapshots across baseline and candidate', async () => {
    const build = await sampleBuild();
    const doc = createDamageCalculation(
      build,
      { hit: { definition: { group: 'characters', namespace: build.character.namespace, id: build.character.id }, hitId: 'odette.skill.param6' }, crit: 'noncritical', reaction: 'none' },
      defaultEnemy(),
    );
    doc.baseline = structuredClone(doc.project);
    const packed = packDocument('damage-calculator', doc);
    expect(Object.keys(packed.content.characters)).toHaveLength(1);
    expect(Object.keys(packed.content.weapons)).toHaveLength(1);
    const reopened = parseDamageCalculator(JSON.stringify(packed));
    expect(reopened.project.candidate.actors[0].build!.character.metadata).toEqual(build.character.metadata);
  });

  it('stores modified and current snapshots of the same builtin character side by side via content hash', async () => {
    const build = await sampleBuild();
    const legacyCharacter = structuredClone(build.character);
    const formula = legacyCharacter.metadata.formulas?.find(entry => entry.id === 'odette.overstreamed-attack');
    if (formula?.template.id !== 'linear-bonus') throw new Error('Expected Odette linear-bonus formula');
    formula.template.offset = 0;
    formula.template.cap = 0.3;

    const doc = createDamageCalculation(
      build,
      { hit: { definition: { group: 'characters', namespace: build.character.namespace, id: build.character.id }, hitId: 'odette.skill.param6' }, crit: 'noncritical', reaction: 'none' },
      defaultEnemy(),
    );
    doc.baseline = structuredClone(doc.project);
    doc.baseline.candidate.actors[0].build!.character = legacyCharacter;

    const packed = packDocument('damage-calculator', doc);
    const keys = Object.keys(packed.content.characters);
    expect(keys).toHaveLength(2);
    expect(keys.every(key => key.includes('"h:'))).toBe(true);

    const reopened = parseDamageCalculator(JSON.stringify(packed));
    const baselineFormula = reopened.baseline!.candidate.actors[0].build!.character.metadata.formulas?.find(entry => entry.id === 'odette.overstreamed-attack');
    const candidateFormula = reopened.project.candidate.actors[0].build!.character.metadata.formulas?.find(entry => entry.id === 'odette.overstreamed-attack');
    expect(baselineFormula?.template.id === 'linear-bonus' ? baselineFormula.template.cap : null).toBe(0.3);
    expect(candidateFormula?.template.id === 'linear-bonus' ? candidateFormula.template.cap : null).toBe(1.3);
  });

  it('rejects tampered content table entries whose content hash no longer matches the key', async () => {
    const build = await sampleBuild();
    const doc = createDamageCalculation(
      build,
      { hit: { definition: { group: 'characters', namespace: build.character.namespace, id: build.character.id }, hitId: 'odette.skill.param6' }, crit: 'noncritical', reaction: 'none' },
      defaultEnemy(),
    );

    const badChar = packDocument('damage-calculator', doc);
    const charKey = Object.keys(badChar.content.characters)[0];
    (badChar.content.characters[charKey] as { identity: { name: string } }).identity.name = 'tampered';
    expect(() => unpackDocument('damage-calculator', badChar)).toThrow('角色内容与文件引用不一致');

    const badWeapon = packDocument('damage-calculator', doc);
    const weaponKey = Object.keys(badWeapon.content.weapons)[0];
    (badWeapon.content.weapons[weaponKey] as { name: string }).name = 'tampered';
    expect(() => unpackDocument('damage-calculator', badWeapon)).toThrow('装备内容与文件引用不一致');
  });
});
