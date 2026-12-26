import {
  CalculatorBuffApplyError,
  applyCalculatorBuffs as engineApplyCalculatorBuffs,
  type CalculatorBuffApplyErrorCode,
  type CalculatorBuffEvaluationEntry,
} from '@leyline/engine';
import type { DamageRequest, Project } from '@leyline/schema';

const APPLY_ERROR_MESSAGES: Readonly<Record<CalculatorBuffApplyErrorCode, string>> = {
  STALE_CONFIRMED_BUFF: '已确认的增益记录已失效。',
  INVALID_BUFF_LAYERS: '请按增益的时长和层数范围填写剩余时间。',
};

/** Apply selected buff changes and translate engine apply errors into localized UI messages. */
export function applyCalculatorBuffs(
  input: Project,
  damage: DamageRequest,
  choices: readonly CalculatorBuffEvaluationEntry[],
  changes: ReadonlyMap<string, boolean>,
  time: number,
  recordId?: string,
  durations: ReadonlyMap<string, readonly number[]> = new Map(),
) {
  try {
    return engineApplyCalculatorBuffs(input, damage, choices, changes, time, recordId, durations);
  } catch (error) {
    if (error instanceof CalculatorBuffApplyError) throw new Error(APPLY_ERROR_MESSAGES[error.code]);
    throw error;
  }
}

export type { BuffEffectPart, CalculatorBuff, QuickBuffOption } from './labels';
export {
  buffDisplayName,
  buffFactNames,
  buffShortName,
  buffStatLabel,
  buffTargetLabel,
  inputNames,
} from './labels';
export {
  calculatorBuffChoices,
  describeBuffAutoNote,
  describeBuffEffectPart,
  formatBuffTargetAmount,
  formatMergedEffectParts,
} from './describe';
export {
  applyBuffCardFieldValue,
  applyBuffCardTier,
  applyBuffCardToggle,
  buffCardDuration,
  buffCardOrigin,
  buffFieldDraftValue,
  buildCalculatorBuffCards,
  isBuffCardLocked,
  type BuffCardTier,
  type BuffDurationFilter,
  type BuffOriginFilter,
  type BuffPickerMutationContext,
  type CalculatorBuffCard,
  type CalculatorBuffGroup,
} from './cards';
