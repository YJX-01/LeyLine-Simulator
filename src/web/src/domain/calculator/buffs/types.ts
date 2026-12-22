import type { projectBuffContext } from '@leyline/engine';
import type { Build, CalculationFact, DefinitionRef, FactSubject, Value } from '@leyline/schema';
import type { CalculatorFactField, CalculatorFactSetting, hpChoice } from '../hits';

export type BuffRecipientScope = 'owner' | 'team' | 'on-field' | 'target' | 'specific';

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

export type BuffControlSpec = {
  fields: CalculatorFactField[];
  fieldMaxes?: Record<string, number>;
  toggleFact?: string;
  toggleSubject?: FactSubject;
  requirements: CalculatorFactSetting[];
  optionalRequirements?: CalculatorFactSetting[];
  anyRequirements?: CalculatorFactSetting[][][];
  stacks?: { key: string; max: number; subject?: FactSubject; allowZero?: boolean; defaultValue?: number };
  hp?: ReturnType<typeof hpChoice>;
};

export type BuffTriggerMeta = {
  skill?: string;
  confirm?: boolean;
  guaranteed?: boolean;
  timing?: { durationMs: number; maxLayers: number; source?: string; remainingMs?: number };
};

export type BuffRuntimeFacts = {
  derived?: Record<string, CalculationFact>;
  team?: Record<string, CalculationFact>;
  interval?: Record<string, Value>;
};

export interface CalculatorBuffEvaluationEntry {
  id: string;
  ownerId: string;
  effect: DefinitionRef;
  target: string;
  modifiers: { id: string; target: string }[];
  checked: boolean;
  explicit: boolean;
  disabled: boolean;
  relevant?: boolean;
  inherent?: boolean;
  exclusive?: { group: string; priority: number };
  trigger?: BuffTriggerMeta;
  facts?: BuffRuntimeFacts;
  controls: BuffControlSpec;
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

export type BuffFactSource = Pick<CalculatorBuffEvaluationEntry, 'ownerId' | 'facts'>;

export type BuffSelection = Pick<
  CalculatorBuffEvaluationEntry,
  'id' | 'ownerId' | 'disabled' | 'explicit' | 'checked' | 'trigger' | 'facts' | 'controls'
>;

export type RuntimeBuffContext = NonNullable<ReturnType<typeof projectBuffContext>>;
export type RuntimeEffectInstance = RuntimeBuffContext['instances'] extends Map<string, (infer V)[]> ? V : never;
