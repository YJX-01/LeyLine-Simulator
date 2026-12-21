import type {
  CombatFrame,
  DamageRequest,
  DefinitionRef,
  EffectDefinition,
  FactSubject,
  Project,
  Value,
} from '@leyline/schema';
import type {
  CalculatorFactField,
  CalculatorFactSetting,
  NumericRelation,
} from '../../calculation/project/condition-presets';

export interface ReverseBuffChoice {
  id: string;
  ownerId: string;
  effect: DefinitionRef;
  explicit: boolean;
  triggerKind?: 'skill' | 'confirm' | 'guaranteed';
  durationMs?: number;
  toggleKey?: string;
  toggleSubject?: FactSubject;
  requirements: readonly CalculatorFactSetting[];
  anyRequirements?: readonly (readonly (readonly CalculatorFactSetting[])[])[];
  fields: readonly CalculatorFactField[];
  stacks?: {
    key: string;
    max: number;
    subject?: FactSubject;
    allowZero?: boolean;
    defaultValue?: number;
  };
  fieldMaxes?: Readonly<Record<string, number>>;
  hp?: { relation: NumericRelation; threshold: number; subject?: FactSubject };
  checked: boolean;
}

export interface ReverseBuffAtom {
  key: string;
  primary: ReverseBuffChoice;
  items: readonly ReverseBuffChoice[];
  relevant: boolean;
  locked: boolean;
  tiers?: readonly {
    id: string;
    label: string;
    activeIds: readonly string[];
    inactiveIds: readonly string[];
    facts: readonly CalculatorFactSetting[];
  }[];
  defaultTierId?: string;
  ownerConstellation?: number;
  appliesTo?: EffectDefinition['appliesTo'];
}

export interface ReverseBuffAssignment {
  kind: 'off' | 'on' | 'tier' | 'stack' | 'branch';
  tierId?: string;
  tierLabel?: string;
  stackKey?: string;
  stackSubject?: FactSubject;
  stackUnit?: string;
  stackValue?: number;
  stackLabel?: string;
  branchId?: string;
  branchCardKeys?: readonly string[];
}

export interface ReverseBuffLock {
  cardKey: string;
  state: 'unknown' | 'on' | 'off';
  activeTierId?: string;
  factOverrides?: Readonly<Record<string, Value>>;
}

export interface ReverseScenarioInput {
  id: string;
  label: string;
  progressLabel: string;
  actorId: string;
  recordId: string;
  crit: 'critical' | 'noncritical';
  project: Project;
  damage: DamageRequest;
  hitFrame?: CombatFrame['hit'];
  teammateChoiceIds?: ReadonlySet<string>;
}

export interface ReverseSearchProgress {
  phase: 'preparing' | 'scanning-hits' | 'searching-buffs' | 'refining-matches' | 'completed';
  hitsTotal: number;
  hitsScanned: number;
  hitsPruned: number;
  stageDone: number;
  stageTotal: number;
  currentLabel?: string;
  evaluated: number;
  pruned: number;
  matchesFound: number;
  bestAbsDelta?: number;
  ratio: number;
}

export interface ReverseSearchMatch {
  sig: string;
  scenarioId: string;
  predictedDamage: number;
  absDelta: number;
  activeBuffCount: number;
  assignments: Map<string, ReverseBuffAssignment>;
  preparedProject: Project;
  damage: DamageRequest;
  lockedOnKeys: readonly string[];
  inherentKeys: readonly string[];
  unknownKeys: readonly string[];
  effectiveLocks: Readonly<Record<string, ReverseBuffLock>>;
}
