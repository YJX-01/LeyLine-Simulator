import type { StatKey } from '@leyline/schema';

export type FormulaFormat = 'number' | 'integer' | 'percent' | 'multiplier' | 'raw';
export type FormulaTone =
  | 'base'
  | 'bonus'
  | 'crit'
  | 'defense'
  | 'resistance'
  | 'reaction'
  | 'elevation'
  | 'stat'
  | 'white'
  | 'percent'
  | 'flat'
  | 'artifact'
  | 'mastery'
  | 'authority'
  | 'buff'
  | 'neutral';
export type FormulaKind = 'product' | 'sum' | 'fraction' | 'piecewise' | 'weighted-sum' | 'leaf';

export interface FormulaState {
  id: string;
  label: string;
  probability: number;
  value: number | null;
  ranking: FormulaNode[];
}

export interface FormulaNode {
  id: string;
  label: string;
  kind: FormulaKind;
  value: number | null;
  format: FormulaFormat;
  operator?: '×' | '+' | '−' | '/' | '=';
  openParen?: boolean;
  closeParen?: boolean;
  tone?: FormulaTone;
  source?: string;
  badge?: string;
  statKey?: StatKey;
  children?: FormulaNode[];
  numerator?: FormulaNode[];
  denominator?: FormulaNode[];
  weight?: number;
  probability?: number;
  states?: FormulaState[];
}

export const damageNumber = (value?: number | null) =>
  value == null || !Number.isFinite(value)
    ? '—'
    : value.toLocaleString('zh-CN', { useGrouping: false, maximumFractionDigits: 6 });

const integerFormat = new Intl.NumberFormat('zh-CN', { useGrouping: false, maximumFractionDigits: 0 });
const numberLargeFormat = new Intl.NumberFormat('zh-CN', { useGrouping: false, maximumFractionDigits: 1 });
const numberSmallFormat = new Intl.NumberFormat('zh-CN', { useGrouping: false, maximumFractionDigits: 2 });
const numberTinyFormat = new Intl.NumberFormat('zh-CN', { useGrouping: false, maximumFractionDigits: 5 });
const multiplierFormat = new Intl.NumberFormat('zh-CN', { useGrouping: false, maximumFractionDigits: 3 });
const tinyFormat = new Intl.NumberFormat('zh-CN', { useGrouping: false, maximumFractionDigits: 4 });

export const formatPercent = (value?: number | null) =>
  value == null || !Number.isFinite(value) ? '—' : damageNumber(value * 100) + '%';

export const formatMultiplier = (value?: number | null) =>
  value == null || !Number.isFinite(value) ? '—' : damageNumber(value);

/** Format a formula value at full calculation precision (up to 6 decimals), without leading operator prefixes. */
export function formatExactValue(value: number | null | undefined, format: FormulaFormat): string {
  if (value == null || !Number.isFinite(value)) return '—';
  switch (format) {
    case 'integer': return integerFormat.format(value);
    case 'percent': return formatPercent(value);
    case 'multiplier':
    case 'number':
    case 'raw':
    default: return damageNumber(value);
  }
}

/** Format a formula value at compact readable precision for cards and layer headers, without leading operator prefixes. */
export function formatCompactValue(value: number | null | undefined, format: FormulaFormat): string {
  if (value == null || !Number.isFinite(value)) return '—';
  switch (format) {
    case 'integer':
      return integerFormat.format(value);
    case 'percent': {
      const pct = value * 100;
      const text = pct !== 0 && Math.abs(pct) < 0.1
        ? tinyFormat.format(pct)
        : numberSmallFormat.format(pct);
      return `${text}%`;
    }
    case 'multiplier':
      return value !== 0 && Math.abs(value) < 0.01
        ? tinyFormat.format(value)
        : multiplierFormat.format(value);
    case 'raw':
      return damageNumber(value);
    case 'number':
    default:
      if (value !== 0 && Math.abs(value) < 0.01) return numberTinyFormat.format(value);
      return Math.abs(value) >= 100 ? numberLargeFormat.format(value) : numberSmallFormat.format(value);
  }
}

export function formatFormulaValue(value: number | null | undefined, format: FormulaFormat): string {
  return formatCompactValue(value, format);
}

export function isDrillable(node: FormulaNode): boolean {
  return Boolean(
    node.children?.length
    || node.numerator?.length
    || node.denominator?.length
    || node.states?.length,
  );
}
