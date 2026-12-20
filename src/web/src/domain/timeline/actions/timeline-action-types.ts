import type {
  ActionChannelDeclaration,
  ActionKind,
  ActionLayer,
  CharacterActionsDefinition,
} from '@leyline/schema';
import type { TimelineShortcutActionId } from './timeline-shortcuts';

export type QuickActionKind =
  | 'entry'
  | 'normal'
  | 'charged'
  | 'plunge'
  | 'skill'
  | 'skill-hold'
  | 'special-skill'
  | 'burst'
  | 'special-burst'
  | 'dash'
  | 'jump'
  | 'switch';

export type CharacterActionDef = CharacterActionsDefinition['actions'][number];

export type PaletteSlotId =
  | 'entry'
  | 'special-skill'
  | 'special-burst'
  | 'normal'
  | 'charged'
  | 'skill'
  | 'burst'
  | 'plunge'
  | 'switch'
  | 'dash'
  | 'jump';

export interface ActorStanceOption {
  id: string;
  label: string;
  role: 'base' | 'enhanced' | 'alt';
  entersOnActionIds: string[];
  exitsOnActionIds: string[];
}

export interface PaletteActionChoice {
  key: string;
  actionId?: string;
  variant?: string;
  kind: ActionKind;
  quickKind: QuickActionKind;
  label: string;
  shortLabel: string;
  subKey?: string;
  channel: ActionChannelDeclaration | null;
  isStanceModified: boolean;
}

export interface PaletteKeySlot {
  slotId: PaletteSlotId;
  layer: ActionLayer;
  shortcutId?: TimelineShortcutActionId;
  label: string;
  tip: string;
  prime?: boolean;
  isStanceModified: boolean;
  options: PaletteActionChoice[];
}

export interface SelectableActorActionVariant {
  key: string;
  label: string;
}

export interface SelectableActorAction {
  actionId: string;
  skillId: string | null;
  kind: ActionKind;
  layer: ActionLayer;
  label: string;
  shortLabel: string;
  stanceId: string | null;
  defaultVariant?: string;
  channel: ActionChannelDeclaration | null;
  variants: SelectableActorActionVariant[];
}

export interface ActorActionPalette {
  actorId: string;
  activeStanceId: string | null;
  stances: ActorStanceOption[];
  l4Entry: PaletteKeySlot | null;
  l3Specials: PaletteKeySlot[];
  l2Core: PaletteKeySlot[];
  l1Utility: PaletteKeySlot[];
  normalMaxSteps: number;
  selectableActions: SelectableActorAction[];
}
