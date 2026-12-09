import type { Build, Project, StatKey } from '@leyline/schema';

export type ArtifactSlot = Build['artifacts'][number]['slot'];
export type RecordEntry = Project['timeline'][number];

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

export interface SetComboEvaluator {
  evaluateStats(statTotals: Float64Array, constraints?: OptimizerStatConstraints): { pass: boolean; score: number };
  evaluatePieces(pieces: readonly FastArtifactPiece[], constraints?: OptimizerStatConstraints): { pass: boolean; score: number };
  readPanel(statTotals: Float64Array): {
    hp: number;
    attack: number;
    defense: number;
    elementalMastery: number;
    energyRecharge: number;
    critRate: number;
    critDamage: number;
  };
}

export interface FastEvaluatorHandle {
  prepareSetCombo(setCounts: Readonly<Record<string, number>>): SetComboEvaluator | null;
  statKeys: readonly StatKey[];
  nonArtifactStats: Float64Array;
  hasNonMonotonicWarning: boolean;
}
