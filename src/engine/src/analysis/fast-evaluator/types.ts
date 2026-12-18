import type { ArtifactSetDefinition, Build, Project, StatKey } from '@leyline/schema';
import type { AnalysisCritMode } from '../damage';

export type ArtifactSlot = Build['artifacts'][number]['slot'];
export type RecordEntry = Project['timeline'][number];
export type PanelConstraintMode = 'hit' | 'static';

export interface PanelStats {
  hp: number;
  attack: number;
  defense: number;
  elementalMastery: number;
  energyRecharge: number;
  critRate: number;
  critDamage: number;
}

export interface FastArtifactPiece {
  id: string;
  setId: string;
  slot: ArtifactSlot;
  mainStat: StatKey;
  mainValue: number;
  substats: readonly { stat: StatKey; value: number }[];
}

export interface OptimizerStatConstraints {
  minHp?: number;
  minAttack?: number;
  minDefense?: number;
  minElementalMastery?: number;
  minEnergyRecharge?: number;
  minCritRate?: number;
  minCritDamage?: number;
}

export interface FastActorStatOverride {
  setCounts: Readonly<Record<string, number>>;
  statTotals: Float64Array;
}

export interface FastArtifactEvaluatorOptions {
  project: Project;
  actorId: string;
  /** Single target damage record ID (kept for backwards compatibility). */
  recordId?: string;
  /** Target damage record IDs evaluated and summed on a shared runtime. */
  recordIds?: readonly string[];
  candidateSets: readonly ArtifactSetDefinition[];
  /** Override crit mode across all target hits (e.g. 'expected' for dynamic timeline optimization). */
  forceCritMode?: AnalysisCritMode;
  /** How panel constraints and readPanel are evaluated: 'hit' (default) or 'static' (equipment panel without combat buffs). */
  panelConstraintMode?: PanelConstraintMode;
  /** Optional stat/set overrides for other actors in the team (used during coordinate ascent). */
  actorOverrides?: Readonly<Record<string, FastActorStatOverride>>;
}

export interface SetComboEvaluator {
  evaluateStats(statTotals: Float64Array, constraints?: OptimizerStatConstraints): { pass: boolean; score: number };
  evaluatePieces(pieces: readonly FastArtifactPiece[], constraints?: OptimizerStatConstraints): { pass: boolean; score: number };
  readPanel(statTotals: Float64Array): PanelStats;
}

export interface FastEvaluatorHandle {
  prepareSetCombo(setCounts: Readonly<Record<string, number>>): SetComboEvaluator | null;
  statKeys: readonly StatKey[];
  nonArtifactStats: Float64Array;
  readonly availableSetIds: ReadonlySet<string>;
  hasNonMonotonicWarning: boolean;
}

export interface FastTeamArtifactEvaluatorOptions {
  project: Project;
  actorIds: readonly string[];
  recordIds: readonly string[];
  candidateSets: readonly ArtifactSetDefinition[];
  forceCritMode?: AnalysisCritMode;
  panelConstraintMode?: PanelConstraintMode;
}

export interface TeamComboEvaluator {
  readonly actorIds: readonly string[];
  evaluateTeamStats(
    statsByActor: readonly Float64Array[],
    constraintsByActor?: readonly (OptimizerStatConstraints | undefined)[],
  ): { pass: boolean; score: number };
  evaluateTeamPieces(
    piecesByActor: readonly (readonly FastArtifactPiece[])[],
    constraintsByActor?: readonly (OptimizerStatConstraints | undefined)[],
  ): { pass: boolean; score: number };
  readActorPanel(actorIndex: number, statTotals: Float64Array): PanelStats;
  readTeamPanels(statsByActor: readonly Float64Array[]): PanelStats[];
}

export interface FastTeamEvaluatorHandle {
  prepareTeamSetCombos(
    setCountsByActor: Readonly<Record<string, Readonly<Record<string, number>>>>,
  ): TeamComboEvaluator | null;
  readonly actorIds: readonly string[];
  readonly statKeys: readonly StatKey[];
  readonly nonArtifactStatsByActor: Readonly<Record<string, Float64Array>>;
  readonly availableSetIds: ReadonlySet<string>;
  readonly hasNonMonotonicWarning: boolean;
}
