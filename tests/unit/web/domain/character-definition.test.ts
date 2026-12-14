import { characterHitRef } from '@leyline/schema';
import { exportCharacterSnapshot } from '../../../../src/web/src/domain/imports/structured-character-import';
import { talentLevelBonus } from '@leyline/schema';
import { describe, expect, it } from 'vitest';
import { getCharacter, DATA_VERSION } from '@leyline/game-data';
import { copyCharacterDefinition, parseCharacterDefinition, prepareCharacterDefinition, applyCharacterDefinition } from '../../../../src/web/src/domain/imports/character-definition';
import { createEmptyProject } from '../../../../src/web/src/domain/workbench/workbench-project';
import { addActorFromBuild } from '../../../../src/web/src/domain/workbench/real-project';
import { createAccount } from '../../../../src/web/src/domain/account/account';
import { previewEnkaImport } from '../../../../src/web/src/domain/imports/enka-import';
import { hasRecordedReference, readRecordedReference } from '../../../helpers/recorded-reference';
import { evaluateDamage } from '@leyline/engine';
import { formatTalentDetail } from '../../../../src/web/src/domain/shared/character-info';

describe('portable real character metadata', () => {
  it('copies verified Jean data and preserves every static rule through formatted JSON', async () => {
    const original = await getCharacter('jean');
    const file = copyCharacterDefinition(original, DATA_VERSION);
    expect(file.origin).toBe('custom');
    expect(file.id).not.toBe(original.id);
    expect(file.derivedFrom?.id).toBe(original.id);
    expect(parseCharacterDefinition(exportCharacterSnapshot(file))).toMatchObject({ id: file.id, namespace: file.namespace });
    const skill = file.talents.find(skill => skill.category === 'skill')!;
    const prepared = prepareCharacterDefinition(file, { [JSON.stringify([skill.id, '0', '0'])]: '2.92' });
    expect(prepared.talents.find(skill => skill.category === 'skill')!.parameters[0].values[0]).toBe(2.92);
    expect(original.identity.name).toBe('琴');
    expect(() => prepareCharacterDefinition(file, { [JSON.stringify([skill.id, '0', '0'])]: '' })).toThrow('非负');
    expect(() => parseCharacterDefinition(JSON.stringify({ ...file, schemaVersion: 2 }))).toThrow();
    expect(() => parseCharacterDefinition(JSON.stringify({ ...JSON.parse(exportCharacterSnapshot(file)), talents: Array(2).fill(JSON.parse(exportCharacterSnapshot(file)).talents[0]) }))).toThrow('重复');
  });

  it.skipIf(!hasRecordedReference('.references/enka/official-example.json'))('applies only to a candidate snapshot of recorded Xingqiu without changing account or equipment', async () => {
    const account = createAccount();
    const preview = await previewEnkaImport(JSON.parse(readRecordedReference('.references/enka/official-example.json')), '618285856', account);
    const recorded = preview.rows.find(row => row.character.showcase!.build.character.id === 'xingqiu')!.character.showcase!.build;
    const project = createEmptyProject();
    const actorId = addActorFromBuild(project, recorded);
    const before = JSON.stringify(project), accountBefore = JSON.stringify(account);
    const file = copyCharacterDefinition(recorded.character, recorded.dataVersion);
    const talent=file.talents.find(talent=>talent.category==='skill')!;
    const base = file.metadata.talents.find(entry => entry.id === talent.id)!.hits[0].base;
    const parameter = talent.parameters.find(parameter => Array.isArray(base) && parameter.id === base[0].parameter)!;
    const level=recorded.talents.skill+talentLevelBonus(file,'skill',recorded.constellation);
    // An explicit custom trial, without an invented enemy, crit, or observed damage value.
    const calculatorFactValue=parameter.values[level-1]*2;
    const trial=prepareCharacterDefinition(file,{[JSON.stringify([talent.id,'0',String(level-1)])]:String(calculatorFactValue)});
    const trialProject=applyCharacterDefinition(project,actorId,trial);
    const trialBuild=trialProject.candidate.actors[0].build!;
    const calculation=evaluateDamage(trialBuild,{hit:characterHitRef(trialBuild.character,talent.hits[0].id),crit:null,reaction:null},undefined);
    expect(calculation.parts.multiplier).toBe(calculatorFactValue);
    expect(calculation.status).toBe('complete');
    expect(calculation.value).toBeGreaterThan(0);
    expect(calculation.assumptions?.some(a => a.key === 'critMode')).toBe(true);
    const trialTalent=trialBuild.character.talents.find(talent=>talent.category==='skill')!;
    const template=trialTalent.details.find(detail=>detail.template.includes(`{${parameter.id}:`))!.template;
    expect(formatTalentDetail(trialTalent,template,level)).toContain(`${(calculatorFactValue*100).toFixed(1)}%`);
    const next = applyCharacterDefinition(project, actorId, file);
    expect(next.candidate.actors[0].build!.character.id).toBe(file.id);
    expect(next.candidate.actors[0].build!.artifacts).toEqual(recorded.artifacts);
    expect(next.candidate.actors[0].build!.weapon).toEqual(recorded.weapon);
    expect(JSON.stringify(project)).toBe(before);
    expect(JSON.stringify(account)).toBe(accountBefore);
    file.attributes.base.attack = 0;
    expect(next.candidate.actors[0].build!.character.attributes.base.attack).toBe(recorded.character.attributes.base.attack);
    const incompatible = copyCharacterDefinition(await getCharacter('jean'), DATA_VERSION);
    expect(() => applyCharacterDefinition(project, actorId, incompatible)).toThrow('当前队员');
    expect(() => applyCharacterDefinition(project, actorId, { ...file, dataVersion: 'unavailable-version' })).toThrow('版本');
  });
});
