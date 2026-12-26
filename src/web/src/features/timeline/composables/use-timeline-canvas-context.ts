import { inject, provide, type InjectionKey } from 'vue';
import type { Project } from '@leyline/schema';
import type { ProjectedBuffBar, ProjectedStateItem } from '../domain';
import type { EditableLayerId, FocusLayerId } from '../../../entities/project/timeline';
import type { TimelineCanvasInteractionSource } from './canvas-types';
import type { useTimelineCanvasInteraction } from './use-timeline-canvas-interaction';
import type { useTimelineCanvasViewport } from './use-timeline-canvas-viewport';

interface TimelineCanvasSource extends TimelineCanvasInteractionSource {
  activeActorId: string;
  focusGlobalBuffs?: boolean;
  selectedBuffBarId?: string;
  selectedStateItemId?: string;
}

interface TimelineCanvasHostHandlers {
  focusLayer: (layer: FocusLayerId, actorId?: string) => void;
  selectActor: (actorId: string) => void;
  toggleCollapse: (actorId: string) => void;
  toggleLock: (layer: EditableLayerId) => void;
  openMonsterEditor: () => void;
  inspectTimeRange: () => void;
  contextRecord: (event: MouseEvent, id: string) => void;
  contextBuff: (event: MouseEvent, bar: ProjectedBuffBar) => void;
  contextState: (event: MouseEvent, item: ProjectedStateItem) => void;
}

interface TimelineCanvasContext {
  props: Readonly<TimelineCanvasSource>;
  interaction: ReturnType<typeof useTimelineCanvasInteraction>;
  viewport: ReturnType<typeof useTimelineCanvasViewport>;
  host: TimelineCanvasHostHandlers;
}

const TIMELINE_CANVAS_CONTEXT_KEY: InjectionKey<TimelineCanvasContext> = Symbol('timeline-canvas-context');

export function provideTimelineCanvasContext(ctx: TimelineCanvasContext): void {
  provide(TIMELINE_CANVAS_CONTEXT_KEY, ctx);
}

export function useTimelineCanvasContext(): TimelineCanvasContext {
  const ctx = inject(TIMELINE_CANVAS_CONTEXT_KEY);
  if (!ctx) {
    throw new Error('useTimelineCanvasContext must be used inside TimelineCanvas');
  }
  return ctx;
}

export function actorPortraitId(actor: Project['candidate']['actors'][number]): string | undefined {
  return actor.build?.character.derivedFrom?.id ?? actor.build?.character.id;
}

export function actorDisplayName(actor: Project['candidate']['actors'][number]): string {
  return actor.name ?? actor.build?.character.identity.name ?? '角色';
}

export function handleSubLanePointerDown(
  ctx: TimelineCanvasContext,
  event: PointerEvent,
  actorId: string,
): void {
  const target = event.target as HTMLElement | null;
  if (!target?.closest('[data-record-id], [data-buff-id], [data-state-id]')) {
    ctx.host.selectActor(actorId);
  }
  ctx.interaction.handleLanePointerDown(event, event.currentTarget as HTMLElement);
}
