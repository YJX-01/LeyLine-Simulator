import { describe, expect, it } from 'vitest';
import type { CalculationFact, CombatContext, DefinitionRef } from '@leyline/schema';
import { CalculationSession } from '../../../../src/engine/src/calculation/core/session';
import {
  hasMultipleOnField,
  readTeamCountOrRegion,
} from '../../../../src/engine/src/calculation/runtime/binding-readers';
import {
  readExplicitFact,
  readIntervalStateFact,
  readScopedFact,
  readTargetInputAt,
  type FactLookupStore,
} from '../../../../src/engine/src/calculation/runtime/fact-readers';
import type { RuntimeReadFrame } from '../../../../src/engine/src/calculation/runtime/contribution-merge';
import {
  emptyExcluded,
  fastDefinitionKey,
  fastDefinitionPartKey,
  firstOwn,
  originOf,
  own,
  part,
  stateFrameKey,
  subjectKey,
} from '../../../../src/engine/src/calculation/runtime/definition-cache';

function makeFact(value: CalculationFact['value'], provenance: CalculationFact['provenance'] = 'explicit'): CalculationFact {
  return { value, provenance, sourceRefs: ['test:src'] };
}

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

describe('definition-cache & binding-readers standalone units', () => {
  it('memoizes definition keys and empty-pointer origins via WeakMap singletons', () => {
    const ref: DefinitionRef = { namespace: 'builtin', id: 'attribute.atk' };
    const def = { identity: ref, sources: ['test'] };

    expect(fastDefinitionKey(ref)).toBe(fastDefinitionKey(ref));
    expect(fastDefinitionPartKey(ref)).toBe(part(fastDefinitionKey(ref)));
    expect(originOf(def)).toBe(originOf(def));
    expect(originOf(def, '/sub')).not.toBe(originOf(def));
    expect(own({ a: 1 }, 'toString')).toBeUndefined();
    expect(firstOwn({ a: 1 }, { a: 2, b: 3 }, 'a')).toBe(1);
    expect(firstOwn({ a: 1 }, { b: 3 }, 'b')).toBe(3);
  });

  it('builds collision-safe subject/state keys and resolves explicit, interval, and scoped facts', () => {
    const actorSubj = { kind: 'actor' as const, id: 'a1' };
    const events = new Map<string, CombatContext['events'][number]>([
      ['e1', { id: 'e1', timeMs: 1000, order: 0, actorId: 'a1', skillId: null, subjectFacts: [] } as unknown as CombatContext['events'][number]],
      ['e2', { id: 'e2', timeMs: 2500, order: 1, actorId: 'a1', skillId: null, subjectFacts: [] } as unknown as CombatContext['events'][number]],
    ]);
    const intervals = new Map<string, CombatContext['factIntervals']>([
      [subjectKey(actorSubj, 'shielded'), [
        { id: 'i1', subject: actorSubj, startMs: 500, endMs: 1500, facts: { shielded: makeFact({ kind: 'boolean', value: true }, 'explicit') } },
        { id: 'i2', subject: actorSubj, startMs: 2000, endMs: 3000, facts: { shielded: makeFact({ kind: 'boolean', value: false }, 'preset') } },
      ]],
    ]);
    const overrides = new Map<string, CalculationFact>([
      [subjectKey(actorSubj, 'custom'), makeFact({ kind: 'quantity', unit: 'count', value: 3 })],
    ]);
    const stateFrames = new Map<string, CalculationFact>([
      [stateFrameKey(actorSubj, 'stacks', 'e1', 'before'), makeFact({ kind: 'quantity', unit: 'count', value: 2 }, 'derived')],
    ]);
    const store: FactLookupStore = {
      events,
      intervals,
      overrides,
      stateFrames,
      initialEventId: 'e1',
      subjects: {
        team: { inputs: {}, facts: {}, actorFacts: {} },
        actors: new Map([['a1', { id: 'a1', inputs: {}, facts: { fallback: makeFact({ kind: 'boolean', value: true }, 'preset') } } as unknown as CombatContext['actors'][number]]]),
        targets: new Map([['t1', {
          id: 't1',
          inputs: {},
          facts: {},
          inputIntervals: [{ startMs: 900, endMs: 1200, inputs: { res: makeFact({ kind: 'quantity', unit: 'scalar', value: 0.1 }) } }],
        } as unknown as CombatContext['targets'][number]]]),
      },
    };

    const f1 = makeBaseFrame('e1');
    const f2 = makeBaseFrame('e2');
    expect(readExplicitFact(store, actorSubj, 'custom', f1)?.value).toEqual({ kind: 'quantity', unit: 'count', value: 3 });
    expect(readExplicitFact(store, actorSubj, 'custom', f2)).toBeUndefined();
    expect(readIntervalStateFact(store, actorSubj, 'shielded', f1)?.value).toEqual({ kind: 'boolean', value: true });
    expect(readIntervalStateFact(store, actorSubj, 'shielded', f2)).toBeUndefined();
    expect(readScopedFact(store, actorSubj, 'stacks', f1)?.value).toEqual({ kind: 'quantity', unit: 'count', value: 2 });
    expect(readScopedFact(store, actorSubj, 'fallback', f1)?.value).toEqual({ kind: 'boolean', value: true });
    expect(readScopedFact(store, actorSubj, 'fallback', { ...f1, ignorePresets: true })).toBeUndefined();
    expect(readTargetInputAt(events, store.subjects.targets.get('t1')!, 'res', f1)?.value).toEqual({ kind: 'quantity', unit: 'scalar', value: 0.1 });
    expect(readTargetInputAt(events, store.subjects.targets.get('t1')!, 'res', f2)).toBeUndefined();
  });

  it('evaluates team element counts, honest unknown regions, and multiple on-field detection', () => {
    const actorsList = [
      { id: 'a1', identity: { element: 'pyro', region: 'mondstadt', sourceRefs: ['s1'] } },
      { id: 'a2', identity: { element: 'pyro', region: 'liyue', sourceRefs: ['s2'] } },
      { id: 'a3', identity: { element: 'hydro', region: undefined, sourceRefs: ['s3'] } },
    ] as unknown as CombatContext['actors'];
    const context = { actors: actorsList } as CombatContext;
    const actors = new Map(actorsList.map(a => [a.id, a]));
    const session = new CalculationSession({ namespace: 'builtin', id: 'test.formula' }, false);
    const origin = { definition: { identity: { namespace: 'builtin', id: 'test.formula' }, sources: [] }, pointer: '' };
    const missing = (_o: typeof origin, key: string) => session.missing(origin, key, { kind: 'enum', values: ['other'] }, 'team-composition', '/context');

    const pyroCount = readTeamCountOrRegion(
      { context, actors, session, missing },
      { kind: 'team-count', elements: ['pyro'], match: 'include', excludeOwner: false },
      makeBaseFrame('e1'),
      origin,
      false,
    );
    expect(pyroCount.state).toBe('known');
    expect(pyroCount.state === 'known' && pyroCount.value).toEqual({ kind: 'quantity', unit: 'count', value: 2 });

    const regionUnknown = readTeamCountOrRegion(
      { context, actors, session, missing },
      { kind: 'team-region', region: 'mondstadt', match: 'exclude', excludeOwner: true },
      makeBaseFrame('e1'),
      origin,
      false,
    );
    expect(regionUnknown.state).toBe('unknown');

    expect(hasMultipleOnField(
      { scopedFact: subject => (subject.kind === 'actor' && (subject.id === 'a1' || subject.id === 'a2') ? makeFact({ kind: 'boolean', value: true }) : undefined) },
      context,
      makeBaseFrame('e1'),
    )).toBe(true);
    expect(hasMultipleOnField(
      { scopedFact: subject => (subject.kind === 'actor' && subject.id === 'a1' ? makeFact({ kind: 'boolean', value: true }) : undefined) },
      context,
      makeBaseFrame('e1'),
    )).toBe(false);
  });
});
