import type { ArtifactItem } from '../account/artifact';
import type { CalculationTraceNode } from '../calculation/result';
import type { CalculationUnit } from '../calculation/values';
import type { ContentSource } from '../common/values';
import type { AttackType } from '../content/effects';
import type { HitReactionType } from '../content/reactions';
import type { Element, StatKey } from '../content/stats';
import type { DamageScalingStat } from '../content/talent';
export type CalculationStatus = 'complete' | 'partial' | 'invalid';
export interface CalculationIssue { code: 'unknown' | 'unsupported' | 'invalid-input'; message: string; affects?: { stat: StatKey; category?: AttackType }[] }
export interface Contribution { source: string; stat: StatKey; value: number; category?: AttackType }
export interface PanelArtifactPiece { slot: ArtifactItem['slot']; kind: 'main' | 'sub'; stat: StatKey; value: number }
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
export interface PanelTraceSnapshot {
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
  assumptions?: import('../calculation/result').CalculationAssumption[];
}
export interface DamageResult {
  structured?: import('../calculation/result').StructuredDamageEvaluation;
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
  assumptions?: import('../calculation/result').CalculationAssumption[];
}
