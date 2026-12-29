import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { getArtifactMain, getCharacter, getCharacterActions, getWeapon, loadCatalog } from '@leyline/game-data';
import {
  artifactItemSchema,
  artifactMainTableSchema,
  artifactSubstatLimits,
  builtinAttributeDomains,
  calculationValueSchema,
  characterHitRef,
  formulaDefinitionSchema,
  hitBelongsToCharacter,
  isCalculatorDamageModifier,
  parseCalculationJson,
  projectSchema,
  structuredHitRequestSchema,
  talentInputIssues,
  type ArtifactMainTable,
  type Build,
  type CalculationBundle,
  type CalculationEvent,
  type CalculationFact,
  type CharacterActionsDefinition,
  type CharacterDefinition,
  type CombatContext,
  type DefinitionRef,
  type FormulaDefinition,
  type StateMachineRequest,
  type StructuredCombatSetup,
  type StructuredHitRequest,
  type Value,
} from '@leyline/schema';
import {
  compileCalculation,
  compileCharacterActions,
  createStructuredCombatContext,
  describeCalculationTemplate,
  evaluateBoundFormula,
  evaluateFormula,
  evaluateStateMachine,
  prepareStructuredBuilds,
} from '@leyline/engine';
import { CalculationSession } from '../../src/engine/src/calculation/core/interpret';
import { standardReactionParameters } from '../../src/engine/src/calculation/core/templates';
import {
  emptyExcluded,
  fastDefinitionKey,
  fastDefinitionPartKey,
  hasMultipleOnField,
  originOf,
  readTeamCountOrRegion,
} from '../../src/engine/src/calculation/runtime/bound-evaluator';
import {
  firstOwn,
  own,
  part,
  readExplicitFact,
  readIntervalStateFact,
  readScopedFact,
  readTargetInputAt,
  stateFrameKey,
  subjectKey,
  type FactLookupStore,
  type RuntimeReadFrame,
} from '../../src/engine/src/calculation/runtime/effect-resolution';
import { APP_VERSION } from '@leyline/schema/version';
import { createLegalArtifact, loadTestBuild } from '../helpers/test-fixtures';
import { buildPreNormalizedBaseBundle } from '../../tools/lib/catalog/calculation-library.mjs';

const ref = (id: string): DefinitionRef => ({ namespace: 'builtin', id });
const quantity = (unit: Extract<Value, { kind: 'quantity' }>['unit'], value: number): Value => ({ kind: 'quantity', unit, value });
const fact = (value: CalculationFact['value'], provenance: CalculationFact['provenance'] = 'explicit'): CalculationFact => ({
  value,
  provenance,
  sourceRefs: ['test:src'],
});

function makeBaseFrame(eventId = 'e1'): RuntimeReadFrame {
  return {
    ownerId: 'a1',
    recipientId: 'a1',
    contributorId: null,
    targetId: 't1',
    eventId,
    phase: 'before',
    sourceEventId: null,
    hit: null,
    captures: {},
    facts: {},
    actorFacts: {},
    applications: [],
    factOverrides: [],
    excluded: emptyExcluded,
    instance: null,
  };
}

