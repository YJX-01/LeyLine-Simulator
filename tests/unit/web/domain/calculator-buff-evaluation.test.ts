import { describe, expect, it } from 'vitest';
import { getArtifactMain, getBuildSources, getCharacter, getWeapon } from '@leyline/game-data';
import type { Build, DamageRequest, Value } from '@leyline/schema';
import {
  calculatorBuffChoices,
  evaluateCalculatorBuffChoices,
  type CalculatorBuffEvaluationEntry,
} from '../../../../src/web/src/domain/calculator/buffs';
import { mergeEvaluationChoices } from '../../../../src/web/src/domain/calculator/buffs/choice-evaluation';
import { addActorFromBuild, addSelectedHit } from '../../../../src/web/src/domain/workbench/real-project';
import { createEmptyProject } from '../../../../src/web/src/domain/workbench/workbench-project';

const DISPLAY_KEYS = [
  'source',
  'name',
  'alias',
  'code',
  'intro',
  'category',
  'originTag',
  'recipientScope',
  'autoNote',
  'description',
  'note',
  'icon',
  'modifierSpecs',
  'effectParts',
] as const;

const boolVal = (value: boolean): Value => ({ kind: 'boolean', value });
const countVal = (value: number): Value => ({ kind: 'quantity', unit: 'count', value });

function makeEntry(overrides: Partial<CalculatorBuffEvaluationEntry> = {}): CalculatorBuffEvaluationEntry {
  return {
    id: 'entry-1',
    ownerId: 'owner-1',
    effect: { namespace: 'builtin', id: 'test.effect' },
    target: 'attribute.attackPercent',
    modifiers: [{ id: 'test.mod', target: 'attribute.attackPercent' }],
    checked: true,
    explicit: false,
    disabled: false,
    requirements: [],
    fields: [],
    ...overrides,
  };
}

describe('mergeEvaluationChoices', () => {
  it('reconciles base + optional extra requirements without mutating inputs', () => {
    const baseReq = { key: 'flagA', subject: { kind: 'actor' as const, id: 'owner-1' }, value: boolVal(true) };
    const extraReq = { key: 'flagB', subject: { kind: 'actor' as const, id: 'owner-1' }, value: boolVal(true) };
    const first = makeEntry({
      requirements: [baseReq],
      modifiers: [{ id: 'mod-1', target: 'attribute.attackPercent' }],
      checked: true,
      inherent: true,
    });
    const second = makeEntry({
      requirements: [baseReq, extraReq],
      modifiers: [{ id: 'mod-2', target: 'attribute.critRate' }],
      checked: false,
      inherent: false,
    });

    const merged = mergeEvaluationChoices([first, second]);
    expect(merged).toHaveLength(1);
    expect(merged[0].requirements).toEqual([baseReq]);
    expect(merged[0].optionalRequirements).toEqual([extraReq]);
    expect(merged[0].modifiers).toHaveLength(2);
    expect(merged[0].checked).toBe(true);
    expect(merged[0].inherent).toBe(false);
    // Input entries must remain untouched.
    expect(first.modifiers).toHaveLength(1);
    expect(first.requirements).toEqual([baseReq]);
  });

  it('collapses distinct count tiers into descending anyRequirements', () => {
    const commonReq = { key: 'active', subject: { kind: 'actor' as const, id: 'owner-1' }, value: boolVal(true) };
    const tier1 = makeEntry({
      requirements: [commonReq, { key: 'stacks', subject: { kind: 'actor', id: 'owner-1' }, value: countVal(1) }],
      checked: false,
    });
    const tier3 = makeEntry({
      requirements: [commonReq, { key: 'stacks', subject: { kind: 'actor', id: 'owner-1' }, value: countVal(3) }],
      checked: true,
    });

    const merged = mergeEvaluationChoices([tier1, tier3]);
    expect(merged).toHaveLength(1);
    expect(merged[0].requirements).toEqual([commonReq]);
    expect(merged[0].anyRequirements).toEqual([
      [
        [{ key: 'stacks', subject: { kind: 'actor', id: 'owner-1' }, value: countVal(3) }],
        [{ key: 'stacks', subject: { kind: 'actor', id: 'owner-1' }, value: countVal(1) }],
      ],
    ]);
    expect(merged[0].checked).toBe(true);
  });
});

describe('evaluateCalculatorBuffChoices', () => {
  it('omits all UI display fields and matches calculatorBuffChoices on evaluation fields', async () => {
    const [character, weapon, artifactMain, sources] = await Promise.all([
      getCharacter('bennett'),
      getWeapon('dullblade'),
      getArtifactMain(),
      getBuildSources(),
    ]);
    const build: Build = {
      ...sources,
      dataVersion: character.dataVersion,
      kind: 'calculation-build',
      character,
      weapon,
      artifactMain,
      level: 90,
      ascension: 6,
      weaponLevel: 70,
      weaponAscension: 4,
      constellation: 1,
      refinement: 1,
      talents: { normal: 9, skill: 9, burst: 9 },
      artifacts: [],
      sets: [],
    };

    const project = createEmptyProject();
    const actorId = addActorFromBuild(project, build);
    const firstHit = character.talents[0].hits[0];
    const hitRef = {
      definition: { group: 'characters' as const, namespace: character.namespace, id: character.id },
      hitId: firstHit.id,
    };
    const recordId = addSelectedHit(project, actorId, hitRef, 0);
    const record = project.timeline.find(item => item.id === recordId)!;
    const damage: DamageRequest = record.damage!;

    const pureChoices = evaluateCalculatorBuffChoices(project, actorId, damage, 0, recordId);
    const fullChoices = calculatorBuffChoices(project, actorId, damage, 0, recordId);

    expect(pureChoices.length).toBeGreaterThan(0);
    expect(pureChoices.map(item => item.id)).toEqual(fullChoices.map(item => item.id));

    for (let i = 0; i < pureChoices.length; i++) {
      const pure = pureChoices[i];
      const full = fullChoices[i];
      for (const key of DISPLAY_KEYS) {
        expect(Object.hasOwn(pure, key)).toBe(false);
      }
      expect(pure.ownerId).toBe(full.ownerId);
      expect(pure.effect).toEqual(full.effect);
      expect(pure.target).toBe(full.target);
      expect(pure.checked).toBe(full.checked);
      expect(pure.disabled).toBe(full.disabled);
      expect(pure.explicit).toBe(full.explicit);
      expect(pure.inherent).toBe(full.inherent);
      expect(pure.relevant).toBe(full.relevant);
      expect(pure.modifiers).toEqual(full.modifiers);
      expect(pure.requirements).toEqual(full.requirements);
      expect(pure.optionalRequirements).toEqual(full.optionalRequirements);
      expect(pure.anyRequirements).toEqual(full.anyRequirements);
      expect(pure.fields).toEqual(full.fields);
      expect(pure.timing).toEqual(full.timing);
    }
  }, 20000);
});
