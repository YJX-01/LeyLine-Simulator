import { describe, expect, it } from 'vitest';
import { DATA_VERSION, getArtifactMain, getBuildSources, getCharacter, getWeapon } from '@leyline/game-data';
import type { Build } from '@leyline/schema';
import { packDocument, unpackDocument } from '../../../../src/web/src/domain/shared/content-document';
import { createAccount, parseAccount } from '../../../../src/web/src/domain/account/account';
import { collectCalculationRoots } from '@leyline/engine';
import { linkCharacterFile } from '@leyline/game-data/character-file';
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

  it('keeps parsed accounts isolated from input/other accounts and rejects duplicate authored ownership in library overlay', async () => {
    const build = await sampleBuild();
    const rawAccount = createAccount('隔离测试号');
    rawAccount.characters.push({
      id: 'char-1',
      name: '奥黛特',
      attack: 0,
      weapon: 'summitshaper',
      equipment: {},
      build,
    });
    const packed = packDocument('account', rawAccount);
    const unpackedA = unpackDocument('account', packed);
    const accountA = parseAccount(unpackedA);
    const accountB = parseAccount(unpackDocument('account', packed));

    // Mutating mutable account/character/build fields must not bleed into original input or another parsed account
    accountA.name = '已改名';
    accountA.characters[0].name = '新名字';
    accountA.characters[0].build!.level = 80;
    accountA.characters[0].build!.talents.skill = 8;

    expect(rawAccount.name).toBe('隔离测试号');
    expect(accountB.name).toBe('隔离测试号');
    expect(accountB.characters[0].name).toBe('奥黛特');
    expect(accountB.characters[0].build!.level).toBe(90);
    expect(accountB.characters[0].build!.talents.skill).toBe(10);
    // Linked definitions are frozen so shared cached definitions cannot be mutated in place
    expect(Object.isFrozen(accountA.characters[0].build!.character)).toBe(true);

    // Duplicate authored ownership against common library must still throw through linkCharacterFile overlay
    const common = (await import('../../../../src/game-data/data/calculation/common.json')).default;
    const duplicateMeta = structuredClone(build.character.metadata);
    const existingFormula = duplicateMeta.formulas![0];
    duplicateMeta.formulas = [...duplicateMeta.formulas!, { id: common.formulas[0].identity.id, template: existingFormula.template }];
    expect(() => linkCharacterFile(duplicateMeta, DATA_VERSION, collectCalculationRoots)).toThrow('Duplicate authored formulas ownership');
  });
});
