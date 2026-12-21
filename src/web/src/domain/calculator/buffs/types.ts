import type { projectBuffContext } from '@leyline/engine';
import type { Build, CalculationFact, DefinitionRef, FactSubject, Value } from '@leyline/schema';
import type { CalculatorFactField, CalculatorFactSetting, hpChoice } from '../hits';

export interface BuffAutoScale {
  kind: 'linear' | 'capped' | 'product';
  statKey: 'attack' | 'whiteAttack' | 'hp' | 'whiteHp' | 'defense' | 'whiteDefense' | 'elementalMastery' | 'energyRecharge';
  statLabel: string;
  offset?: number;
  threshold?: number;
  per?: number;
  rate: number;
  cap?: number;
  outputUnit: string;
  isMultiplier: boolean;
  formulaHint?: string;
  conditionalRate?: {
    factKey: string;
    relation: 'lt' | 'lte' | 'gt' | 'gte' | 'eq';
    threshold: number;
    extraRate: number;
  };
}

export type BuffRecipientScope = 'owner' | 'team' | 'on-field' | 'target' | 'specific';

export interface BuffEffectPart {
  target: string;
  scope: BuffRecipientScope;
  text: string;
  kind?: 'resistance' | 'elementBonus' | 'statProduct' | 'linearCount' | 'constant' | 'other';
  element?: string;
  unit?: string;
  numericValue?: number;
  basisKey?: string;
  rateValue?: number;
  maxCount?: number;
  capValue?: number;
  autoScale?: BuffAutoScale;
}

export interface BuffModifierSpec {
  id: string;
  target: string;
  requirements: CalculatorFactSetting[];
  part: BuffEffectPart;
}

export interface CalculatorBuffEvaluationEntry {
  id: string;
  ownerId: string;
  effect: DefinitionRef;
  relevant?: boolean;
  inherent?: boolean;
  target: string;
  modifiers: { id: string; target: string }[];
  priority?: number;
  stacking?: { group: string; retain: string; maxStacks: number };
  nonDamageWhenUnused?: boolean;
  checked: boolean;
  explicit: boolean;
  toggleFact?: string;
  toggleSubject?: FactSubject;
  guaranteedTrigger?: boolean;
  hasPredicateFact?: boolean;
  hasValueFact?: boolean;
  hitSatisfied?: boolean;
  teammate?: boolean;
  derivedTeamFacts?: Record<string, CalculationFact>;
  requirements: CalculatorFactSetting[];
  optionalRequirements?: CalculatorFactSetting[];
  anyRequirements?: CalculatorFactSetting[][][];
  derivedFacts?: Record<string, CalculationFact>;
  intervalFacts?: Record<string, Value>;
  fields: CalculatorFactField[];
  fieldMaxes?: Record<string, number>;
  stacks?: { key: string; max: number; subject?: FactSubject; allowZero?: boolean; defaultValue?: number };
  hp?: ReturnType<typeof hpChoice>;
  disabled: boolean;
  triggerSkill?: string;
  confirmTrigger?: boolean;
  unknownExpiry?: boolean;
  triggerTime?: number;
  capturedStats?: { recordId: string; attributes: string[] };
  timing?: { durationMs: number; maxLayers: number; source?: string; remainingMs?: number };
}

export interface CalculatorBuff extends CalculatorBuffEvaluationEntry {
  source: string;
  name: string;
  alias?: string;
  code?: string;
  intro?: string;
  category?: 'character' | 'weapon' | 'artifact' | 'resonance' | 'gleam' | 'scene';
  originTag?: string;
  recipientScope?: BuffRecipientScope;
  autoNote?: string;
  description: string;
  note?: string;
  modifierSpecs?: BuffModifierSpec[];
  effectParts?: BuffEffectPart[];
  icon: { kind: 'characters' | 'weapons' | 'artifacts' | 'skills' | 'constellations' | 'elements' | 'buffs'; id: string };
}

export type BuffEntity = Build['character'] | NonNullable<Build['weapon']> | Build['sets'][number];

export type BuffFactSource = Pick<CalculatorBuffEvaluationEntry, 'ownerId' | 'derivedFacts' | 'derivedTeamFacts' | 'intervalFacts'>;

export type BuffSelection = Pick<
  CalculatorBuffEvaluationEntry,
  | 'id'
  | 'disabled'
  | 'triggerSkill'
  | 'confirmTrigger'
  | 'explicit'
  | 'checked'
  | 'requirements'
  | 'anyRequirements'
  | 'stacks'
  | 'hp'
  | 'toggleFact'
  | 'toggleSubject'
  | 'guaranteedTrigger'
  | 'hasPredicateFact'
  | 'hasValueFact'
  | 'hitSatisfied'
  | 'teammate'
> & BuffFactSource;

export type RuntimeBuffContext = NonNullable<ReturnType<typeof projectBuffContext>>;
export type RuntimeEffectInstance = RuntimeBuffContext['instances'] extends Map<string, (infer V)[]> ? V : never;
