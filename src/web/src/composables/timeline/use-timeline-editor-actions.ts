import type { Project } from '@leyline/schema';
import type { TimelineBatchContext } from '../../domain/timeline';
import { createTimelineEditorRecordActions } from './editor-record-actions';
import { createTimelineEditorStateBuffActions } from './editor-state-buff-actions';
import type { UseTimelineEditorActionsOptions } from './editor-types';

export type { TimelineBuffInsertOptions } from './editor-state-buff-actions';
export type { UseTimelineEditorActionsOptions };

export function useTimelineEditorActions(options: UseTimelineEditorActionsOptions) {
  const { session, view, selection } = options;
  const { axis, editor } = session;
  const { effectiveProjectTiming, activeActorActionPalette, projection } = view;
  const { onFieldActorId, selectedSkillId, hitIndex } = selection;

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
