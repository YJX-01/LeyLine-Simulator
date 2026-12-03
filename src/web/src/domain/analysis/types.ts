import type {
  CritBalanceSummary,
  EffectAttributionResult,
  MarginalStatKey,
  MultiplierDiffResult,
  RollTierMode,
  SubstatMarginalResult,
} from '@leyline/engine';
import type { DamageCalculatorDocument } from '@leyline/schema';

/** Options controlling substat marginal gain, attribution, and crit visualization evaluation. */
export interface VisualizationOptions {
  tier: RollTierMode;
  critMode: 'expected' | 'critical';
  maxSteps?: number;
  rollSteps?: Partial<Record<MarginalStatKey, number>>;
}

/** Aggregated visualization payload produced for a single calculator damage record. */
export interface VisualizationAnalysisResult {
  marginal: SubstatMarginalResult | null;
  attributions: EffectAttributionResult | null;
  multiplierDiff: MultiplierDiffResult | null;
  critBalance: CritBalanceSummary;
}

/** Request payload posted to `analysis.worker.ts`. */
export interface AnalysisWorkerRequest {
  taskId: number;
  kind: 'visualize';
  document: DamageCalculatorDocument;
  options: VisualizationOptions;
}

/** Response payload returned from `analysis.worker.ts`. */
export interface AnalysisWorkerResponse {
  taskId: number;
  kind: 'visualize';
  result?: VisualizationAnalysisResult;
  error?: string;
}
