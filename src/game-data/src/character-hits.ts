import { expression, type BuffExpression, type FactDeclarations } from '@leyline/schema/buffs';
import { hitBindings, ordinaryHitInvocation } from '@leyline/schema/hit-bindings';
import type {
  BoundFormula,
  CalculationBinding,
  CalculationCaptureSlot,
  DefinitionRef,
  Element,
} from '@leyline/schema';

type FormulaBinding = Extract<CalculationBinding, { kind: 'formula' }>;

export type HitScalingTerm = {
  stat: string;
  parameter?: string;
  skill?: string;
  ratio?: number;
  count?: string;
  countUnit?: 'count' | 'scalar';
  formula?: string;
};

export type NamedHitBase = {
  template: string;
  inputs: Record<string, BuffExpression>;
  output?: string;
};

export type HitAssemblyInput = {
  id: string;
  element: Element;
  origin?: 'talent' | 'triggered';
  reactions?: false;
  coordinated?: { dealer: 'on-field'; readyFact: string; cooldownMs: number; window?: { duration: string; charges: string } };
  snapshot?: { sourceSkillId: string; attributes: readonly string[] };
  base: readonly HitScalingTerm[] | NamedHitBase;
};

export type HitAssemblyBranch = {
  family: string;
  condition?: CalculationBinding;
};

/** Assemble the common damage inputs once per requested hit. */
const ref = (id: string): DefinitionRef => ({ namespace: 'builtin', id });
const owner = { role: 'owner' } as const;
const current = { kind: 'current', phase: 'same' } as const;
const scalar = { kind: 'quantity', unit: 'scalar' } as const;
const formula = (id: string, inputs: Record<string, CalculationBinding>, output = 'value'): FormulaBinding => (
  { kind: 'formula', formula: ref(id), inputs, output }
);