describe('calculation compiler, binding readers, state machines, schemas, and catalog contract', () => {
  let library: CalculationBundle;
  let main: ArtifactMainTable;
  let nahida: CharacterDefinition;
  let vesna: CharacterDefinition;
  let vesnaActions: CharacterActionsDefinition;
  let vesnaBuild: Build;
  let triKarmaFormula: FormulaDefinition;

  beforeAll(async () => {
    library = structuredClone(buildPreNormalizedBaseBundle()) as CalculationBundle;
    main = await getArtifactMain();
    [nahida, vesna] = await Promise.all([getCharacter('nahida'), getCharacter('vesna')]);
    vesnaActions = (await getCharacterActions({ namespace: vesna.namespace, id: vesna.id }))!;
    vesnaBuild = await loadTestBuild('vesna', 'favoniussword', { talents: { normal: 10, skill: 10, burst: 10 } });
    triKarmaFormula = nahida.calculation.bundle.formulas.find(item => item.identity.id === 'nahida.skill.tri-karma.base')!;
  });

  function miniBundle(definition = structuredClone(triKarmaFormula)): CalculationBundle {
    return {
      sources: [{ id: 'character.builtin.nahida', kind: 'definition' }],
      formulas: [definition],
      tables: [],
      attributes: [],
      effects: [],
      stateMachines: [],
      aggregates: [],
    };
  }

  it('compiles templates cleanly, rejects metadata tampering, cycles, and prototype names', () => {
    const bundle = miniBundle();
    const compiled = compileCalculation(bundle);
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    expect(compiled.program.runtimeVersion).toBe(APP_VERSION);
    expect(describeCalculationTemplate(triKarmaFormula).outputs.base).toEqual({ kind: 'quantity', unit: 'damage' });
    expect(evaluateFormula(compiled.program, triKarmaFormula.identity, {}, { outputs: ['base'] }).execution).toBe('partial');
    expect(evaluateFormula(compiled.program, triKarmaFormula.identity, {}, { outputs: ['constructor'] }).execution).toBe('invalid');
    expect(evaluateFormula(compiled.program, triKarmaFormula.identity, { constructor: quantity('scalar', 1) }).execution).toBe('invalid');

    const badFields: Record<string, unknown>[] = [
      { nodes: [] },
      { inputs: {} },
      { modifierPorts: {} },
    ];
    for (const patch of badFields) {
      const copy = miniBundle();
      Object.assign(copy.formulas[0], patch);
      expect(compileCalculation(copy).ok).toBe(false);
    }

    const cycleBundle = structuredClone(library);
    const critSel = cycleBundle.formulas.find(item => item.identity.id === 'crit-selected')!;
    if (critSel.template.id !== 'crit-selected') throw new Error('Expected crit-selected template');
    critSel.template.calculation = { ...critSel.identity };
    const cycleRes = compileCalculation(cycleBundle);
    expect(cycleRes.ok).toBe(false);
    if (!cycleRes.ok) expect(cycleRes.diagnostics.some(d => d.code === 'cycle')).toBe(true);

    const lowBudget = evaluateFormula(compiled.program, triKarmaFormula.identity, {}, { limits: { visits: 1 } });
    expect(lowBudget.execution).toBe('invalid');
    expect(lowBudget.diagnostics.some(d => d.code === 'budget')).toBe(true);
  });

  it('evaluates defense cap, resistance branches, crit clamping, and reaction table lookups', () => {
    const compiled = compileCalculation(library);
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;

    const num = (res: ReturnType<typeof evaluateFormula>, key = 'value') => {
      const out = res.outputs[key];
      return out.state === 'known' && out.value.kind === 'quantity' ? out.value.value : NaN;
    };
    for (const reduction of [0.89, 0.9, 0.98, 1.1]) {
      const res = evaluateFormula(compiled.program, ref('defense'), {
        characterLevel: quantity('count', 1),
        enemyLevel: quantity('count', 90),
        reduction: quantity('scalar', reduction),
        ignore: quantity('scalar', 0.6),
      });
      expect(num(res)).toBeCloseTo(101 / (101 + 190 * (1 - Math.min(0.9, reduction)) * 0.4), 12);
    }
    for (const [resVal, expected] of [[-0.1, 1.05], [0, 1], [0.75, 0.25], [1, 0.2]]) {
      expect(num(evaluateFormula(compiled.program, ref('resistance'), { resistance: quantity('scalar', resVal) }))).toBeCloseTo(expected, 12);
    }
    expect(num(evaluateFormula(compiled.program, ref('crit'), { critRate: quantity('scalar', 1.2), critDamage: quantity('scalar', 0.5) }, { outputs: ['expected'] }), 'expected')).toBe(1.5);
    expect(evaluateFormula(compiled.program, ref('crit-selected'), { mode: { kind: 'enum', value: 'noncritical' }, critRate: null, critDamage: null }).requiredInputs).toEqual([]);
  });

  it('resolves definition caches, interval/override fact stores, team counts, and on-field flags', () => {
    const attrRef = ref('attribute.atk');
    const defObj = { identity: attrRef, sources: [] };
    expect(fastDefinitionKey(attrRef)).toBe(fastDefinitionKey(attrRef));
    expect(fastDefinitionPartKey(attrRef)).toBe(part(fastDefinitionKey(attrRef)));
    expect(originOf(defObj)).toBe(originOf(defObj));
    expect(own({ a: 1 }, 'toString')).toBeUndefined();
    expect(firstOwn({ a: 1 }, { b: 2 }, 'b')).toBe(2);

    const actorSubj = { kind: 'actor' as const, id: 'a1' };
    const events = new Map<string, CombatContext['events'][number]>([
      ['e1', { id: 'e1', timeMs: 1000, order: 0, actorId: 'a1', skillId: null, subjectFacts: [] } as unknown as CombatContext['events'][number]],
      ['e2', { id: 'e2', timeMs: 2500, order: 1, actorId: 'a1', skillId: null, subjectFacts: [] } as unknown as CombatContext['events'][number]],
    ]);
    const store: FactLookupStore = {
      events,
      intervals: new Map([[subjectKey(actorSubj, 'shielded'), [
        { id: 'i1', subject: actorSubj, startMs: 500, endMs: 1500, facts: { shielded: fact({ kind: 'boolean', value: true }) } },
      ]]]),
      overrides: new Map([[subjectKey(actorSubj, 'custom'), fact(quantity('count', 3))]]),
      stateFrames: new Map([[stateFrameKey(actorSubj, 'stacks', 'e1', 'before'), fact(quantity('count', 2), 'derived')]]),
      initialEventId: 'e1',
      subjects: {
        team: { inputs: {}, facts: {}, actorFacts: {} },
        actors: new Map([['a1', { id: 'a1', inputs: {}, facts: { fallback: fact({ kind: 'boolean', value: true }, 'preset') } } as unknown as CombatContext['actors'][number]]]),
        targets: new Map([['t1', {
          id: 't1',
          inputs: {},
          facts: {},
          inputIntervals: [{ startMs: 900, endMs: 1200, inputs: { res: fact(quantity('scalar', 0.1)) } }],
        } as unknown as CombatContext['targets'][number]]]),
      },
    };
    expect(readExplicitFact(store, actorSubj, 'custom', makeBaseFrame('e1'))?.value).toEqual(quantity('count', 3));
    expect(readIntervalStateFact(store, actorSubj, 'shielded', makeBaseFrame('e1'))?.value).toEqual({ kind: 'boolean', value: true });
    expect(readIntervalStateFact(store, actorSubj, 'shielded', makeBaseFrame('e2'))).toBeUndefined();
    expect(readScopedFact(store, actorSubj, 'stacks', makeBaseFrame('e1'))?.value).toEqual(quantity('count', 2));
    expect(readScopedFact(store, actorSubj, 'fallback', { ...makeBaseFrame('e1'), ignorePresets: true })).toBeUndefined();
    expect(readTargetInputAt(events, store.subjects.targets.get('t1')!, 'res', makeBaseFrame('e1'))?.value).toEqual(quantity('scalar', 0.1));

    const actorsList = [
      { id: 'a1', identity: { element: 'pyro', region: 'mondstadt', sourceRefs: ['s1'] } },
      { id: 'a2', identity: { element: 'pyro', region: 'liyue', sourceRefs: ['s2'] } },
      { id: 'a3', identity: { element: 'hydro', region: undefined, sourceRefs: ['s3'] } },
    ] as unknown as CombatContext['actors'];
    const ctx = { actors: actorsList } as CombatContext;
    const session = new CalculationSession(ref('test.formula'), false);
    const origin = { definition: { identity: ref('test.formula'), sources: [] }, pointer: '' };
    const count = readTeamCountOrRegion(
      { context: ctx, actors: new Map(actorsList.map(a => [a.id, a])), session, missing: (_o, k) => session.missing(origin, k, { kind: 'enum', values: ['other'] }, 'team-composition', '/ctx') },
      { kind: 'team-count', elements: ['pyro'], match: 'include', excludeOwner: false },
      makeBaseFrame('e1'),
      origin,
      false,
    );
    expect(count).toMatchObject({ state: 'known', value: { value: 2 } });
    const onFieldStore: FactLookupStore = {
      events,
      intervals: new Map(),
      overrides: new Map(),
      stateFrames: new Map(),
      initialEventId: 'e1',
      subjects: {
        team: { inputs: {}, facts: {}, actorFacts: {} },
        actors: new Map(actorsList.map(a => [a.id, { ...a, inputs: {}, facts: { onField: fact({ kind: 'boolean', value: true }) } }])),
        targets: new Map(),
      },
    };
    expect(hasMultipleOnField(onFieldStore, ctx, makeBaseFrame('e1'))).toBe(true);
  });

  it('executes Vesna event-state machine transitions, stack expiries, C1 free cast, and phase isolation', () => {
    expect(compileCharacterActions(vesnaActions, vesna, library).ok).toBe(true);
    const action = (id: string, timeMs = 0, facts: CalculationEvent['facts'] = {}): CalculationEvent => {
      const def = vesnaActions.actions.find(item => item.id === `vesna.${id}`)!;
      return { id, kind: 'action', actionId: def.id, actorId: 'vesna', targetIds: [], timeMs, order: 0, ...(def.skillId ? { skillId: def.skillId } : {}), sourceEventIds: [], facts };
    };
    const probe = (timeMs: number): CalculationEvent => ({ id: `b.${timeMs}`, kind: 'state-change', actorId: 'vesna', targetIds: [], timeMs, order: 0, sourceEventIds: [], facts: {} });
    const calculation = vesnaActions.calculation;
    if (!calculation) throw new Error('Missing Vesna calculation');
    const makeRequest = (): StateMachineRequest => ({
      id: 'vesna-sm',
      definition: calculation.stateMachine,
      ownerId: 'vesna',
      targetId: 'enemy',
      startMs: 0,
      initial: Object.fromEntries(calculation.bundle.stateMachines[0].states.map(s => [s.key, { value: s.inactiveValue, expiresAtMs: null }])),
    });
    const run = (events: CalculationEvent[], req = makeRequest(), constellation = 0) => {
      const prepared = prepareStructuredBuilds([{ id: 'vesna', build: { ...vesnaBuild, constellation } }], calculation.bundle);
      expect(prepared.ok).toBe(true);
      if (!prepared.ok) throw new Error('Vesna prep failed');
      const setup: StructuredCombatSetup = {
        events,
        targets: [{
          id: 'enemy',
          inputs: {
            level: fact(quantity('count', 90)),
            defenseReduction: fact(quantity('scalar', 0)),
            ordinaryDamageReduction: fact(quantity('scalar', 0)),
            'resistance.anemo': fact(quantity('scalar', 0.1)),
          },
          facts: {},
        }],
        team: { inputs: {}, facts: {}, actorFacts: {} },
        factIntervals: [{
          id: 'rad',
          subject: { kind: 'actor', id: 'vesna' },
          startMs: 0,
          endMs: 100000,
          facts: { radiance: fact({ kind: 'enum', value: 'none' }) },
        }],
        sources: [],
      };
      const context = createStructuredCombatContext(prepared.team, setup);
      return {
        prepared: prepared.team,
        context,
        state: evaluateStateMachine(prepared.team.program, context, req),
      };
    };
    const readOut = (state: ReturnType<typeof evaluateStateMachine>, eventId: string, phase: 'before' | 'after', key: string) => {
      const out = state.outputs[JSON.stringify([eventId, phase, `vesna.${key}`])];
      return out?.state === 'known' ? out.value.value : out?.state;
    };

    const entered = run([action('skill-enter'), probe(15000)], makeRequest(), 2);
    expect(entered.state.execution).toBe('complete');
    expect(readOut(entered.state, 'skill-enter', 'before', 'stance')).toBe(false);
    expect(readOut(entered.state, 'skill-enter', 'after', 'stance')).toBe(true);
    expect(readOut(entered.state, 'skill-enter', 'after', 'disciplineStacks')).toBe(6);
    expect(readOut(entered.state, 'b.15000', 'before', 'stance')).toBe(false);

    const expiryReq = makeRequest();
    expiryReq.startMs = 1000;
    expiryReq.initial['vesna.disciplineStacks'] = { value: quantity('count', 2), expiresAtMs: null, stackExpiries: [20000, 21000] };
    const expired = run([probe(19999), probe(20000), probe(21000)], expiryReq);
    expect(readOut(expired.state, 'b.19999', 'before', 'disciplineStacks')).toBe(2);
    expect(readOut(expired.state, 'b.20000', 'before', 'disciplineStacks')).toBe(1);
    expect(readOut(expired.state, 'b.21000', 'before', 'disciplineStacks')).toBe(0);

    // Phase isolation: after-state damage differs from before-state without backward leak.
    entered.context.stateFrames = entered.state.stateFrames;
    const hit = vesna.talents.find(t => t.id === 'vesna.skill')!.hits.find(h => h.id === 'vesna.skill.param1')!;
    const frame = {
      ownerId: 'vesna',
      recipientId: 'vesna',
      contributorId: null,
      targetId: 'enemy',
      eventId: 'skill-enter',
      sourceEventId: null,
      phase: 'before' as const,
      facts: { critMode: fact({ kind: 'enum', value: 'noncritical' }), reactionMode: fact({ kind: 'enum', value: 'none' }) },
      actorFacts: {},
      captures: {},
      applications: [],
      factOverrides: [],
      hit: { skillId: 'vesna.skill', hitId: hit.id, element: hit.element, category: hit.category, family: Object.keys(hit.damage)[0], origin: hit.origin, reactionId: null },
    };
    const inv = Object.values(hit.damage)[0];
    const beforeOut = evaluateBoundFormula(entered.prepared.program, entered.context, inv, frame).outputs[inv.output];
    const afterOut = evaluateBoundFormula(entered.prepared.program, entered.context, inv, { ...frame, phase: 'after' }).outputs[inv.output];
    if (beforeOut.state === 'known' && afterOut.state === 'known' && beforeOut.value.kind === 'quantity' && afterOut.value.kind === 'quantity') {
      expect(afterOut.value.value / beforeOut.value.value).toBeCloseTo(1.4, 12);
    }
  });

  it('validates formula JSON strictness, 4/5-star artifact rarity contracts, project schema, and frozen catalog', async () => {
    const rawDoc = JSON.stringify(triKarmaFormula, null, 2);
    expect(formulaDefinitionSchema.safeParse(triKarmaFormula).success).toBe(true);
    expect(formulaDefinitionSchema.safeParse({ ...triKarmaFormula, nodes: [] }).success).toBe(false);
    expect(calculationValueSchema.safeParse({ kind: 'quantity', unit: 'count', value: 1.5 }).success).toBe(false);
    const dup = rawDoc.replace('"namespace": "builtin"', '"namespace": "builtin", "namesp\\u0061ce": "custom"');
    expect(parseCalculationJson(dup).ok).toBe(false);

    expect(artifactMainTableSchema.safeParse(main).success).toBe(true);
    expect(Object.values(main[4]).every(vals => vals.length === 17)).toBe(true);
    expect(Object.values(main[5]).every(vals => vals.length === 21)).toBe(true);
    expect(main[4].elementalMastery[16]).toBe(139.3);
    expect(main[5].elementalMastery[20]).toBe(186.5);
    expect(artifactMainTableSchema.safeParse(main[5]).success).toBe(false);

    const sample5 = createLegalArtifact({ id: 'rarity-5', slot: 'flower', setId: 'gladiatorsfinale', rarity: 5, level: 20, seed: 303 });
    expect(artifactItemSchema.safeParse({ ...sample5, rarity: 4 }).success).toBe(false);
    const sample4 = createLegalArtifact({ id: 'rarity-4', slot: 'flower', setId: 'instructor', rarity: 4, level: 16, seed: 304 });
    expect(artifactItemSchema.safeParse(sample4).success).toBe(true);
    expect(artifactItemSchema.safeParse({ ...sample4, substats: sample4.substats.map(s => ({ ...s, rolls: 1 })) }).success).toBe(false);
    expect(artifactSubstatLimits[4].critRate!).toBeLessThan(artifactSubstatLimits[5].critRate!);

    const projBase = { calculationProfile: 'direct', id: 'contract', candidate: { id: 'c', actors: [] }, conditions: {}, timeline: [], objective: {} };
    expect(projectSchema.safeParse(projBase).success).toBe(true);
    expect(projectSchema.safeParse({ ...projBase, rulesVersion: 'legacy' }).success).toBe(false);

    // Spot-check catalog integrity and deep-freeze isolation without iterating all 154 characters.
    const catalog = await loadCatalog();
    expect(catalog.characters.length).toBeGreaterThan(100);
    expect(catalog.characters.find(entry => entry.id === 'jean')?.name).toBe('琴');
    expect(catalog.weapons.find(entry => entry.id === 'favoniussword')?.name).toBe('西风剑');
    const jean = await getCharacter('jean');
    expect(Object.isFrozen(jean)).toBe(true);
    expect(() => {
      jean.attributes.base.attack = 999;
    }).toThrow(TypeError);
    const copy = structuredClone(jean);
    copy.attributes.base.attack = 999;
    expect((await getCharacter('jean')).attributes.base.attack).toBe(18.62);
    await expect(getCharacter('missing')).rejects.toThrow('不存在');

    const rollTable = JSON.parse(readFileSync(new URL('../../src/game-data/data/tables/artifact-rolls.json', import.meta.url), 'utf8')) as {
      affixes: Record<string, { stat: keyof typeof artifactSubstatLimits[4]; rarity: number; value: number }>;
    };
    const max4 = Math.max(...Object.values(rollTable.affixes).filter(a => a.rarity === 4 && a.stat === 'critRate').map(a => a.value));
    expect(artifactSubstatLimits[4].critRate!).toBeGreaterThanOrEqual(max4 * 4);
  });

  it('enforces hit ownership, canonical attribute domains, calculator modifier filtering, and structured hit request schema', async () => {
    const jean = await getCharacter('jean');
    const hitRef = characterHitRef(jean, 'jean.skill.param1');
    expect(hitBelongsToCharacter(hitRef, jean)).toBe(true);
    expect(hitBelongsToCharacter({ ...hitRef, definition: { ...hitRef.definition, group: 'weapons' } }, jean)).toBe(false);
    expect(hitBelongsToCharacter({ ...hitRef, definition: { ...hitRef.definition, namespace: 'custom' } }, jean)).toBe(false);
    expect(hitBelongsToCharacter({ ...hitRef, definition: { ...hitRef.definition, id: 'kaeya' } }, jean)).toBe(false);

    const common = JSON.parse(readFileSync(new URL('../../src/game-data/data/calculation/common.json', import.meta.url), 'utf8')) as {
      attributes: { identity: { id: string }; domain: string }[];
    };
    const reactions = JSON.parse(readFileSync(new URL('../../src/game-data/data/calculation/reactions.json', import.meta.url), 'utf8')) as {
      calculation: { attributes: { identity: { id: string }; domain: string }[] };
    };
    for (const attribute of common.attributes) {
      expect(attribute.domain, attribute.identity.id).toBeDefined();
      expect(builtinAttributeDomains[attribute.identity.id], attribute.identity.id).toBe(attribute.domain);
    }
    for (const attribute of reactions.calculation.attributes) {
      expect(attribute.domain, attribute.identity.id).toBe('damage');
    }

    expect(isCalculatorDamageModifier('attribute.attackPercent')).toBe(true);
    expect(isCalculatorDamageModifier('attribute.critRate')).toBe(true);
    expect(isCalculatorDamageModifier('attribute.attackPercent', { scope: 'exploration' })).toBe(false);
    expect(isCalculatorDamageModifier('attribute.damageBonus', { scope: 'exploration' })).toBe(false);
    expect(isCalculatorDamageModifier('attribute.shieldStrength')).toBe(false);

    const hitRequest: StructuredHitRequest = {
      actorId: 'actor',
      hit: hitRef,
      frame: {
        targetId: 'enemy',
        eventId: 'evt-1',
        sourceEventId: null,
        phase: 'after',
        facts: {},
        actorFacts: {},
        captures: {},
        applications: [],
        factOverrides: [],
      },
      critMode: 'noncritical',
      reactionMode: 'none',
    };
    expect(structuredHitRequestSchema.safeParse(hitRequest).success).toBe(true);
    expect(structuredHitRequestSchema.safeParse({ ...hitRequest, critMode: 'invalid' }).success).toBe(false);

    expect(standardReactionParameters.amplifying.vaporize).toEqual({ hydro: 2, pyro: 1.5 });
    expect(standardReactionParameters.amplifying.melt).toEqual({ pyro: 2, cryo: 1.5 });
    expect(standardReactionParameters.additive).toMatchObject({ aggravate: 1.15, spread: 1.25 });

    const sampleTalent = {
      inputs: [{ id: 'stacks', type: { kind: 'quantity' as const, unit: 'count' as const }, min: 0, max: 3, integer: true, constellationLimits: [{ rank: 1, max: 5 }] }],
    };
    expect(talentInputIssues(sampleTalent, { stacks: null }, 0)).toEqual([]);
    expect(talentInputIssues(sampleTalent, { stacks: 3 }, 0)).toEqual([]);
    expect(talentInputIssues(sampleTalent, { stacks: 5 }, 0)).toHaveLength(1);
    expect(talentInputIssues(sampleTalent, { stacks: 5 }, 1)).toEqual([]);
    expect(talentInputIssues(sampleTalent, { unknown: 1 }, 0)).toHaveLength(1);
  });
});
