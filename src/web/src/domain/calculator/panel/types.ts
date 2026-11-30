import type { AttributePanel, Build, CalculationTraceNode, StatKey } from '@leyline/schema';
import type { CalculatorBuff } from '../buffs';
import type { FormulaNode } from '../../shared/formula-tree';

export interface BuildStatBreakdownOptions {
  stat: StatKey;
  panel?: AttributePanel;
  build?: Build;
  buffs?: readonly CalculatorBuff[];
  buildsByActorId?: ReadonlyMap<string, Build>;
  hitTrace?: readonly CalculationTraceNode[];
  hitTraceId?: string;
  totalOverride?: number | null;
  visitedStats?: ReadonlySet<string>;
}

export type StatBreakdownResolver = (options: BuildStatBreakdownOptions) => FormulaNode;
