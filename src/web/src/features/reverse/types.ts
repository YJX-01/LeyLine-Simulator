import type {
  ReverseCritFilter,
  ReverseDamageGroupFilter,
  ReverseInfusionFilter,
  ReverseLockedHit,
  ReverseOrdinaryReaction,
  ReverseSearchProgress,
} from '@leyline/engine';
import type {
  DamageCalculatorDocument,
  DamageResult,
  Element,
  Project,
  Value,
} from '@leyline/schema';
import type { CalculatorBuff, CalculatorHitChoice, CardTone } from '../../domain/calculator';

/** Three-state lock applied by the user to a buff card before reverse searching. */
export type ReverseBuffLockState = 'unknown' | 'on' | 'off';

/** Per-card buff constraint provided by the user. */
export interface ReverseBuffConstraint {
  cardKey: string;
  state: ReverseBuffLockState;
  activeTierId?: string;
  factOverrides?: Record<string, Value>;
}

/** Core filter options controlling reverse damage inference (<= 8 fields). */
export interface ReverseDamageOptions {
  targetDamage: number;
  critFilter: ReverseCritFilter;
  includeStandaloneReactions: boolean;
  damageGroups?: readonly ReverseDamageGroupFilter[];
  reactions?: readonly ReverseOrdinaryReaction[];
  elements?: readonly Element[];
  buffConstraints: Readonly<Record<string, ReverseBuffConstraint>>;
  enableBinarySearchStacks: boolean;
}

/** Input payload for running reverse damage search. */
export interface ReverseDamageInput {
  project: Project;
  actorId: string;
  team?: { id: string; name: string };
  options: ReverseDamageOptions;
  lockedHit?: ReverseLockedHit;
  infusion?: ReverseInfusionFilter;
  maxResults?: number;
  maxEvaluations?: number;
}

/** Concise active buff summary attached to a reverse damage match. */
export interface ReverseActiveBuffSummary {
  cardKey: string;
  title: string;
  source: string;
  originTag?: string;
  icon: CalculatorBuff['icon'];
  tone: CardTone;
  valueText: string;
  tierLabel?: string;
  stackSummary?: string;
  lockedOn: boolean;
  inherent: boolean;
}

/** Single matched hit + buff combination produced by reverse damage search. */
export interface ReverseDamageMatch {
  id: string;
  hitChoice?: CalculatorHitChoice;
  label: string;
  element: Element;
  crit: 'critical' | 'noncritical';
  reaction: ReverseOrdinaryReaction;
  infusionLabel?: string;
  hitInputSummary?: string;
  predictedDamage: number;
  absDelta: number;
  activeBuffs: ReverseActiveBuffSummary[];
  real: DamageResult;
  buffs: CalculatorBuff[];
  document: DamageCalculatorDocument;
}

/** Final result returned by the reverse damage solver. */
export interface ReverseDamageResult {
  status: 'completed' | 'budget-reached' | 'aborted';
  matches: ReverseDamageMatch[];
  stats: {
    candidateHits: number;
    survivingHits: number;
    evaluated: number;
    pruned: number;
    elapsedMs: number;
    truncated: boolean;
  };
  message?: string;
}

export type ReverseWorkerRequest = {
  taskId: number;
  kind: 'reverse';
  input: ReverseDamageInput;
};

export type ReverseWorkerResponse =
  | { taskId: number; kind: 'reverse-progress'; progress: ReverseSearchProgress }
  | { taskId: number; kind: 'reverse-result'; result?: ReverseDamageResult; error?: string };
