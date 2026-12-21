import type { ComputedRef, Ref, WritableComputedRef } from 'vue';
import type { Project, ProjectTimingSettings } from '@leyline/schema';
import type {
  ActorActionPalette,
  TimelineBatchContext,
  TimelineProjection,
} from '../domain/timeline';
import type { useAxisEditorStore } from '../stores/axis-editor';
import type { useAxisWorkspaceStore } from '../stores/axis-workspace';
import type { useLibraryPreferencesStore } from '../stores/library-preferences';
import { createTimelineEditorRecordActions } from './timeline-editor-record-actions';
import { createTimelineEditorStateBuffActions } from './timeline-editor-state-buff-actions';
import type { TimelineEditorSession } from './timeline-editor-types';

export type { TimelineBuffInsertOptions } from './timeline-editor-state-buff-actions';

export interface UseTimelineEditorActionsOptions {
  axis: ReturnType<typeof useAxisWorkspaceStore>;
  editor: ReturnType<typeof useAxisEditorStore>;
  preferences: ReturnType<typeof useLibraryPreferencesStore>;
  effectiveProjectTiming: ComputedRef<ProjectTimingSettings>;
  activeActorActionPalette?: ComputedRef<ActorActionPalette | null>;
  projection: ComputedRef<TimelineProjection>;
  onFieldActorId: ComputedRef<string | undefined>;
  selectedSkillId: Ref<string>;
  hitIndex: Ref<number>;
  error: Ref<string>;
  statusHint: WritableComputedRef<string>;
}

export function useTimelineEditorActions(options: UseTimelineEditorActionsOptions) {
  const {
    axis,
    editor,
    preferences,
    effectiveProjectTiming,
    activeActorActionPalette,
    projection,
    onFieldActorId,
    selectedSkillId,
    hitIndex,
    error,
    statusHint,
  } = options;

  const session: TimelineEditorSession = {
    axis,
    editor,
    preferences,
    feedback: { error, statusHint },
  };

  function batchContext(): TimelineBatchContext {
    return {
      project: axis.project,
      selectedIds: editor.selectedIds,
      fallbackSelectedId: axis.selectedId,
      lockedLayers: editor.lockedLayers,
      customDurations: editor.customDurations,
      timing: axis.project.timing,
      command: (edit: (draft: Project) => void, cmdOptions?: { skipSpawn?: boolean; skipBuffSpawn?: boolean }) =>
        axis.command(edit, { alreadyExpanded: true, ...cmdOptions }),
      setSelection: editor.setSelection,
      setSelectedId: (id: string) => { axis.selectedId = id; },
    };
  }

  const stateBuffActions = createTimelineEditorStateBuffActions({
    session,
    projection,
    batchContext,
  });

  const recordActions = createTimelineEditorRecordActions({
    session,
    selection: {
      effectiveProjectTiming,
      activeActorActionPalette,
      onFieldActorId,
      selectedSkillId,
      hitIndex,
    },
    batchContext,
    deleteSelectedStateOverride: stateBuffActions.deleteSelectedStateOverride,
  });

  return {
    selectActorSmart: recordActions.selectActorSmart,
    handleQuickAction: recordActions.handleQuickAction,
    handleSelectPaletteAction: recordActions.handleSelectPaletteAction,
    handleToggleStance: recordActions.handleToggleStance,
    handleRecordDamageChoice: recordActions.handleRecordDamageChoice,
    handleRecordStandaloneReaction: recordActions.handleRecordStandaloneReaction,
    handleRecordBuffChoice: stateBuffActions.handleRecordBuffChoice,
    handleUpdateEnemy: stateBuffActions.handleUpdateEnemy,
    openMonsterEditor: stateBuffActions.openMonsterEditor,
    handleParticlePickup: stateBuffActions.handleParticlePickup,
    handleEnergyReading: stateBuffActions.handleEnergyReading,
    handleSelectRecord: recordActions.handleSelectRecord,
    handleSelectBuffBar: stateBuffActions.handleSelectBuffBar,
    handleSelectStateItem: stateBuffActions.handleSelectStateItem,
    handleCreateStateOverride: stateBuffActions.handleCreateStateOverride,
    handleQuickStateChoice: stateBuffActions.handleQuickStateChoice,
    handleMoveStateOverride: stateBuffActions.handleMoveStateOverride,
    handleSelectMany: recordActions.handleSelectMany,
    handleClearSelection: recordActions.handleClearSelection,
    isRecordLocked: recordActions.isRecordLocked,
    handleMoveRecord: recordActions.handleMoveRecord,
    handleMoveBuffToActor: stateBuffActions.handleMoveBuffToActor,
    handleShiftSelection: recordActions.handleShiftSelection,
    handleResizeAction: recordActions.handleResizeAction,
    handleResizeInterval: stateBuffActions.handleResizeInterval,
    handleResizeBuff: stateBuffActions.handleResizeBuff,
    deleteActiveSelection: recordActions.deleteActiveSelection,
    cutActiveSelection: recordActions.cutActiveSelection,
    copyActiveSelection: recordActions.copyActiveSelection,
    pasteClipboard: recordActions.pasteClipboard,
    cloneActiveSelection: recordActions.cloneActiveSelection,
    handleSaveProjectTiming: stateBuffActions.handleSaveProjectTiming,
    handleSaveDefaultTiming: stateBuffActions.handleSaveDefaultTiming,
    handleResetDefaultTiming: stateBuffActions.handleResetDefaultTiming,
    loadSavedTeam: stateBuffActions.loadSavedTeam,
  };
}
