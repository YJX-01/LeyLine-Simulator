import type { DamageRequest, Project } from '@leyline/schema';
import { calculatorIntervals } from '../hits';
import { resolveEvaluatedGrantChoices, type EvaluatedGrantChoices, type EvaluatedInstanceItem } from './choice-evaluation';
import { mergeBuffChoices } from './choice-aggregation';
import { buildGrantPresentation } from './choice-presentation';
import type { CalculatorBuff } from './types';

function formatChoiceNote(evaluated: EvaluatedGrantChoices, item: EvaluatedInstanceItem, timeMs: number): string | undefined {
  const { grant, castContext } = evaluated;
  if (item.kind === 'triggerable-cast') {
    const triggerLabel = castContext.matchedCastSkills.length === 1
      ? castContext.matchedCastSkills[0].name
      : castContext.castCategoryLabels.join('或');
    const lifetime = grant.effect.lifetime;
    return '施放' + triggerLabel + '后' + (lifetime.kind === 'interval' ? '持续' + lifetime.durationMs / 1000 + '秒' : '生效');
  }
  if (item.kind === 'triggerable-confirm' && grant.effect.lifetime.kind === 'interval') {
    return '确认命中前已触发，持续' + grant.effect.lifetime.durationMs / 1000 + '秒';
  }
  if (item.kind === 'active-instance' && item.endMs !== undefined) {
    return '剩余' + (item.endMs - timeMs) / 1000 + '秒';
  }
  return undefined;
}

/** Collect and group all applicable buff options with UI presentation metadata for a hit or reaction query. */
export function calculatorBuffChoices(
  project: Project,
  sourceId: string,
  damage: DamageRequest,
  timeMs: number,
  recordId?: string,
  intervals = calculatorIntervals(project, sourceId, timeMs, recordId),
): CalculatorBuff[] {
  const batch = resolveEvaluatedGrantChoices(project, sourceId, damage, timeMs, recordId, intervals);
  if (!batch) return [];
  const choices: CalculatorBuff[] = [];

  for (const evaluated of batch.grants) {
    const { grant, controls, castContext, items } = evaluated;
    if (!items.length) continue;
    const presentation = buildGrantPresentation(grant, batch.rank, {
      matchedCastSkills: castContext.matchedCastSkills,
      castCategoryLabels: castContext.castCategoryLabels,
      hp: controls.hp,
      hasStacks: Boolean(controls.stacks),
    });
    const { effect, card, target } = grant;
    const modifierSpec = {
      id: effect.identity.id,
      target,
      requirements: [...controls.requirements],
      part: presentation.effectPart,
    };
    for (const item of items) {
      const note = formatChoiceNote(evaluated, item, batch.timeMs);
      choices.push({
        ...item.entry,
        name: presentation.name,
        alias: card?.alias,
        code: card?.code,
        intro: card?.note,
        category: presentation.category,
        originTag: presentation.originTag,
        recipientScope: presentation.recipientScope,
        autoNote: presentation.autoNote,
        source: presentation.source,
        description: presentation.description,
        icon: presentation.icon,
        modifierSpecs: [modifierSpec],
        effectParts: [presentation.effectPart],
        ...(note !== undefined ? { note } : {}),
      });
    }
  }
  return mergeBuffChoices(choices);
}
