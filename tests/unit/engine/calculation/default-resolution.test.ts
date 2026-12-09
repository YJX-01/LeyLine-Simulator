import { describe, expect, it } from 'vitest';
import {
  DEFAULT_COMBAT_BASELINE,
  type BoundFormula,
  type CalculationBundle,
  type CombatActor,
  type CombatContext,
  type CombatFrame,
  type DefinitionRef,
  type EffectDefinition,
  type Project,
  type Value,
} from '@leyline/schema';
import { readCalculationLibrary } from '../../../helpers/read-calculation-library';
import { compileCalculation } from '../../../../src/engine/src/calculation/core/compile';
import {
  evaluateBoundFormula,
  evaluateCombatBindings,
  prepareBoundEvaluator,
} from '../../../../src/engine/src/calculation/runtime/context';
import {
  collectConfirmedPredicateDefaults,
  safeFactFallback,
} from '../../../../src/engine/src/calculation/runtime/default-resolution';
import { compareContribution, type Contribution } from '../../../../src/engine/src/calculation/runtime/contribution-merge';
import {
  evaluateRuntimeHit,
  prepareProjectRuntime,
  readRuntimePanel,
} from '../../../../src/engine/src/calculation/project/project';
import {
  buildActionWarningsFromCombatChanges,
  resolveCombatChanges,
} from '../../../../src/engine/src/calculation/project/combat-changes';

const ref = (id: string): DefinitionRef => ({ namespace: 'builtin', id });
const quantity = (unit: Extract<Value, { kind: 'quantity' }>['unit'], value: number): Value => ({ kind: 'quantity', unit, value });
const fact = (value: Value | null) => ({ value, provenance: 'explicit' as const, sourceRefs: [] });

function makeEffect(id: string, priority: number): EffectDefinition {
  return {
    identity: ref(id),
    sources: [],
    activation: {},
    target: { kind: 'attribute', attribute: ref('attribute.attack') },
    value: { kind: 'constant', value: quantity('attack', 100) },
    trigger: { kind: 'permanent' },
    lifetime: { kind: 'permanent' },
    application: 'always',
    appliesTo: {},
    recipient: { role: 'owner' },
    stacking: { group: id, scope: 'owner', policy: 'add', maxStacks: 1, retain: 'latest' },
    priority,
  };
}

