import { defineStore, getActivePinia } from 'pinia';
import { ref, shallowRef } from 'vue';
import type { useAxisEditorStore } from './axis-editor';
import type { useAxisWorkspaceStore } from './axis-workspace';

/** Lazy per-Pinia registry for timeline stores so shell and analysis avoid static timeline imports. */
export const useTimelineLoaderStore = defineStore('timeline-loader', () => {
  const pinia = getActivePinia();
  const workspaceStore = shallowRef<ReturnType<typeof useAxisWorkspaceStore>>();
  const editorStore = shallowRef<ReturnType<typeof useAxisEditorStore>>();
  const loadError = ref('');
  let loadPromise: Promise<void> | undefined;

  function register(
    workspace: ReturnType<typeof useAxisWorkspaceStore>,
    editor: ReturnType<typeof useAxisEditorStore>,
  ) {
    workspaceStore.value = workspace;
    editorStore.value = editor;
    loadError.value = '';
  }

  function ensureLoaded(): Promise<void> {
    if (workspaceStore.value && editorStore.value) return Promise.resolve();
    if (loadPromise) return loadPromise;
    loadPromise = (async () => {
      try {
        loadError.value = '';
        const [{ useAxisWorkspaceStore }, { useAxisEditorStore }] = await Promise.all([
          import('./axis-workspace'),
          import('./axis-editor'),
        ]);
        const activePinia = pinia ?? getActivePinia();
        if (!workspaceStore.value) workspaceStore.value = useAxisWorkspaceStore(activePinia);
        if (!editorStore.value) editorStore.value = useAxisEditorStore(activePinia);
      } catch {
        if (!workspaceStore.value || !editorStore.value) loadError.value = '轴项目未能加载，请重新打开该页面。';
      } finally {
        loadPromise = undefined;
      }
    })();
    return loadPromise;
  }

  return {
    workspaceStore,
    editorStore,
    loadError,
    register,
    ensureLoaded,
  };
});
