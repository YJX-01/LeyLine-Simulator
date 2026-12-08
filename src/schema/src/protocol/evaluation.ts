import type { Project, Diagnostic } from '../project/project';
import type { QuantityUnit } from '../common/values';
import type { DamageResult } from './damage-result';
import type { CombatStateField } from '../project/combat-state';
import type { ActionKind } from '../content/actions';
import type { TimingMode, TimingSource } from '../project/timing';
type Definition = Project['definitions'][number];
export interface EffectInstance {
  id: string; owner: string; slot: string; definition: string; version: string; effect: string;
  action: string | null; startMs: number; endMs: number; possibleEndMs?: number; recipient: string; attribute: string;
  unit: QuantityUnit; disabled: boolean;
  modifiers?: { definition: string; attribute: string; unit: QuantityUnit }[];
  content?: { entity: string; rule: string };
  permanent?: true;
  unconfirmed?: true;
  requiresApplication?: true;
}
export interface AttributeRead {
  id: string; actor: string; key: string; unit: QuantityUnit; timeMs: number;
  phase: 'before' | 'after'; recordId: string; instanceId?: string; value: number | null; dependencies: string[];
}
export interface DamagePoint {
  id: string;
  value: number | null;
  formula: { definition: string; root: string | null; effects: { definition: string; effect: string; action: string | null }[] };
  sources: { path: string; definition: string; version: string; source: Definition['source'] }[];
  real?: DamageResult;
}
export interface CombatStateRead {
  actor: string;
  field: CombatStateField;
  provenance?: import('../calculation/binding').CalculationFact['provenance'];
  timeMs: number;
  recordId: string;
  value: number | boolean | null;
  source: 'interval' | 'override' | 'switch' | 'action' | 'preset' | 'unknown';
  intervalId: string | null;
  sourceEventId?: string;
}
export interface EvaluationResult {
  status: 'complete' | 'partial' | 'invalid';
  points: DamagePoint[];
  objectiveValue: number | null;
  totalValue: number | null;
  objectiveKnownSubtotal?: number;
  knownSubtotal?: number;
  diagnostics: Diagnostic[];
  plan: Project | null;
  effectInstances?: EffectInstance[];
  reads?: AttributeRead[];
  stateReads?: CombatStateRead[];
  combatChanges?: CombatChange[];
  feasibility?: import('../calculation/result').CalculationFeasibility[];
  actionStateRuns?: { actorId: string; status: import('../calculation/result').FormulaEvaluation['execution'];
    diagnostics: import('../calculation/diagnostic').CalculationDiagnostic[]; requiredInputs: import('../calculation/result').RequiredInput[] }[];
  schedule?: TimelineScheduleReport;
}

export interface ScheduledActionSummary {
  actionRecordId: string;
  actorId: string;
  kind: ActionKind;
  variant?: string;
  startMs: number;
  endMs: number;
  cancelReadyMs: number;
  windupMs: number;
  hitlagMs: number;
  attackSpeed: number;
  timingSource: TimingSource;
  warnings: { kind: 'cooldown' | 'energy'; message: string; remainingMs?: number; currentEnergy?: number; requiredEnergy?: number }[];
}

export interface TimelineTimingGap {
  actorId: string;
  actionRecordId: string;
  skillId?: string;
  actionId?: string;
  kind: ActionKind;
  area?: 'timing' | 'hit-selection' | 'hitlag' | 'resource' | 'particle' | 'summon' | 'application';
  reason: string;
}

export interface ScheduledParticleEvent {
  actionRecordId: string;
  actorId: string;
  element: import('../content/stats').Element | 'clear';
  countMin: number;
  countMax: number;
  expectedCount: number;
  spawnMs: number;
  arriveMs: number;
  sourceKind: 'cast' | 'hit' | 'tick' | 'reaction' | 'passive';
}

export type TimelineConflictField =
  | 'particleSource'
  | 'sourceEventIds'
  | 'damage.capture.recordId'
  | 'summon.nearby'
  | 'summon.replace'
  | 'derivedFrom.actionRecordId';

export interface TimelineExpansionConflict {
  kind: 'missing-reference' | 'reference-order';
  recordId: string;
  actorId: string;
  timeMs: number;
  fields: TimelineConflictField[];
  referencedIds: string[];
  message: string;
}

export interface TimelineScheduleReport {
  mode: TimingMode;
  actions: ScheduledActionSummary[];
  gaps: TimelineTimingGap[];
  particles: ScheduledParticleEvent[];
  derivedRecordIds: string[];
  latecomers: number;
  conflicts: TimelineExpansionConflict[];
}

export interface CombatChange {
  source: string; actor: string; effect: string; timeMs: number; kind: 'clear-particles' | 'elemental-particles' | 'reset-skill' | 'particle-energy' | 'passive-energy' | 'skill-charge' | 'burst-energy' | 'burst-cooldown' | 'aura-duration' | 'talent-healing';
  healing?: number; baseHealing?: number; sourceEventIds?: string[];
  particleElement?: import('../content/stats').Element;
  durationMs?: number;
  status: 'applied' | 'excluded' | 'unknown'; probability?: number; nextTriggerMs?: number; missing?: string[];
  feasibilityWarning?: 'cooldown' | 'energy';
  particles?: number; energyGain?: number; energyAfter?: number; cooldownAfterMs?: number; recipient?: string; chargesAfter?:number; ticks?:number;
}

/** Pure v1 evaluation: each candidate rebuilds its effects; no simulation or shared run state. */