export function assembleHit<THit extends HitAssemblyInput>(
  hit: THit,
  skillId: string | undefined,
  branches: readonly HitAssemblyBranch[],
  facts: FactDeclarations = {},
): Omit<THit, 'base' | 'origin'> & {
  base: BoundFormula;
  origin: 'talent' | 'triggered';
  damage: Record<string, BoundFormula>;
} {
  const { base: scaling, origin, ...fields } = hit;
  const captured = hit.snapshot?.attributes ?? [];
  const attribute = (stat: string): CalculationBinding => ({
    kind: 'attribute',
    actor: owner,
    key: ref('attribute.' + stat),
    at: captured.includes(stat) ? { kind: 'capture', slot: 'panel' } : current,
  });
  const captures: CalculationCaptureSlot[] = hit.snapshot
    ? [{
      id: 'panel',
      sourceSkillId: hit.snapshot.sourceSkillId,
      attributes: captured.map(stat => ref('attribute.' + stat)),
      allowedPhases: ['before', 'after'],
    }]
    : [];
  const invocation = (binding: FormulaBinding, predicate?: CalculationBinding): BoundFormula => ({
    formula: binding.formula,
    bindings: binding.inputs,
    output: binding.output,
    captures,
    ...(predicate ? { predicate } : {}),
  });

  if (Array.isArray(scaling) && (scaling.length < 1 || scaling.length > 128)) {
    throw new Error(hit.id + ': unsupported scaling terms');
  }
  const terms: FormulaBinding[] = (Array.isArray(scaling) ? scaling : []).map(term => {
    if ((term.parameter !== undefined) === (term.ratio !== undefined)) {
      throw new Error(hit.id + ': specify one multiplier');
    }
    const ratio: CalculationBinding = term.parameter !== undefined
      ? {
        kind: 'talent-parameter',
        actor: hit.coordinated ? { role: 'contributor' } : owner,
        skillId: term.skill ?? skillId ?? '',
        parameterId: term.parameter,
        type: scalar,
      }
      : { kind: 'constant', value: { ...scalar, value: term.ratio! } };
    const inputs: Record<string, CalculationBinding> = { attribute: attribute(term.stat), ratio };
    if (term.count) {
      inputs.count = { kind: 'fact', scope: 'query', key: term.count, type: { kind: 'quantity', unit: term.countUnit ?? 'count' } };
    }
    return formula(term.formula ?? term.stat + (term.count ? '-counted' : '') + '-damage-base', inputs, 'base');
  });

  // Each library sum has at most nine input ports. Group longer ordered bases without dropping terms.
  function sum(values: readonly FormulaBinding[]): FormulaBinding {
    if (values.length === 1) return values[0];
    if (values.length <= 9) {
      return formula(
        'damage-sum-' + values.length,
        Object.fromEntries(values.map((value, index) => ['term' + index, value])),
        'base',
      );
    }
    const groups: FormulaBinding[] = [];
    for (let i = 0; i < values.length; i += 9) groups.push(sum(values.slice(i, i + 9)));
    return sum(groups);
  }

  function captureExpression(value: CalculationBinding): CalculationBinding {
    if (value.kind === 'attribute' && value.actor.role === 'owner' && value.at.kind === 'current'
      && value.key.namespace === 'builtin' && value.key.id.startsWith('attribute.')
      && captured.includes(value.key.id.slice('attribute.'.length))) {
      return { ...value, at: { kind: 'capture', slot: 'panel' } };
    }
    if (value.kind === 'formula') {
      return {
        ...value,
        inputs: Object.fromEntries(Object.entries(value.inputs).map(([key, entry]) => [key, captureExpression(entry)])),
      };
    }
    return value;
  }

  const baseBinding = Array.isArray(scaling)
    ? sum(terms)
    : captureExpression(
      expression({ call: (scaling as NamedHitBase).template, inputs: (scaling as NamedHitBase).inputs, output: (scaling as NamedHitBase).output }, facts),
    ) as FormulaBinding;
  const base = invocation(baseBinding);

  function assembleOutput(output: HitAssemblyBranch): BoundFormula {
    const { condition } = output;
    const hitData = { ...hit, base };
    if (output.family === 'ordinary') return ordinaryHitInvocation(hitData, condition, true);
    const { attr, critFactor, resistanceFactor, skillBase } = hitBindings(hitData);
    if (output.family === 'resistance-only') {
      return invocation(formula('product.damage', { basis: skillBase, rate: resistanceFactor }), condition);
    }
    const stellar = output.family === 'stellar-swirl' || output.family === 'stellar-conduct';
    const special = (stat: string): CalculationBinding => attr('reaction.' + (stellar ? output.family : 'lunar') + '.' + stat);
    const inputs: Record<string, CalculationBinding> = {
      scaledBase: skillBase,
      em: attribute('elementalMastery'),
      reactionBaseBonus: special('baseBonus'),
      reactionBonus: special('damageBonus'),
      flatBaseBonus: special('flatBaseBonus'),
      critFactor,
      resistanceFactor,
    };
    let result: FormulaBinding;
    if (stellar) {
      result = formula(output.family + '-direct', {
        ...inputs,
        scaledBase: formula('product.damage', { basis: skillBase, rate: special('baseMultiplier') }),
        ...(output.family === 'stellar-conduct'
          ? {
            baseMultiplier: attr('baseMultiplier'),
            reactionCoefficient: formula('stellar.attach-coefficient', {
              count: { kind: 'fact', key: 'stellarAttachments', scope: 'query', type: { kind: 'quantity', unit: 'count' } },
            }),
          }
          : {}),
        elevationFactor: formula('stellar-elevation-factor', { input: special('elevation') }),
      });
    } else {
      result = formula(output.family + '-direct', {
        ...inputs,
        baseDamageBonus: special('baseDamageBonus'),
        elevationFactor: formula('lunar-elevation-factor', { input: special('elevation') }),
      });
    }
    return invocation(result, condition);
  }

  return {
    ...fields,
    base,
    origin: origin ?? 'talent',
    damage: Object.fromEntries(branches.map(branch => [branch.family, assembleOutput(branch)])),
  };
}
