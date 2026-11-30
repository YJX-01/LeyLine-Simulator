import type {
  AttributeRead,
  DamagePoint,
  Diagnostic,
  EffectInstance,
  EvaluationResult,
  HitDamageKey,
  Project,
  QuantityUnit,
  ReactionBonusKey,
  StatKey,
  createTalentRankReader,
} from '@leyline/schema';
import type { resolveCombatChanges } from '../calculation/project/combat-changes';
import type { evaluateProjectStates, prepareProjectRuntime } from '../calculation/project/project';

export type Definition = Project['definitions'][number];
export type Effect = Definition['effects'][number];
export type RecordEntry = Project['timeline'][number];
export type Quantity = { value: number; unit: QuantityUnit };

export interface Instance {
  view: EffectInstance;
  definition: Definition;
  effect: Effect;
  trigger?: RecordEntry;
  index: number;
}

export interface Context {
  actor: string;
  record: RecordEntry;
  phase: 'before' | 'after';
  excluded?: string;
  point: DamagePoint;
  trace?: AttributeRead;
  hitRecord?: RecordEntry;
}

export type AttributeKey = StatKey | ReactionBonusKey | HitDamageKey | 'damageBonus';

export interface GraphOptions {
  attributeQuery?: { actor: string; record: RecordEntry; stats: readonly AttributeKey[] };
  extraBonus?: number;
}

export interface GraphResult extends EvaluationResult {
  attributes?: Partial<Record<AttributeKey, number | null>>;
}

export type PreparedProjectRuntime = ReturnType<typeof prepareProjectRuntime>;
export type GraphRuntime = Extract<NonNullable<PreparedProjectRuntime>, { ok: true }>['runtime'];
export type CombatChangeEntry = ReturnType<typeof resolveCombatChanges>[number];
export type ActionStateRuns = ReturnType<typeof evaluateProjectStates>;

export interface GraphState {
  project: Project;
  options: GraphOptions;
  preparedRuntime: PreparedProjectRuntime | undefined;
  runtime: GraphRuntime | undefined;
  talentRank: ReturnType<typeof createTalentRankReader>;
  diagnostics: Diagnostic[];
  definitions: Map<string, Definition>;
  actors: Map<string, Project['candidate']['actors'][number]>;
  timeline: RecordEntry[];
  records: Map<string, RecordEntry>;
  positions: Map<string, number>;
  revisions: Map<string, NonNullable<Project['effectRevisions']>[number]>;
  visits: number;
  exhausted: boolean;
  active: Set<string>;
  report: (code: Diagnostic['code'], path: string, message: string) => void;
  missing: (id: string, path: string) => void;
  touch: (path: string) => boolean;
  withCycleGuard: <T>(key: string, path: string, run: () => T) => T | null;
}
