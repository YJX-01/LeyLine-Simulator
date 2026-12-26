import { z } from 'zod';
import {
  idSchema,
  type AttackType,
  type CalculationDiagnostic,
  type CalculationUnit,
  type ContentSource,
  type Element,
  type HitReactionType,
  type QuantityUnit,
  type StatKey,
  type Value,
  type ValueType,
} from './primitives.ts';
import type {
  CalculationAssumption,
  CalculationFact,
  CalculationFeasibility,
  CalculationTraceNode,
  FormulaEvaluation,
  RequiredInput,
  StructuredDamageEvaluation,
} from './calculation.ts';
import type { ActionKind } from './actions.ts';
import type { DamageScalingStat } from './content.ts';
import { buildSchema, type ArtifactItem, type Build } from './account.ts';
import type { CombatStateField, Diagnostic, Project, TimingMode, TimingSource } from './project.ts';

// --- Attribute panel & damage result ---
type CalculationStatus = 'complete' | 'partial' | 'invalid';
export interface CalculationIssue { code: 'unknown' | 'unsupported' | 'invalid-input'; message: string; affects?: { stat: StatKey; category?: AttackType }[] }
interface Contribution { source: string; stat: StatKey; value: number; category?: AttackType }
interface PanelArtifactPiece { slot: ArtifactItem['slot']; kind: 'main' | 'sub'; stat: StatKey; value: number }
export interface PanelStaticBreakdown {
  white: {
    hp: { characterBase: number; promotion: number };
    attack: { characterBase: number; promotion: number; weaponBase: number; weaponPromotion: number };
    defense: { characterBase: number; promotion: number };
  };
  characterBase: { critRate: number; critDamage: number; energyRecharge: number; elementalMastery: number };
  specialized: { stat: StatKey; value: number } | null;
  weaponSubstat: { name: string; stat: StatKey; value: number } | null;
  artifacts: PanelArtifactPiece[];
}
interface PanelTraceSnapshot {
  outputs: Partial<Record<StatKey, string>>;
  trace: CalculationTraceNode[];
}
export interface AttributePanel {
  status: CalculationStatus;
  stats: Record<StatKey, number | null>;
  attributes?: Record<string, number | null>;
  effectValues?: { instanceId: string; modifierId: string; value: number | null; unit?: CalculationUnit }[];
  staticBreakdown?: PanelStaticBreakdown;
  panelTrace?: PanelTraceSnapshot;
  contributions: Contribution[];
  categoryModifiers: Contribution[];
  baseStats?: { hp: number; attack: number; defense: number };
  diagnostics: string[];
  issues: CalculationIssue[];
  assumptions?: CalculationAssumption[];
}
export interface DamageResult {
  structured?: StructuredDamageEvaluation;
  status: CalculationStatus;
  value: number | null;
  panel: AttributePanel;
  parts: { attack: number | null; multiplier: number | null; bonus: number | null; crit: number | null; defense: number | null; resistance: number | null };
  baseDamage: number | null;
  baseDamageBonus?: number | null;
  scaling: { stat: DamageScalingStat; parameter: string; attribute: number | null; multiplier: number | null; contribution: number | null; count?: { input: string; value: number | null } }[];
  capture?: { recordId: string | null; phase: 'before' | 'after' | null; attributes: (StatKey | 'damageBonus')[]; source?: ContentSource };
  sceneHit?: { multiplier: number; elementLevelCo: number | null; sourceRefs: string[] };
  reaction?: {
    type: HitReactionType; family: 'amplifying' | 'additive'; trigger: 'record-owner' | null; element: Element;
    elementalMastery: number | null; bonus: number | null; coefficient: number | null; levelMultiplier: number | null;
    multiplier: number | null; addedBaseDamage: number | null; sources: ContentSource[];
  };
  diagnostics: string[];
  issues: CalculationIssue[];
  assumptions?: CalculationAssumption[];
}

