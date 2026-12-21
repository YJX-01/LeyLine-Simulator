import { describe, expect, it } from 'vitest';
import { grantedBuildEffects, grantedResonances } from '@leyline/engine';
import { getArtifactMain, getBuildSources, getCharacter, getWeapon } from '@leyline/game-data';
import {
  createTalentRankReader,
  subjectFacts,
  type Build,
  type DamageRequest,
  type Value,
} from '@leyline/schema';
import {
  collectMatchedGrants,
  resolveBuffQueryContext,
} from '../../../../src/web/src/domain/calculator/buffs/choice-context';
import {
  materializeIntervalCurrent,
  mergeEffectiveIntervalFacts,
} from '../../../../src/web/src/domain/calculator/buffs/choice-instances';
import { buildGrantPresentation } from '../../../../src/web/src/domain/calculator/buffs/choice-presentation';
import { calculatorIntervals, setCalculatorFact } from '../../../../src/web/src/domain/calculator/hits';
import { addActorFromBuild, addSelectedHit } from '../../../../src/web/src/domain/workbench/real-project';
import { createEmptyProject } from '../../../../src/web/src/domain/workbench/workbench-project';

const boolVal = (value: boolean): Value => ({ kind: 'boolean', value });
const countVal = (value: number): Value => ({ kind: 'quantity', value, unit: 'count' });

function makeBaseDamage(): DamageRequest {
  return {
    hit: { definition: { namespace: 'genshin', id: 'test', group: 'characters' }, hitId: 'hit' },
    crit: 'expected',
    reaction: 'none',
    facts: [],
    effectApplications: [],
  };
}

function makeInterval(overrides: { recipientId?: string; facts?: Record<string, Value> } = {}) {
  return {
    id: 'interval-1',
    actorId: 'owner-1',
    buff: { namespace: 'genshin', id: 'test.effect' },
    startMs: 0,
    endMs: 10000,
    ...overrides,
  };
}

describe('materializeIntervalCurrent', () => {
  it('enforces priority: intervalFacts > current explicit > confirmedDefaults > field.inherited', () => {
    const current = makeBaseDamage();
    setCalculatorFact(current, { key: 'explicitWinsDefault', subject: { kind: 'actor', id: 'owner-1' }, value: countVal(2) }, 'owner-1', 'explicit');
    setCalculatorFact(current, { key: 'intervalWinsExplicit', subject: { kind: 'actor', id: 'owner-1' }, value: countVal(3) }, 'owner-1', 'explicit');
    const snapshot = structuredClone(current);

    const fields = [
      { key: 'inheritedOnly', label: 'Inherited', type: { kind: 'quantity' as const, unit: 'count' as const }, subject: { kind: 'actor' as const, id: 'owner-1' }, inherited: countVal(1) },
      { key: 'defaultWinsInherited', label: 'Default', type: { kind: 'quantity' as const, unit: 'count' as const }, subject: { kind: 'actor' as const, id: 'owner-1' }, inherited: countVal(1) },
      { key: 'explicitWinsDefault', label: 'Explicit', type: { kind: 'quantity' as const, unit: 'count' as const }, subject: { kind: 'actor' as const, id: 'owner-1' }, inherited: countVal(1) },
      { key: 'intervalWinsExplicit', label: 'Interval', type: { kind: 'quantity' as const, unit: 'count' as const }, subject: { kind: 'actor' as const, id: 'owner-1' }, inherited: countVal(1) },
    ];
    const confirmedDefaults = new Map<string, Value>([
      ['defaultWinsInherited', countVal(5)],
      ['explicitWinsDefault', countVal(6)],
      ['intervalWinsExplicit', countVal(7)],
      ['ownerOnlyDefault', boolVal(true)],
      ['source:ignoredFlag', boolVal(true)],
    ]);
    const interval = makeInterval({
      recipientId: 'recipient-1',
      facts: {
        intervalWinsExplicit: countVal(9),
        unmatchedIntervalFact: boolVal(true),
      },
    });

    const result = materializeIntervalCurrent(current, interval, 'owner-1', 'recipient-1', fields, confirmedDefaults);
    // Original request must not be mutated.
    expect(current).toEqual(snapshot);

    const ownerFacts = subjectFacts(result.facts, { kind: 'actor', id: 'owner-1' });
    expect(ownerFacts?.inheritedOnly).toEqual({ provenance: 'preset', sourceRefs: [], value: countVal(1) });
    expect(ownerFacts?.defaultWinsInherited).toEqual({ provenance: 'preset', sourceRefs: [], value: countVal(5) });
    expect(ownerFacts?.explicitWinsDefault).toEqual({ provenance: 'explicit', sourceRefs: [], value: countVal(2) });
    expect(ownerFacts?.intervalWinsExplicit).toEqual({ provenance: 'explicit', sourceRefs: [], value: countVal(9) });
    expect(ownerFacts?.ownerOnlyDefault).toEqual({ provenance: 'preset', sourceRefs: [], value: boolVal(true) });
    expect(ownerFacts?.unmatchedIntervalFact).toEqual({ provenance: 'explicit', sourceRefs: [], value: boolVal(true) });
    expect(ownerFacts?.['source:ignoredFlag']).toBeUndefined();
  });

  it('applies recipient:onField only when buffInterval.recipientId matches recipientId and no explicit value exists', () => {
    const confirmedDefaults = new Map<string, Value>([['recipient:onField', boolVal(true)]]);

    const matched = materializeIntervalCurrent(
      makeBaseDamage(),
      makeInterval({ recipientId: 'recipient-1' }),
      'owner-1',
      'recipient-1',
      [],
      confirmedDefaults,
    );
    expect(subjectFacts(matched.facts, { kind: 'actor', id: 'recipient-1' })?.onField)
      .toEqual({ provenance: 'preset', sourceRefs: [], value: boolVal(true) });

    const mismatched = materializeIntervalCurrent(
      makeBaseDamage(),
      makeInterval({ recipientId: 'other-actor' }),
      'owner-1',
      'recipient-1',
      [],
      confirmedDefaults,
    );
    expect(subjectFacts(mismatched.facts, { kind: 'actor', id: 'recipient-1' })?.onField).toBeUndefined();

    const withExplicit = makeBaseDamage();
    setCalculatorFact(withExplicit, { key: 'onField', subject: { kind: 'actor', id: 'recipient-1' }, value: boolVal(false) }, 'owner-1', 'explicit');
    const kept = materializeIntervalCurrent(
      withExplicit,
      makeInterval({ recipientId: 'recipient-1' }),
      'owner-1',
      'recipient-1',
      [],
      confirmedDefaults,
    );
    expect(subjectFacts(kept.facts, { kind: 'actor', id: 'recipient-1' })?.onField)
      .toEqual({ provenance: 'explicit', sourceRefs: [], value: boolVal(false) });
  });

  it('merges effective interval facts while excluding source: and recipient:onField keys', () => {
    expect(mergeEffectiveIntervalFacts(undefined, undefined)).toBeUndefined();
    expect(mergeEffectiveIntervalFacts(new Map([['source:foo', boolVal(true)], ['recipient:onField', boolVal(true)]]), undefined)).toBeUndefined();
    expect(mergeEffectiveIntervalFacts(
      new Map<string, Value>([
        ['source:foo', boolVal(true)],
        ['recipient:onField', boolVal(true)],
        ['stacks', countVal(2)],
        ['active', boolVal(true)],
      ]),
      { stacks: countVal(4), extra: boolVal(false) },
    )).toEqual({
      stacks: countVal(4),
      active: boolVal(true),
      extra: boolVal(false),
    });
  });
});

