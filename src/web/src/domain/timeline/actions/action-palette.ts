import { isActionActivationUnlocked } from '@leyline/engine';
import type { Project } from '@leyline/schema';
import type { ActorActionPalette } from './timeline-action-types';
import { isHiddenPassiveOrTriggerAction } from './action-badge-format';
import {
  buildL1UtilitySlots,
  buildL2CoreSlots,
  buildL3SpecialSlots,
  buildL4EntrySlot,
  buildSelectableActions,
} from './action-slot-builders';
import { resolveActorStances } from './action-stance-rules';

export { countNormalComboSteps, formatActionDefinitionBadge } from './action-badge-format';
export type {
  ActorActionPalette,
  ActorStanceOption,
  CharacterActionDef,
  PaletteActionChoice,
  PaletteKeySlot,
  PaletteSlotId,
  SelectableActorAction,
  SelectableActorActionVariant,
} from './timeline-action-types';

export function buildActorActionPalette(
  project: Project,
  actorId: string,
  requestedStanceId: string | null = null,
  comboStep = 1,
): ActorActionPalette {
  const actor = project.candidate.actors.find(entry => entry.id === actorId);
  const build = actor?.build;
  const ascension = build?.ascension;
  const constellation = build?.constellation;
  const actionsDef = project.actionStates?.find(state => state.actorId === actorId)?.actions;
  const unlockedActions = (actionsDef?.actions ?? []).filter(entry =>
    isActionActivationUnlocked(entry.activation, { ascension, constellation })
    && !isHiddenPassiveOrTriggerAction(entry),
  );

  const stanceCtx = resolveActorStances(
    actionsDef,
    unlockedActions,
    ascension,
    constellation,
    requestedStanceId,
  );
  const l4Entry = buildL4EntrySlot(unlockedActions);
  const l3Specials = buildL3SpecialSlots(stanceCtx);
  const { l2Core, normalMaxSteps } = buildL2CoreSlots(actor, stanceCtx, comboStep);
  const l1Utility = buildL1UtilitySlots(stanceCtx);
  const selectableActions = buildSelectableActions(unlockedActions, stanceCtx);

  return {
    actorId,
    activeStanceId: stanceCtx.activeStanceId,
    stances: stanceCtx.stances,
    l4Entry,
    l3Specials,
    l2Core,
    l1Utility,
    normalMaxSteps,
    selectableActions,
  };
}
