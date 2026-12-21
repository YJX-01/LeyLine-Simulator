import type { ComputedRef, Ref, WritableComputedRef } from 'vue';
import type { ProjectTimingSettings } from '@leyline/schema';
import type { CalculatorHitChoice } from '../../domain/calculator';
import type {
  ActorActionPalette,
  ActorStateVariableOption,
  PaletteSlotId,
  ProjectedBuffBar,
  QuickActionKind,
  TimelineBatchContext,
  TimelineProjection,
  TimelineQuickBuffOption,
  TimelineQuickDamageOption,
} from '../../domain/timeline';
import type { useAxisEditorStore } from '../../stores/axis/axis-editor';
import type { useAxisWorkspaceStore } from '../../stores/axis/axis-workspace';
import type { useLibraryPreferencesStore } from '../../stores/library/library-preferences';
import type { ActiveContextMenu } from './context-menu-builders';

export interface TimelineEditorFeedback {
  error: Ref<string>;
  statusHint: WritableComputedRef<string>;
}

export interface TimelineEditorSession {
  axis: ReturnType<typeof useAxisWorkspaceStore>;
  editor: ReturnType<typeof useAxisEditorStore>;
  preferences: ReturnType<typeof useLibraryPreferencesStore>;
  feedback: TimelineEditorFeedback;
}

export interface TimelineEditorChoices {
  projection: ComputedRef<TimelineProjection>;
  damageChoices: ComputedRef<{ quick: TimelineQuickDamageOption[] }>;
  buffChoices: ComputedRef<{ all: TimelineQuickBuffOption[]; quick: TimelineQuickBuffOption[] }>;
}

export interface TimelineEditorRecordSelectionState {
  effectiveProjectTiming: ComputedRef<ProjectTimingSettings>;
  activeActorActionPalette?: ComputedRef<ActorActionPalette | null>;
  onFieldActorId: ComputedRef<string | undefined>;
  selectedSkillId: Ref<string>;
  hitIndex: Ref<number>;
}

export interface TimelineEditorTransportControls {
  pause: () => void;
  togglePlay: () => void;
  fitScale: () => void;
  ensureCursorVisible?: () => void;
  locateRecord: (targetId: string, fallbackActorId: string) => void;
}

export interface TimelineEditorRecordCommands {
  selectActorSmart: (actorId: string) => void;
  handleQuickAction: (kind: QuickActionKind, atMs?: number, actorOverride?: string) => void;
  triggerActionSlotShortcut?: (slotId: PaletteSlotId) => boolean;
  handleMoveRecord: (id: string, nextMs: number) => void;
  isRecordLocked: (record: ReturnType<typeof useAxisWorkspaceStore>['project']['timeline'][number]) => boolean;
  handleClearSelection: () => void;
}

export interface TimelineEditorInsertionCommands {
  recordDamageChoice: (choice: CalculatorHitChoice, atMs?: number) => void;
  recordBuffChoice: (option: TimelineQuickBuffOption, insertOptions?: { startMs?: number; durationMs?: number }) => void;
  quickStateChoice: (option: ActorStateVariableOption, insertOptions?: { actorId?: string; startMs?: number; durationMs?: number }) => void;
  selectBuffBar: (bar: ProjectedBuffBar, additive: boolean, range: boolean) => void;
}

export interface TimelineEditorClipboardCommands {
  deleteSelection: () => boolean;
  cutSelection: () => boolean;
  copySelection: () => boolean;
  pasteClipboard: (targetMs?: number) => void;
  cloneSelection: () => void;
}

export interface TimelineEditorCommandActions {
  records: TimelineEditorRecordCommands;
  inserts: TimelineEditorInsertionCommands;
  clipboard: TimelineEditorClipboardCommands;
}

export type TimelineAnalysisOpener = (
  target: 'analysis' | 'optimizer',
  payload: { scope: 'selection' | 'time-range'; recordIds: string[]; timeRange?: { startMs: number; endMs: number } },
) => void;

export interface TimelineEditorStateBuffActionsContext {
  session: TimelineEditorSession;
  projection: ComputedRef<TimelineProjection>;
  batchContext: () => TimelineBatchContext;
}

export interface TimelineEditorRecordActionsContext {
  session: TimelineEditorSession;
  selection: TimelineEditorRecordSelectionState;
  batchContext: () => TimelineBatchContext;
  deleteSelectedStateOverride: () => boolean;
}

export interface TimelineContextMenuHandlersContext {
  session: TimelineEditorSession;
  choices: Pick<TimelineEditorChoices, 'projection' | 'buffChoices'>;
  contextMenu: Ref<ActiveContextMenu | null>;
  transport: Pick<TimelineEditorTransportControls, 'pause' | 'fitScale' | 'locateRecord'>;
  actions: TimelineEditorCommandActions;
  onOpenAnalysis?: TimelineAnalysisOpener;
}

export interface TimelineKeyboardShortcutsContext {
  session: TimelineEditorSession;
  choices: TimelineEditorChoices;
  transport: Omit<TimelineEditorTransportControls, 'locateRecord'>;
  actions: TimelineEditorCommandActions;
  clearContextMenu: () => void;
}

export interface TimelineEditorActionsView {
  effectiveProjectTiming: ComputedRef<ProjectTimingSettings>;
  activeActorActionPalette?: ComputedRef<ActorActionPalette | null>;
  projection: ComputedRef<TimelineProjection>;
}

export interface TimelineEditorActionsSelection {
  onFieldActorId: ComputedRef<string | undefined>;
  selectedSkillId: Ref<string>;
  hitIndex: Ref<number>;
}

export interface UseTimelineEditorActionsOptions {
  session: TimelineEditorSession;
  view: TimelineEditorActionsView;
  selection: TimelineEditorActionsSelection;
}

export interface UseTimelineEditorCommandsOptions {
  session: TimelineEditorSession;
  choices: TimelineEditorChoices;
  transport: TimelineEditorTransportControls;
  actions: TimelineEditorCommandActions;
  onOpenAnalysis?: TimelineAnalysisOpener;
}
