import { describe, expect, it } from 'vitest';
import type { CalculationBinding, CalculationBundle, DamageRequest, Value } from '@leyline/schema';
import { calculatorFactPreset, presetCalculatorHitInputs, selectionEnumFallback, type CalculatorFactField } from '../../../../src/web/src/domain/calculator/conditions';

it('presets Mavuika C4 to the minimum cast cost while allowing her pre-C4 buff to decay to zero', () => {
  const type = { kind: 'quantity', unit: 'scalar' } as const;
  expect(calculatorFactPreset({ key: 'mavuika.initialKiongoziSpirit', type }, 'owner').value).toBe(100);
  expect(calculatorFactPreset({ key: 'mavuika.remainingSpiritBonus', type }, 'owner').value).toBe(0);
});

it.each([
  { actor: 'mavuika', hit: 'burst.param1', key: 'fightingSpirit', unit: 'scalar', min: 100, max: 200, old: 50 },
  { actor: 'mualani', hit: 'skill.param1', key: 'biteTargets', unit: 'count', min: 1, max: 3, old: 0 },
] as const)('raises a stale $key preset to its minimum and preserves explicit values', ({ actor, hit, key, unit, min, max, old }) => {
  const input = { id: actor + '.' + key, type: { kind: 'quantity' as const, unit }, min, max, integer: unit === 'count' };
  for (const provenance of ['preset', 'explicit'] as const) {
    const prior = { value: { ...input.type, value: old }, provenance, sourceRefs: [] };
    const damage: DamageRequest = {
      hit: { definition: { group: 'characters', namespace: 'builtin', id: actor }, hitId: actor + '.' + hit },
      facts: [{ subject: { kind: 'event' }, values: { [input.id]: prior } }], crit: 'critical', reaction: 'none',
    };
    presetCalculatorHitInputs(damage, [input]);
    expect(damage.facts![0].values[input.id]).toMatchObject({ value: { value: provenance === 'preset' ? min : old }, provenance });
  }
});

const ref = (id: string) => ({ namespace: 'test', id });
const values = ['none', 'stellar-conduct', 'stellar-swirl'];
const type = { kind: 'enum', values } as const;
const subject = { kind: 'actor', id: 'actor' } as const;
const fact: CalculationBinding = { kind: 'fact', key: 'radiance', scope: 'owner', type };
const equality: CalculationBinding = { kind: 'formula', formula: ref('equals'), output: 'value', inputs: { mode: fact } };
const predicate: CalculationBinding = { kind: 'formula', formula: ref('not'), output: 'value', inputs: { term: equality } };
const bundle = { formulas: [
  { identity: ref('equals'), template: { id: 'enum-condition', revision: '1', input: 'mode', values, equals: 'none' } },
  { identity: ref('not'), template: { id: 'condition-group', revision: '1', operator: 'all', terms: 1, negate: true } },
  { identity: ref('both'), template: { id: 'condition-group', revision: '1', operator: 'all', terms: 2, negate: false } },
] } as CalculationBundle;
const enumValue = (value: string): Value => ({ kind: 'enum', value });
const field = (inherited?: Value): CalculatorFactField => ({ key: 'radiance', type, subject, inherited });
const facts = (value: string): DamageRequest['facts'] => [{ subject, values: {
  radiance: { value: enumValue(value), provenance: 'explicit', sourceRefs: [] },
} }];
const select = (binding: CalculationBinding, inherited?: Value, current?: string) =>
  selectionEnumFallback(binding, bundle, [field(inherited)], current ? facts(current) : undefined, 'actor');

describe('selectionEnumFallback', () => {
  it('uses an applicable inherited stellar swirl', () => {
    expect(select(predicate, enumValue('stellar-swirl'))).toEqual([{ key: 'radiance', subject, value: enumValue('stellar-swirl') }]);
  });

  it('replaces an excluded old none when selecting a new hit', () => {
    expect(select(predicate, undefined, 'none')).toEqual([{ key: 'radiance', subject, value: enumValue('stellar-conduct') }]);
  });

  it('does not treat a partial result from a compound predicate as a single exclusion', () => {
    const compound: CalculationBinding = { kind: 'formula', formula: ref('both'), output: 'value', inputs: {
      first: predicate, second: { kind: 'constant', value: { kind: 'boolean', value: true } },
    } };
    expect(select(compound)).toEqual([]);
  });
});