// --- Timeline evaluation & schedule protocol ---
interface DamagePointSourceRef {
  kind: 'preset' | 'user';
  reference: string;
  verified: boolean;
}
export interface EffectInstance {
  id: string; owner: string; slot: string; definition: string; version: string; effect: string;
  action: string | null; startMs: number; endMs: number; possibleEndMs?: number; recipient: string; attribute: string;
  unit: QuantityUnit; disabled: boolean;
  modifiers?: { definition: string; attribute: string; unit: QuantityUnit }[];
  content?: { entity: string; rule: string };
  globalKind?: 'resonance' | 'gleam' | 'scene' | 'field';
  globalLabel?: string;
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
  sources: { path: string; definition: string; version: string; source: DamagePointSourceRef }[];
  real?: DamageResult;
}
export interface CombatStateRead {
  actor: string;
  field: CombatStateField;
  provenance?: CalculationFact['provenance'];
  timeMs: number;
  recordId: string;
  value: number | boolean | null;
  source: 'interval' | 'override' | 'switch' | 'action' | 'preset' | 'unknown';
  intervalId: string | null;
  sourceEventId?: string;
}
export interface ActionStateVariableInfo {
  key: string;
  label?: string;
  kind: 'value' | 'stacked';
  type: ValueType;
  capacity: number | null;
  defaultDurationMs?: number;
}
export interface ActionStateSegment {
  stateKey: string;
  startMs: number;
  endMs: number | null;
  value: Value | null;
  source: 'derived' | 'override';
  overrideId?: string;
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
  feasibility?: CalculationFeasibility[];
  actionStateRuns?: {
    actorId: string;
    status: FormulaEvaluation['execution'];
    diagnostics: CalculationDiagnostic[];
    requiredInputs: RequiredInput[];
    variables?: ActionStateVariableInfo[];
    segments?: ActionStateSegment[];
  }[];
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
  element: Element | 'clear';
  countMin: number;
  countMax: number;
  expectedCount: number;
  spawnMs: number;
  arriveMs: number;
  sourceKind: 'cast' | 'hit' | 'tick' | 'reaction' | 'passive';
}

type TimelineConflictField =
  | 'particleSource'
  | 'sourceEventIds'
  | 'damage.capture.recordId'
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

// --- Loadout comparison & worker task messages ---
export const loadoutCandidatesSchema = z.array(z.object({
  id: idSchema,
  name: idSchema.optional(),
  replacements: z.array(z.object({ actorId: idSchema, build: buildSchema }).strict()).min(1).max(100)
    .refine(entries => new Set(entries.map(entry => entry.actorId)).size === entries.length, '同一候选不能重复替换队员。'),
}).strict()).min(1).max(20).refine(entries => new Set(entries.map(entry => entry.id)).size === entries.length, '候选标识重复。');
export type LoadoutCandidate = z.infer<typeof loadoutCandidatesSchema>[number];
export interface LoadoutComparison {
  baseline: EvaluationResult;
  candidates: {
    id: string;
    name?: string;
    result: EvaluationResult;
    delta: number | null;
    points: { id: string; before: number | null; after: number | null; delta: number | null }[];
    sources: { added: string[]; removed: string[]; builds: { actorId: string; fields: (keyof Build)[] }[] };
  }[];
}

export interface AxisRequest {
  taskId: number;
  session: number;
  revision: number;
  project: Project;
  candidates?: LoadoutCandidate[];
}
export interface AxisResponse {
  taskId: number;
  session: number;
  revision: number;
  result: EvaluationResult;
  comparison?: LoadoutComparison;
  error?: string;
}

// --- Portable JSON formatting & Enka exchange ---
/** Human-readable portable files. Storage and generated chunks may use compact JSON. */
export function formatJson(value: unknown): string {
  const content = JSON.stringify(value, (_key, item: unknown) => {
    if (typeof item === 'number' && !Number.isFinite(item)) throw new Error('JSON数值必须为有限值。');
    return item;
  }, 2);
  if (content === undefined) throw new Error('无法导出空JSON值。');
  return content + '\n';
}

const enkaNumber = z.number().finite();
const enkaFlat = z.object({
  rankLevel: enkaNumber, itemType: z.string(), icon: z.string(), equipType: z.string().optional(), setId: enkaNumber.optional(),
  reliquaryMainstat: z.object({ mainPropId: z.string(), statValue: enkaNumber.optional(), propValue: enkaNumber.optional() }).optional(),
  reliquarySubstats: z.array(z.object({ appendPropId: z.string().optional(), appendPropID: z.string().optional(), statValue: enkaNumber.optional(), propValue: enkaNumber.optional() })).optional(),
});
const enkaEquip = z.object({
  itemId: enkaNumber, flat: enkaFlat,
  weapon: z.object({ level: enkaNumber, promoteLevel: enkaNumber, affixMap: z.record(z.string(), enkaNumber).optional() }).optional(),
  reliquary: z.object({ level: enkaNumber, appendPropIdList: z.array(enkaNumber).max(9).optional() }).optional(),
});
export const enkaAvatarSchema = z.object({
  avatarId: enkaNumber, skillDepotId: enkaNumber.optional(),
  propMap: z.record(z.string(), z.object({ val: z.string().optional(), ival: z.string().optional() })),
  talentIdList: z.array(enkaNumber).optional(), skillLevelMap: z.record(z.string(), enkaNumber), equipList: z.array(enkaEquip).max(6),
});
export const enkaResponseSchema = z.object({
  uid: z.union([enkaNumber, z.string()]).optional(), ttl: enkaNumber.optional(),
  playerInfo: z.object({ nickname: z.string().optional() }), avatarInfoList: z.array(z.unknown()).max(30).optional(),
});
