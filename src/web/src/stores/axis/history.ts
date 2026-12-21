import type { Project } from '@leyline/schema';
import { computed, shallowRef } from 'vue';
import type { AxisEditorSessionSnapshot } from './axis-editor';

export const maxHistoryDepth = 100;

export interface AccountAxisSession {
  project: Project;
  savedSnapshot: string | null;
  autosavedSnapshot: string | null;
  lastAutosaveAt: number | null;
  actorId: string;
  selectedId: string;
  notice: string;
  error: string;
  unreadDocument: string;
  history: Project[];
  future: Project[];
  editVersion: number;
  persistedVersion: number;
  editor: AxisEditorSessionSnapshot;
}

export function createAxisHistoryController() {
  const history = shallowRef<Project[]>([]);
  const future = shallowRef<Project[]>([]);
  const canUndo = computed(() => history.value.length > 0);
  const canRedo = computed(() => future.value.length > 0);

  function push(snapshot: Project): void {
    history.value = history.value.length >= maxHistoryDepth
      ? [...history.value.slice(1), snapshot]
      : [...history.value, snapshot];
    future.value = [];
  }

  function popUndo(currentSnapshot: Project): Project | null {
    if (!history.value.length) return null;
    const previous = history.value[history.value.length - 1];
    history.value = history.value.slice(0, -1);
    future.value = [...future.value, currentSnapshot];
    return previous;
  }

  function popRedo(currentSnapshot: Project): Project | null {
    if (!future.value.length) return null;
    const target = future.value[future.value.length - 1];
    future.value = future.value.slice(0, -1);
    history.value = [...history.value, currentSnapshot];
    return target;
  }

  function clear(): void {
    history.value = [];
    future.value = [];
  }

  function capture(): { history: Project[]; future: Project[] } {
    return {
      history: [...history.value],
      future: [...future.value],
    };
  }

  function restore(entries: { history: Project[]; future: Project[] }): void {
    history.value = [...entries.history];
    future.value = [...entries.future];
  }

  return {
    history,
    future,
    canUndo,
    canRedo,
    push,
    popUndo,
    popRedo,
    clear,
    capture,
    restore,
  };
}
