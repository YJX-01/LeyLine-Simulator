import type { projectBuffContext } from '@leyline/engine';
import type { Build, CalculationFact, DefinitionRef, FactSubject } from '@leyline/schema';
import type { CalculatorFactField, CalculatorFactSetting, hpChoice } from '../conditions';

export interface CalculatorBuff {
  id: string;
  ownerId: string;
  effect: DefinitionRef;
  source: string;
  name: string;
  alias?: string;
  code?: string;
  intro?: string;
  relevant?: boolean;
  description: string;
  note?: string;
  target: string;
  modifiers: { id: string; target: string }[];
  icon: { kind: 'characters' | 'weapons' | 'artifacts' | 'skills' | 'constellations'; id: string };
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
  derivedFacts?: Record<string, CalculationFact>;
  fields: CalculatorFactField[];
  stacks?: { key: string; max: number; subject?: FactSubject };
  hp?: ReturnType<typeof hpChoice>;
  disabled: boolean;
  triggerSkill?: string;
  confirmTrigger?: boolean;
  unknownExpiry?: boolean;
  triggerTime?: number;
  capturedStats?: { recordId: string; attributes: string[] };
  counterFacts?: string[];
  timing?: { durationMs: number; maxLayers: number; source?: string; remainingMs?: number };
}

export type BuffEntity = Build['character'] | NonNullable<Build['weapon']> | Build['sets'][number];

export type BuffFactSource = Pick<CalculatorBuff, 'ownerId' | 'derivedFacts' | 'derivedTeamFacts'>;

export type BuffSelection = Pick<
  CalculatorBuff,
  | 'id'
  | 'disabled'
  | 'triggerSkill'
  | 'confirmTrigger'
  | 'explicit'
  | 'checked'
  | 'requirements'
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