describe('buildGrantPresentation', () => {
  it('produces deterministic presentation metadata for character, weapon, and resonance grants', async () => {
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
    const rank = createTalentRankReader([{ build }]);
    const grants = grantedBuildEffects(build);
    expect(grants.length).toBeGreaterThan(0);

    const charGrant = grants.find(g => g.entity.kind === 'character-definition');
    expect(charGrant).toBeDefined();
    const charPresentation = buildGrantPresentation({ ...charGrant!, build }, rank, {
      matchedCastSkills: [{ name: '美妙旅程' }],
    });
    expect(charPresentation.source).toBe(character.identity.name);
    expect(charPresentation.category).toBe('character');
    expect(charPresentation.description).toBe(charPresentation.effectPart.text);
    expect(typeof charPresentation.autoNote).toBe('string');

    // Verify resonance presentation resolves element icon, source, category, and originTag cleanly (4-member party required).
    const withElement = (id: string, element: 'pyro' | 'cryo'): Build => ({
      ...build,
      character: {
        ...character,
        id,
        identity: { ...character.identity, element },
      },
    });
    const pyroResonance = grantedResonances([
      { id: 'pyro-1', build: withElement('pyro-1', 'pyro') },
      { id: 'pyro-2', build: withElement('pyro-2', 'pyro') },
      { id: 'cryo-1', build: withElement('cryo-1', 'cryo') },
      { id: 'cryo-2', build: withElement('cryo-2', 'cryo') },
    ]);
    expect(pyroResonance?.grants.length).toBeGreaterThan(0);
    const pyroGrant = pyroResonance!.grants.find(g => /resonance\.pyro\b/.test(g.effect.buff?.id ?? g.effect.identity.id));
    expect(pyroGrant).toBeDefined();
    const resPresentation = buildGrantPresentation({ ...pyroGrant!, build }, rank);
    expect(resPresentation.source).toBe('元素共鸣');
    expect(resPresentation.category).toBe('resonance');
    expect(resPresentation.originTag).toBe('共鸣');
    expect(resPresentation.icon).toEqual({ kind: 'elements', id: 'pyro' });
  }, 20000);
});

describe('resolveBuffQueryContext', () => {
  it('organizes query state into 5 bounded sub-objects with <= 6 fields each', async () => {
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
    const recordId = addSelectedHit(project, actorId, {
      definition: { group: 'characters', namespace: character.namespace, id: character.id },
      hitId: firstHit.id,
    }, 0);
    const damage = project.timeline.find(item => item.id === recordId)!.damage!;
    const intervals = calculatorIntervals(project, actorId, 0, recordId);

    const query = resolveBuffQueryContext(project, actorId, damage, 0, recordId, intervals);
    expect(query).not.toBeNull();
    expect(Object.keys(query!).sort()).toEqual(['facts', 'hit', 'party', 'target', 'timeline']);
    expect(Object.keys(query!.target).length).toBeLessThanOrEqual(6);
    expect(Object.keys(query!.hit).length).toBeLessThanOrEqual(6);
    expect(Object.keys(query!.facts).length).toBeLessThanOrEqual(6);
    expect(Object.keys(query!.party).length).toBeLessThanOrEqual(6);
    expect(Object.keys(query!.timeline).length).toBeLessThanOrEqual(6);
    expect(collectMatchedGrants(project, query!).length).toBeGreaterThan(0);
  }, 20000);
});