describe('calculation runtime default-resolution and contribution-merge', () => {
  it('computes safeFactFallback across boolean, enum, baseline-one, and bounded quantity types', () => {
    expect(safeFactFallback('flag', { kind: 'boolean' })).toEqual({ kind: 'boolean', value: false });
    expect(safeFactFallback('mode', { kind: 'enum', values: ['active', '未触发'] })).toEqual({ kind: 'enum', value: '未触发' });
    expect(safeFactFallback('mode', { kind: 'enum', values: ['a', 'b'] })).toEqual({ kind: 'enum', value: 'a' });
    expect(safeFactFallback('hpRatio', { kind: 'quantity', unit: 'scalar' })).toEqual({ kind: 'quantity', unit: 'scalar', value: 1 });
    expect(safeFactFallback('stacks', { kind: 'quantity', unit: 'count' }, { min: 0.2 })).toEqual({ kind: 'quantity', unit: 'count', value: 1 });
    expect(safeFactFallback('hpRatio', { kind: 'quantity', unit: 'scalar' }, { max: 0.5 })).toEqual({ kind: 'quantity', unit: 'scalar', value: 0.5 });
  });

  it('collects confirmed predicate defaults and excludes onField, derived team facts, and conflicts', () => {
    const target = new Map<string, Value>();
    const conflicts = new Set<string>();
    const lookup = (r: DefinitionRef) => r.id === 'neg-group' ? { id: 'condition-group' as const, revision: '1' as const, operator: 'all' as const, terms: 4, negate: true } : undefined;
    collectConfirmedPredicateDefaults(
      {
        kind: 'formula',
        formula: ref('neg-group'),
        output: 'active',
        inputs: {
          a: { kind: 'fact', key: 'stance', scope: 'owner', type: { kind: 'boolean' } },
          b: { kind: 'fact', key: 'onField', scope: 'owner', type: { kind: 'boolean' } },
          c: { kind: 'fact', key: 'fullMoonsign', scope: 'team', type: { kind: 'boolean' } },
          d: { kind: 'fact', key: 'castFlag', scope: 'owner', at: 'source-event', type: { kind: 'boolean' } },
        },
      },
      lookup,
      true,
      target,
      conflicts,
    );
    expect(target.get('stance')).toEqual({ kind: 'boolean', value: false });
    expect(target.get('source:castFlag')).toEqual({ kind: 'boolean', value: false });
    expect(target.has('onField')).toBe(false);
    expect(target.has('fullMoonsign')).toBe(false);
    expect(conflicts.size).toBe(0);

    collectConfirmedPredicateDefaults(
      { kind: 'fact', key: 'stance', scope: 'owner', type: { kind: 'boolean' } },
      lookup,
      true,
      target,
      conflicts,
    );
    expect(conflicts.has('stance')).toBe(true);
  });

  it('orders contributions deterministically by priority, recency, and instance id', () => {
    const owner = { id: 'a', inputs: {}, facts: {}, actorFacts: {}, ascension: 6, constellation: 0, refinement: 1, setCounts: {}, effects: [], talents: [] } as CombatActor;
    const knownVal = { state: 'known' as const, value: quantity('attack', 10), traceId: '' };
    const high: Contribution = {
      instance: { id: 'high', owner, definition: makeEffect('e1', 2), source: null, triggerKnown: true },
      value: knownVal,
    };
    const later: Contribution = {
      instance: {
        id: 'later',
        owner,
        definition: makeEffect('e2', 1),
        source: { id: 'ev2', kind: 'action', actorId: 'a', targetIds: [], timeMs: 200, order: 0, sourceEventIds: [], facts: {} },
        triggerKnown: true,
      },
      value: knownVal,
    };
    const earlier: Contribution = {
      instance: {
        id: 'earlier',
        owner,
        definition: makeEffect('e3', 1),
        source: { id: 'ev1', kind: 'action', actorId: 'a', targetIds: [], timeMs: 100, order: 0, sourceEventIds: [], facts: {} },
        triggerKnown: true,
      },
      value: knownVal,
    };
    const untimed: Contribution = {
      instance: { id: 'untimed', owner, definition: makeEffect('e4', 1), source: null, triggerKnown: true },
      value: knownVal,
    };
    const ordered = [untimed, earlier, high, later].sort(compareContribution).map(item => item.instance.id);
    expect(ordered).toEqual(['high', 'later', 'earlier', 'untimed']);
  });

  it('evaluates bound formulas, bindings, and prepared evaluators with defaultResolution assumptions', () => {
    const bundle: CalculationBundle = readCalculationLibrary();
    const compiled = compileCalculation(bundle);
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;

    const actor: CombatActor = {
      id: 'hero',
      inputs: {
        whiteAttack: fact(quantity('attack', 1000)),
        attackPercent: fact(quantity('scalar', 0.5)),
        flatAttack: fact(quantity('attack', 100)),
      },
      facts: {},
      actorFacts: {},
      ascension: 6,
      constellation: 0,
      refinement: 1,
      setCounts: {},
      effects: [],
      talents: [],
    };
    const context: CombatContext = {
      defaultResolution: true,
      actors: [actor],
      targets: [{ id: 'target', inputs: {}, facts: {} }],
      team: { inputs: {}, facts: {}, actorFacts: {} },
      sources: [],
      factIntervals: [],
      events: [{ id: 'hit-1', kind: 'hit', actorId: 'hero', targetIds: ['target'], timeMs: 0, order: 0, sourceEventIds: [], facts: {} }],
    };
    const frame: CombatFrame = {
      ownerId: 'hero',
      recipientId: 'hero',
      contributorId: null,
      targetId: 'target',
      eventId: 'hit-1',
      sourceEventId: null,
      phase: 'before',
      facts: {},
      actorFacts: {},
      hit: { skillId: 'hero.normal', hitId: 'hero.normal.param1', category: 'normal', element: 'physical', family: 'ordinary', origin: 'talent', reactionId: null },
      captures: {},
      applications: [],
      factOverrides: [],
    };
    const invocation: BoundFormula = {
      formula: ref('attack-damage-base'),
      bindings: {
        attribute: { kind: 'attribute', actor: { role: 'owner' }, key: ref('attribute.attack'), at: { kind: 'current', phase: 'before' } },
        ratio: { kind: 'constant', value: quantity('scalar', 2) },
      },
      output: 'base',
      captures: [],
      predicate: { kind: 'fact', key: 'unrecordedGate', scope: 'owner', type: { kind: 'boolean' } },
    };

    const evaluated = evaluateBoundFormula(compiled.program, context, invocation, frame);
    expect(evaluated.execution, JSON.stringify(evaluated.diagnostics)).toBe('complete');
    expect(evaluated.outputs.base.state).toBe('known');
    if (evaluated.outputs.base.state === 'known' && evaluated.outputs.base.value.kind === 'quantity') {
      expect(evaluated.outputs.base.value.value).toBeCloseTo(3200, 8);
    }
    expect(evaluated.assumptions?.some(item => item.category === 'hit-premise' && item.key === 'predicate')).toBe(true);

    const read = evaluateCombatBindings(compiled.program, context, {
      atk: { kind: 'attribute', actor: { role: 'owner' }, key: ref('attribute.attack'), at: { kind: 'current', phase: 'before' } },
    }, frame);
    expect(read.execution).toBe('complete');
    expect(read.outputs.atk.state).toBe('known');
    if (read.outputs.atk.state === 'known' && read.outputs.atk.value.kind === 'quantity') {
      expect(read.outputs.atk.value.value).toBeCloseTo(1600, 8);
    }

    const prepared = prepareBoundEvaluator(compiled.program, context, invocation, frame);
    expect(prepared).not.toBeNull();
    const fastFormula = prepared!.evaluateFormula();
    expect(fastFormula.state).toBe('known');
    if (fastFormula.state === 'known' && fastFormula.value.kind === 'quantity') {
      expect(fastFormula.value.value).toBeCloseTo(3200, 8);
    }
    const fastAttr = prepared!.evaluateAttribute(ref('attribute.attack'), 'hero');
    expect(fastAttr.state).toBe('known');
    if (fastAttr.state === 'known' && fastAttr.value.kind === 'quantity') {
      expect(fastAttr.value.value).toBeCloseTo(1600, 8);
    }
  });

  it('keeps project runtime preparation, panel/hit evaluation, and combat-changes warnings intact', () => {
    const project: Project = {
      schemaVersion: '0.5.0',
      rulesVersion: 'timeline-v1',
      id: 'p1',
      name: 'p1',
      revision: '1',
      definitions: [],
      conditions: {},
      objective: {},
      combatBaseline: { ...DEFAULT_COMBAT_BASELINE },
      candidate: {
        id: 'c1',
        actors: [{ id: 'a1', character: 'kaeya', weapon: 'dullblade', inputs: {} }],
      },
      timeline: [{ id: 'ev1', actor: 'a1', kind: 'action', definition: 'kaeya.skill', skillId: 'kaeya.skill', timeMs: 0, order: 0 }],
    };
    const prepared = prepareProjectRuntime(project);
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    const panel = readRuntimePanel(prepared.runtime, 'a1', project.timeline[0]);
    expect(panel.status).toBe('partial');
    const hit = evaluateRuntimeHit(prepared.runtime, 'a1', project.timeline[0]);
    expect(hit.status).toBe('partial');
    const changes = resolveCombatChanges(project, prepared.runtime);
    expect(changes).toEqual([]);
    const warnings = buildActionWarningsFromCombatChanges(project, [
      { source: 'ev1', actor: 'a1', effect: 'kaeya.skill', timeMs: 0, kind: 'skill-charge', status: 'excluded', feasibilityWarning: 'cooldown', cooldownAfterMs: 1500 },
    ]);
    expect(warnings.get('ev1')).toEqual([{ kind: 'cooldown', message: 'kaeya.skill 冷却中（剩余 1500ms）', remainingMs: 1500 }]);
  });
});
