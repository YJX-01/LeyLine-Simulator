import { defineStore, getActivePinia } from 'pinia';
import { ref, shallowRef } from 'vue';
import type { useTimelineEditorStore } from './timeline-editor';
import type { useTimelineProjectStore } from './timeline-project';

/** Lazy per-Pinia registry for timeline stores so shell and analysis avoid static timeline imports. */
export const useTimelineLoaderStore = defineStore('timeline-loader', () => {
  const pinia = getActivePinia();
  const workspaceStore = shallowRef<ReturnType<typeof useTimelineProjectStore>>();
  const editorStore = shallowRef<ReturnType<typeof useTimelineEditorStore>>();
  const loadError = ref('');
  let loadPromise: Promise<void> | undefined;

  function register(
    workspace: ReturnType<typeof useTimelineProjectStore>,
    editor: ReturnType<typeof useTimelineEditorStore>,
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
        const [{ useTimelineProjectStore }, { useTimelineEditorStore }] = await Promise.all([
          import('./timeline-project'),
          import('./timeline-editor'),
        ]);
        const activePinia = pinia ?? getActivePinia();
        if (!workspaceStore.value) workspaceStore.value = useTimelineProjectStore(activePinia);
        if (!editorStore.value) editorStore.value = useTimelineEditorStore(activePinia);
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
