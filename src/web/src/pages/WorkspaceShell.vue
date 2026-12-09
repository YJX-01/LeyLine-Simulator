<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, provide, ref, shallowRef, watch, type Component } from 'vue';
import { getActivePinia } from 'pinia';
import AxisAutosaveSettings from '../components/AxisAutosaveSettings.vue';
import ConfirmationDialog from '../components/ConfirmationDialog.vue';
import ContextMenu from '../components/ContextMenu.vue';
import LibraryCornerOrnaments from '../components/LibraryCornerOrnaments.vue';
import LibraryNavIcon from '../components/LibraryNavIcon.vue';
import LibraryPageSettings from '../components/LibraryPageSettings.vue';
import WorkbenchDialog from '../components/WorkbenchDialog.vue';
import { artifactReferenceNavigation, useArtifactReferenceNavigation } from '../composables/use-artifact-reference-navigation';
import type { ArtifactReferenceTarget } from '../domain/account/artifact-references';
import { downloadJsonText } from '../domain/shared/download';
import { diagnosticLabel, errorLabel } from '../domain/shared/workbench-labels';
import type { Project } from '@leyline/schema';
import type { TimelineProjectBuffEdit, TimelineRecordEdit } from '../domain/workbench/timeline-record-edit';
import type { TimelineBatchContext } from '../domain/workbench/timeline-nle';
import type { ProjectedBuffBar } from '../domain/workbench/timeline-projection';
import type { useAxisEditorStore } from '../stores/axis-editor';
import type { useAxisWorkspaceStore } from '../stores/axis-workspace';
import { useLibraryPreferencesStore } from '../stores/library-preferences';

const AxisRecordInspector = defineAsyncComponent(() => import('../components/AxisRecordInspector.vue'));

const ThirdPartyCredits = defineAsyncComponent(() => import('./ThirdPartyCredits.vue'));
const ThemePalette = defineAsyncComponent(() => import('./ThemePalette.vue'));
const AccountSettings = defineAsyncComponent(() => import('./AccountSettings.vue'));
const AccountConfigurations = defineAsyncComponent(() => import('./AccountConfigurations.vue'));
const CharacterDetailDialog = defineAsyncComponent(() => import('./CharacterDetailDialog.vue'));
const AccountLibrary = defineAsyncComponent(() => import('./AccountLibrary.vue'));
const DamageAnalysis = defineAsyncComponent(() => import('./DamageAnalysis.vue'));
const DamageCalculator = defineAsyncComponent(() => import('./DamageCalculator.vue'));
const TimelineEditor = defineAsyncComponent(() => import('./TimelineEditor.vue'));
const TeamWorkspace = defineAsyncComponent(() => import('./TeamWorkspace.vue'));
const TeamLibrary = defineAsyncComponent(() => import('./TeamLibrary.vue'));

const geoEmblem = `${import.meta.env.BASE_URL}assets/game/elements/geo.webp`;
const creditsOpen = ref(false);
function focusMainContent() { document.getElementById('workspace-main')?.focus(); }

const teamWorkspace = ref<{ requestLeave: (action: () => void) => void }>();
const candidateTeamDialog = ref<{ requestLeave: (action: () => void) => void }>();
const accountLibrary = ref<{ requestLeave: (action: () => void) => void }>();
const configurationEditor = ref<{ requestLeave: (action: () => void) => void }>();
const accountConfigurations = ref<{ requestLeave: (action: () => void) => void }>();
const activeConfiguration = ref<{ characterId: string; presetId: string }>();
const calculator = ref<{ requestLeave: (action: () => void) => void }>();

const pinia = getActivePinia()!;
const preferences = useLibraryPreferencesStore();
const axisStore = shallowRef<ReturnType<typeof useAxisWorkspaceStore>>();
const axisEditorStore = shallowRef<ReturnType<typeof useAxisEditorStore>>();
interface AxisHelpers {
  editProjectBuff: typeof import('../domain/workbench/timeline-record-edit')['editProjectBuff'];
  editTimelineRecord: typeof import('../domain/workbench/timeline-record-edit')['editTimelineRecord'];
  isRecordOnLockedLayer: typeof import('../domain/workbench/timeline-nle')['isRecordOnLockedLayer'];
  runBatchCloneSelection: typeof import('../domain/workbench/timeline-nle')['runBatchCloneSelection'];
  runBatchDeleteSelection: typeof import('../domain/workbench/timeline-nle')['runBatchDeleteSelection'];
  runBatchShiftSelection: typeof import('../domain/workbench/timeline-nle')['runBatchShiftSelection'];
  runDeleteRecord: typeof import('../domain/workbench/timeline-nle')['runDeleteRecord'];
  runMoveRecord: typeof import('../domain/workbench/timeline-nle')['runMoveRecord'];
  getDamagePresentation: typeof import('../domain/workbench/workbench-display')['getDamagePresentation'];
  projectTimelineView: typeof import('../domain/workbench/timeline-projection')['projectTimelineView'];
}
const axisHelpers = shallowRef<AxisHelpers>();
const axisLoadError = ref('');
// These computed fields are consumed inside the loaded axis view.
const project = computed(() => axisStore.value!.project);
const result = computed(() => axisStore.value!.result);
const selectedId = computed({ get: () => axisStore.value!.selectedId, set: id => { axisStore.value!.selectedId = id; } });

type Page = 'characters' | 'artifacts' | 'loadouts' | 'combinations' | 'team' | 'timeline' | 'analysis' | 'account' | 'settings' | 'calculator';
const page = ref<Page>(window.location.hash === '#axis' ? 'timeline' : 'characters');
const { layers: referenceLayers, follow, back: closeReference, clear: clearReferences } = useArtifactReferenceNavigation();
const ReferenceDetail = shallowRef<Component>();
let referenceRequest = 0;
const visiblePage = computed<Page>(() => {
  const layer = referenceLayers.value.at(-1);
  if (!layer || layer.keepPage) return page.value;
  const kind = layer.target.kind;
  return kind === 'combination' ? 'combinations' : kind === 'configuration' ? 'loadouts' : 'characters';
});
const navPage = computed(() => visiblePage.value);

const collapsed = ref(false);
const mobileOpen = ref(false);
const mobileQuery = window.matchMedia('(max-width: 700px)');
const narrow = ref(mobileQuery.matches);
const sidebarCompact = computed(() => collapsed.value && !narrow.value);
const sidebar = ref<HTMLElement>();
const menuButton = ref<HTMLButtonElement>();
function updateViewport(event: MediaQueryListEvent) { narrow.value = event.matches; mobileOpen.value = false; }
let disposed = false;
let stopAccountIdWatch: (() => void) | undefined;
onMounted(async () => {
  mobileQuery.addEventListener('change', updateViewport);
  try {
    const [{ useAccountStore }, { useAccountVaultStore }] = await Promise.all([
      import('../stores/account'),
      import('../stores/account-vault'),
    ]);
    if (disposed) return;
    const accountStore = useAccountStore(pinia);
    const accountVault = useAccountVaultStore(pinia);
    stopAccountIdWatch = watch(() => accountStore.account.id, () => { invalidateReferences(); });
    await accountVault.hydrate();
  } catch { /* Keep shell interactive even if vault bootstrap is delayed. */ }
});
onBeforeUnmount(() => {
  disposed = true;
  stopAccountIdWatch?.();
  mobileQuery.removeEventListener('change', updateViewport);
});
function closeNavigation() { mobileOpen.value = false; if (narrow.value) nextTick(() => menuButton.value?.focus()); }
function toggleSidebar() { if (narrow.value) closeNavigation(); else collapsed.value = !collapsed.value; }
function toggleNavigation() {
  mobileOpen.value = !mobileOpen.value;
  if (mobileOpen.value) nextTick(() => sidebar.value?.querySelector<HTMLButtonElement>('[aria-current="page"], .nav-group button')?.focus());
}

const rawProjectOpen = ref(false);
const candidateTeamOpen = ref(false);
const confirmNewAxisOpen = ref(false);
const axisMoreMenu = ref<{ x: number; y: number } | null>(null);
function openTarget() {
  if (axisEditorStore.value) {
    axisEditorStore.value.setLayerVisible('monster', true);
    axisEditorStore.value.setFocusLayer('monster');
    axisEditorStore.value.monsterEditorOpen = true;
  }
}
const fileInput = ref<HTMLInputElement>();
const isAxisPage = computed(() => page.value === 'timeline');
const needsAxis = computed(() => isAxisPage.value);
watch(page, current => {
  if (needsAxis.value || current === 'calculator' || current === 'analysis') window.scrollTo(0, 0);
}, { flush: 'post' });
watch(page, async () => {
  if (!needsAxis.value || axisStore.value) return;
  try {
    axisLoadError.value = '';
    const [{ useAxisWorkspaceStore }, { useAxisEditorStore }, recordEdit, timelineNle, workbenchDisplay, timelineProjection] = await Promise.all([
      import('../stores/axis-workspace'),
      import('../stores/axis-editor'),
      import('../domain/workbench/timeline-record-edit'),
      import('../domain/workbench/timeline-nle'),
      import('../domain/workbench/workbench-display'),
      import('../domain/workbench/timeline-projection'),
    ]);
    axisHelpers.value = {
      editProjectBuff: recordEdit.editProjectBuff,
      editTimelineRecord: recordEdit.editTimelineRecord,
      isRecordOnLockedLayer: timelineNle.isRecordOnLockedLayer,
      runBatchCloneSelection: timelineNle.runBatchCloneSelection,
      runBatchDeleteSelection: timelineNle.runBatchDeleteSelection,
      runBatchShiftSelection: timelineNle.runBatchShiftSelection,
      runDeleteRecord: timelineNle.runDeleteRecord,
      runMoveRecord: timelineNle.runMoveRecord,
      getDamagePresentation: workbenchDisplay.getDamagePresentation,
      projectTimelineView: timelineProjection.projectTimelineView,
    };
    axisStore.value = useAxisWorkspaceStore(pinia);
    axisEditorStore.value = useAxisEditorStore(pinia);
  } catch { axisLoadError.value = '轴项目未能加载，请重新打开该页面。'; }
}, { immediate: true });

const activeDomain = computed(() => ['timeline', 'analysis', 'calculator'].includes(visiblePage.value) ? 'project' : visiblePage.value === 'settings' ? 'settings' : 'account');
const titles: Record<Page, string> = {
  characters: '角色', loadouts: '角色配置', artifacts: '圣遗物', combinations: '圣遗物组合', team: '队伍',
  calculator: '伤害计算', analysis: '伤害分析', timeline: '时间轴', account: '账号', settings: '设置',
};
const groups: { title: string; domain: string; items: { id: Page; icon: string }[] }[] = [
  { title: '库', domain: 'account', items: [
    { id: 'characters', icon: 'person' }, { id: 'loadouts', icon: 'equipment' },
    { id: 'artifacts', icon: 'diamond' }, { id: 'combinations', icon: 'pieces' }, { id: 'team', icon: 'team' },
  ] },
  { title: '项目', domain: 'project', items: [
    { id: 'calculator', icon: 'calculator' }, { id: 'analysis', icon: 'chart' }, { id: 'timeline', icon: 'timeline' },
  ] },
];
const icons: Record<string, string> = {
  calculator: 'M5 3h14v18H5Z M8 6h8v4H8Z M8 13h2 M14 13h2 M8 17h2 M14 17h2',
  timeline: 'M3 6h18 M3 12h18 M3 18h18 M7 3v6 M16 9v6 M10 15v6',
  chart: 'M4 3v18h17 M9 17v-5 M14 17V7 M19 17v-8',
  settings: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8 M9 3h6l1 3 3 1 2 5-2 5-3 1-1 3H9l-1-3-3-1-2-5 2-5 3-1 1-3',
  collapse: 'm14 6-6 6 6 6',
};

const axisName = computed({
  get: () => project.value.name ?? '',
  set: (name: string) => { project.value.name = name.trim() ? name : undefined; },
});
const selected = computed(() => project.value.timeline.find(r => r.id === selectedId.value));
const selectedResult = computed(() => result.value.points.find(p => p.id === selectedId.value));
const presentation = computed(() => axisHelpers.value?.getDamagePresentation(project.value, selectedId.value));
const selectedTarget = computed(() => !project.value.objective.damageIds || project.value.objective.damageIds.includes(selectedId.value));
const selectedBuffBar = computed<ProjectedBuffBar | undefined>(() => {
  const editor = axisEditorStore.value;
  const helpers = axisHelpers.value;
  if (!editor || !helpers) return undefined;
  const current = selected.value;
  // When an ordinary timeline record is active, always inspect that record instead of a stale Buff bar.
  if (current) return undefined;
  const barId = editor.selectedBuffBarId;
  const buffEntry = project.value.buffs?.find(entry => entry.id === selectedId.value);
  if (!barId && !buffEntry) return undefined;
  const view = helpers.projectTimelineView(project.value, result.value, editor.customDurations);
  const allBars = [...view.byActor.values()].flatMap(lane => lane.buffs);
  if (barId) {
    const exact = allBars.find(bar => bar.id === barId);
    if (exact) return exact;
  }
  if (buffEntry) {
    return allBars.find(bar => bar.isConfirmedRecord && bar.recordId === buffEntry.id);
  }
  return undefined;
});

const saveBadgeText = computed(() => {
  const store = axisStore.value;
  if (!store) return '';
  if (store.saveState === 'saved') return '已保存';
  if (store.saveState === 'autosaved' && store.lastAutosaveAt) {
    const timeText = new Date(store.lastAutosaveAt).toLocaleTimeString('zh-CN', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    return `自动保存 ${timeText}`;
  }
  return '未保存';
});

const saveBadgeTooltip = computed(() => {
  const store = axisStore.value;
  const { enabled, intervalSeconds } = preferences.axisAutosave;
  const mins = Math.max(1, Math.round(intervalSeconds / 60));
  const policy = enabled
    ? `每 ${mins} 分钟自动保存至本地缓存，可在「设置」调整间隔`
    : '自动保存已关闭，可在「设置」重新开启';
  if (!store || store.saveState === 'saved') return `项目文件已保存\n${policy}`;
  if (store.saveState === 'autosaved') return `最新更改已自动保存至本地缓存\n点击「保存轴」可导出或更新本地文件\n${policy}`;
  return `有未保存的更改\n${policy}`;
});

const axisMoreOptions = computed(() => {
  const store = axisStore.value;
  if (!store) return [];
  const items: { id: string; label: string; disabled?: boolean }[] = [];
  if (narrow.value) {
    items.push(
      { id: 'undo', label: '撤销', disabled: !store.canUndo },
      { id: 'redo', label: '重做', disabled: !store.canRedo },
    );
  }
  items.push(
    { id: 'open-local', label: '打开本地轴文件', disabled: store.busy },
    { id: 'edit-team', label: '调整当前队伍' },
    { id: 'recompute', label: '重新计算' },
    { id: 'recover', label: '恢复上次编辑', disabled: !store.recoveryAvailable },
    { id: 'raw-json', label: '项目原始数据' },
  );
  return items;
});

function openAxisMoreMenu(event: MouseEvent) {
  const button = event.currentTarget as HTMLElement;
  const rect = button.getBoundingClientRect();
  axisMoreMenu.value = { x: Math.max(8, rect.right - 180), y: rect.bottom + 6 };
}

function handleAxisMoreSelect(actionId: string) {
  axisMoreMenu.value = null;
  const store = axisStore.value;
  if (!store) return;
  if (actionId === 'undo') store.undo();
  else if (actionId === 'redo') store.redo();
  else if (actionId === 'open-local') void openProject();
  else if (actionId === 'edit-team') candidateTeamOpen.value = true;
  else if (actionId === 'recompute') store.run();
  else if (actionId === 'recover') store.recover();
  else if (actionId === 'raw-json') rawProjectOpen.value = true;
}

async function openReference(target: ArtifactReferenceTarget, keepPage = false) {
  const source = Array.from(document.querySelectorAll<HTMLDialogElement>('dialog[open]')).at(-1);
  const request = ++referenceRequest;
  try {
    if (!ReferenceDetail.value) ReferenceDetail.value = (await import('./ReferenceDetail.vue')).default;
    if (request === referenceRequest && source?.isConnected && source.open) await follow(target, keepPage);
  } catch {
    // The source stays open if the linked editor fails to load.
  }
}
provide(artifactReferenceNavigation, openReference);
function inspectTeamConfiguration(characterId: string, presetId: string) {
  void openReference({ kind: 'configuration', characterId, presetId }, true);
}
function invalidateReferences() {
  referenceRequest++;
  clearReferences(true);
}
function navigate(target: Page, after?: () => void) {
  const apply = () => {
    referenceRequest++;
    clearReferences();
    creditsOpen.value = false;
    candidateTeamOpen.value = false;
    activeConfiguration.value = undefined;
    page.value = target;
    mobileOpen.value = false;
    if (after) void nextTick(after);
  };
  if (candidateTeamDialog.value) candidateTeamDialog.value.requestLeave(apply);
  else if (configurationEditor.value && target !== page.value) configurationEditor.value.requestLeave(apply);
  else if (accountLibrary.value && target !== page.value) accountLibrary.value.requestLeave(apply);
  else if (accountConfigurations.value) accountConfigurations.value.requestLeave(apply);
  else if (teamWorkspace.value && target !== page.value) teamWorkspace.value.requestLeave(apply);
  else if (calculator.value && target !== page.value) calculator.value.requestLeave(apply);
  else apply();
}
function editAccountConfiguration(characterId: string, presetId: string) { activeConfiguration.value = { characterId, presetId }; }
function focusClickedControl(event: MouseEvent) {
  (event.target as Element).closest<HTMLButtonElement>('button')?.focus({ preventScroll: true });
}
const inspectorRevision = ref(0);
const selectedLocked = computed(() => Boolean(selected.value && axisEditorStore.value
  && axisHelpers.value?.isRecordOnLockedLayer(selected.value, axisEditorStore.value.lockedLayers)));

function editInspectorRecords(ids: readonly string[], edit: TimelineRecordEdit) {
  const store = axisStore.value;
  const helpers = axisHelpers.value;
  if (!store || !helpers) return;
  try {
    store.command(draft => {
      for (const id of ids) helpers.editTimelineRecord(draft, id, edit);
    });
  } catch (cause) {
    showInspectorError(cause);
  }
}

function editInspectorBuff(edit: TimelineProjectBuffEdit) {
  const store = axisStore.value;
  const helpers = axisHelpers.value;
  if (!store || !helpers) return;
  try {
    store.command(draft => {
      helpers.editProjectBuff(draft, edit);
    });
  } catch (cause) {
    showInspectorError(cause);
  }
}

function showInspectorError(cause: unknown) {
  if (axisStore.value) axisStore.value.error = cause instanceof Error ? cause.message : '记录修改失败。';
  inspectorRevision.value++;
}

function newAxis() {
  axisMoreMenu.value = null;
  const store = axisStore.value;
  if (!store) return;
  if (store.dirty && (project.value.timeline.length > 0 || (project.value.buffs?.length ?? 0) > 0 || project.value.candidate.actors.length > 0)) {
    confirmNewAxisOpen.value = true;
    return;
  }
  confirmNewAxis();
}
function confirmNewAxis() {
  confirmNewAxisOpen.value = false;
  const store = axisStore.value!;
  store.createProject();
  axisEditorStore.value?.resetProjectScopedState({ projectId: store.project.id, resetCursor: true });
}
function runInspectorBatch(run: (ctx: TimelineBatchContext, helpers: AxisHelpers) => { status: string; message: string }) {
  const ctx = batchContext();
  if (!ctx || !axisHelpers.value || !axisEditorStore.value) return;
  try {
    const outcome = run(ctx, axisHelpers.value);
    if (outcome.message) axisEditorStore.value.statusHint = outcome.message;
    if (outcome.status === 'conflict') showInspectorError(new Error(outcome.message));
    if (outcome.status === 'locked') inspectorRevision.value++;
  } catch (cause) {
    showInspectorError(cause);
  }
}
function batchContext() {
  const store = axisStore.value;
  const editor = axisEditorStore.value;
  if (!store || !editor) return null;
  return {
    project: store.project,
    selectedIds: editor.selectedIds,
    fallbackSelectedId: store.selectedId,
    lockedLayers: editor.lockedLayers,
    customDurations: editor.customDurations,
    timing: store.project.timing,
    command: (edit: (draft: Project) => void, options?: { skipBuffSpawn?: boolean }) =>
      store.command(edit, { alreadyExpanded: true, ...options }),
    setSelection: editor.setSelection,
    setSelectedId: (id: string) => { selectedId.value = id; },
  };
}
function openTeamPicker() {
  if (axisEditorStore.value) axisEditorStore.value.teamPickerOpen = true;
}
function jumpToRecord(id: string) {
  const target = project.value.timeline.find(entry => entry.id === id);
  if (target) {
    axisEditorStore.value?.clearBuffBarSelection();
    selectedId.value = target.id;
    axisStore.value!.actorId = target.actor;
    axisEditorStore.value?.setSelection([target.id]);
    axisEditorStore.value?.setCursor(target.timeMs);
    return;
  }
  const buff = project.value.buffs?.find(entry => entry.id === id);
  if (buff) {
    const editor = axisEditorStore.value;
    const helpers = axisHelpers.value;
    const view = editor && helpers ? helpers.projectTimelineView(project.value, result.value, editor.customDurations) : undefined;
    const bar = view
      ? [...view.byActor.values()].flatMap(lane => lane.buffs).find(entry => entry.isConfirmedRecord && entry.recordId === buff.id)
      : undefined;
    editor?.setLayerVisible('buffs', true);
    if (bar) editor?.selectBuffBar(bar.id, [buff.id]);
    else editor?.setSelection([buff.id]);
    selectedId.value = buff.id;
    axisStore.value!.actorId = buff.actorId;
    editor?.setCursor(buff.startMs);
  }
}
function removeInspectorRecord(id: string) {
  const prevSelectedId = selectedId.value;
  const keepSelection = Boolean(prevSelectedId && prevSelectedId !== id);
  axisEditorStore.value?.clearBuffBarSelection();
  runInspectorBatch((ctx, h) => h.runDeleteRecord(ctx, id));
  if (keepSelection && project.value.timeline.some(entry => entry.id === prevSelectedId)) {
    selectedId.value = prevSelectedId;
    axisEditorStore.value?.setSelection([prevSelectedId]);
  }
}
function openObservationsDrawer() {
  axisEditorStore.value?.openObservations('combat');
}
async function openProject() { if (!await axisStore.value!.openNativeProject()) fileInput.value?.click(); }
async function importFile(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (file) await axisStore.value!.inputFile(file);
  input.value = '';
}
</script>

<template>
  <div class="workspace-design" :data-domain="activeDomain" :class="{ compact: sidebarCompact, 'mobile-open': mobileOpen }" @click.capture="focusClickedControl">
    <a class="skip-link" tabindex="0" href="#workspace-main" @click.prevent="focusMainContent">跳至主要内容</a>
    <button v-if="mobileOpen" class="drawer-shade" aria-label="关闭导航遮罩" @click="closeNavigation"></button>
    <nav id="workspace-navigation" ref="sidebar" class="design-sidebar" aria-label="工作台功能导航" :inert="narrow && !mobileOpen" @keydown.esc.prevent="closeNavigation">
      <div class="sidebar-top">
        <button class="sidebar-control sidebar-toggle" :aria-label="narrow ? '关闭导航' : collapsed ? '展开侧栏' : '收起侧栏'" :title="narrow ? '关闭导航' : collapsed ? '展开侧栏' : '收起侧栏'" :aria-expanded="narrow ? mobileOpen : !collapsed" aria-controls="workspace-navigation" @click="toggleSidebar">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="icons.collapse" /></svg>
          <span class="nav-label">{{ narrow ? '关闭导航' : collapsed ? '展开侧栏' : '收起侧栏' }}</span>
        </button>
      </div>
      <div class="nav-groups">
        <div v-for="group in groups" :key="group.title" class="nav-group" :data-domain="group.domain">
          <p>{{ group.title }}</p>
          <button
            v-for="item in group.items"
            :key="item.id"
            :class="{ active: navPage === item.id }"
            :aria-current="navPage === item.id ? 'page' : undefined"
            :aria-label="`导航 ${titles[item.id]}`"
            :data-testid="`workspace-nav-${item.id}`"
            :title="titles[item.id]"
            @click="navigate(item.id)"
          >
            <LibraryNavIcon v-if="group.domain === 'account'" :kind="item.icon" />
            <svg v-else viewBox="0 0 24 24" aria-hidden="true"><path :d="icons[item.icon]" /></svg>
            <span class="nav-label">{{ titles[item.id] }}</span>
          </button>
        </div>
      </div>
      <div class="nav-utilities">
        <button
          class="sidebar-control"
          :class="{ active: page === 'account' }"
          aria-label="导航 账号"
          data-testid="workspace-nav-account"
          title="账号"
          :aria-current="page === 'account' ? 'page' : undefined"
          @click="navigate('account')"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM5 21v-2a7 7 0 0 1 14 0v2" /></svg>
          <span class="nav-label">账号</span>
        </button>
        <button
          class="sidebar-control"
          :class="{ active: page === 'settings' }"
          aria-label="导航 设置"
          title="设置"
          :aria-current="page === 'settings' ? 'page' : undefined"
          @click="navigate('settings')"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="icons.settings" /></svg>
          <span class="nav-label">设置</span>
        </button>
      </div>
    </nav>
    <button
      v-if="!narrow"
      class="sidebar-edge-toggle"
      :aria-label="collapsed ? '展开侧栏（边缘按钮）' : '收起侧栏（边缘按钮）'"
      :title="collapsed ? '展开侧栏' : '收起侧栏'"
      :aria-expanded="!collapsed"
      aria-controls="workspace-navigation"
      @click="toggleSidebar"
    >
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5 7 12l8 7Z" /></svg>
    </button>

    <div id="workspace-main" class="workspace-body" role="main" tabindex="-1" :aria-label="titles[visiblePage]" :inert="narrow && mobileOpen">
      <header v-if="narrow" class="design-topbar">
        <button ref="menuButton" class="mobile-menu" aria-label="打开功能导航" :aria-expanded="mobileOpen" aria-controls="workspace-navigation" @click="toggleNavigation">☰</button>
        <span class="mobile-page-label">{{ titles[visiblePage] }}</span>
      </header>
      <h1 class="page-accessible-title">{{ titles[visiblePage] }}</h1>
      <p v-if="needsAxis && !axisStore && axisLoadError" class="axis-load-error" role="alert">{{ axisLoadError }}</p>

      <KeepAlive>
        <DamageCalculator v-if="page === 'calculator'" ref="calculator" />
      </KeepAlive>
      <KeepAlive>
        <DamageAnalysis v-if="page === 'analysis'" @navigate-calculator="navigate('calculator')" />
      </KeepAlive>
      <template v-if="page !== 'calculator' && page !== 'analysis' && (axisStore || !needsAxis)">
        <TeamLibrary v-if="page === 'team'" ref="teamWorkspace" @inspect="inspectTeamConfiguration" />

        <section v-else-if="axisStore && isAxisPage" :key="page" class="panel library-page axis-page" data-compact-surface="timeline" :aria-label="titles[page]">
          <LibraryCornerOrnaments />
          <header class="library-page-toolbar axis-unified-bar">
            <input
              v-model="axisName"
              class="axis-name-input"
              aria-label="轴名称"
              name="axis-name"
              autocomplete="off"
              maxlength="160"
              placeholder="未命名轴项目"
            >
            <span
              class="axis-save-badge"
              :class="axisStore.saveState"
              :title="saveBadgeTooltip"
            >
              <i aria-hidden="true"></i>
              <span>{{ saveBadgeText }}</span>
            </span>
            <span v-if="axisStore.runState === '计算中'" class="library-page-status" role="status">计算中…</span>
            <span v-else-if="axisStore.runState === '已取消'" class="library-page-status" role="status">已取消</span>
            <span v-else-if="axisEditorStore?.statusHint" class="library-page-status" role="status" aria-live="polite">{{ axisEditorStore.statusHint }}</span>
            <div class="library-page-actions">
              <button class="ui-action soft" data-size="md" data-accent="hydro" title="从队伍库载入整支队伍" @click="openTeamPicker">
                从队伍载入
              </button>
              <button class="ui-action soft" data-size="md" title="创建新的空白时间轴项目" :disabled="axisStore.busy" @click="newAxis">
                新建轴
              </button>
              <button v-if="!narrow" class="ui-action soft axis-icon-btn" data-size="md" aria-label="撤销" title="撤销 (Ctrl+Z)" :disabled="!axisStore.canUndo" @click="axisStore.undo()">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 14 4 9l5-5" /><path d="M4 9h10a6 6 0 1 1 0 12h-3" /></svg>
              </button>
              <button v-if="!narrow" class="ui-action soft axis-icon-btn" data-size="md" aria-label="重做" title="重做 (Ctrl+Y)" :disabled="!axisStore.canRedo" @click="axisStore.redo()">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 14 5-5-5-5" /><path d="M20 9H10a6 6 0 1 0 0 12h3" /></svg>
              </button>
              <button v-if="axisStore.runState === '计算中'" class="ui-action soft" data-size="md" @click="axisStore.cancelRun()">取消计算</button>
              <button class="ui-action" data-size="md" title="保存当前轴项目到本地文件" :disabled="axisStore.busy" @click="axisStore.saveProject()">保存轴</button>
              <button
                type="button"
                class="ui-action soft"
                data-size="md"
                aria-haspopup="menu"
                :aria-expanded="Boolean(axisMoreMenu)"
                title="更多轴项目操作（打开本地文件、重新计算、恢复与原始数据）"
                @click="openAxisMoreMenu"
              >
                更多
              </button>
            </div>
          </header>
          <ContextMenu
            v-if="axisMoreMenu"
            :x="axisMoreMenu.x"
            :y="axisMoreMenu.y"
            label="更多轴项目操作"
            :options="axisMoreOptions"
            @close="axisMoreMenu = null"
            @select="handleAxisMoreSelect"
          />
          <input ref="fileInput" type="file" accept=".json,application/json" aria-label="导入轴项目文件" hidden @change="importFile">
          <div v-if="axisStore.error" role="alert" class="shell-error">
            {{ errorLabel(axisStore.error) }}
            <details><summary>技术详情</summary>{{ axisStore.error }}</details>
            <details v-if="axisStore.unreadDocument">
              <summary>查看未能计算的文件原文</summary>
              <button class="ui-action" @click="downloadJsonText(axisStore.unreadDocument, '项目原文.json')">另存原文</button>
              <pre>{{ axisStore.unreadDocument }}</pre>
            </details>
          </div>

          <WorkbenchDialog v-if="rawProjectOpen" title="项目原始数据" @close="rawProjectOpen = false">
            <pre class="axis-raw-json">{{ JSON.stringify(project, null, 2) }}</pre>
          </WorkbenchDialog>

          <ConfirmationDialog
            v-if="confirmNewAxisOpen"
            title="新建空白时间轴"
            confirm-label="丢弃并新建"
            @cancel="confirmNewAxisOpen = false"
            @confirm="confirmNewAxis"
          >
            <p>当前时间轴包含未保存的改动，新建空白轴将清空当前未保存内容。</p>
          </ConfirmationDialog>

          <TeamWorkspace
            v-if="candidateTeamOpen"
            ref="candidateTeamDialog"
            @close="candidateTeamOpen = false"
            @team-library="candidateTeamOpen = false; navigate('team')"
          />

          <div
            class="axis-timeline"
            :class="axisEditorStore?.orientation === 'vertical' ? 'orient-vertical' : 'orient-horizontal'"
          >
            <section class="timeline-main library-section" aria-label="时间轴记录">
              <TimelineEditor @navigate-team="navigate('team')" />
            </section>
            <AxisRecordInspector
              v-if="presentation"
              :key="inspectorRevision"
              :locked="selectedLocked"
              :project="project"
              :result="result"
              :selected="selected"
              :selected-ids="axisEditorStore?.selectedIds"
              :selected-result="selectedResult"
              :selected-buff-bar="selectedBuffBar"
              :presentation="presentation"
              :selected-target="selectedTarget"
              :dock="axisEditorStore?.orientation === 'vertical' ? 'right' : 'bottom'"
              :collapsed="axisEditorStore?.orientation !== 'vertical' && Boolean(axisEditorStore?.dockCollapsed)"
              @toggle-collapse="axisEditorStore?.toggleDockCollapsed()"
              @edit="(id, edit) => editInspectorRecords([id], edit)"
              @buff-edit="editInspectorBuff"
              @move-time="(id, ms) => runInspectorBatch((ctx, h) => h.runMoveRecord(ctx, id, ms))"
              @remove="removeInspectorRecord"
              @batch-shift="ms => runInspectorBatch((ctx, h) => h.runBatchShiftSelection(ctx, ms))"
              @batch-clone="runInspectorBatch((ctx, h) => h.runBatchCloneSelection(ctx))"
              @batch-delete="runInspectorBatch((ctx, h) => h.runBatchDeleteSelection(ctx))"
              @batch-target="checked => editInspectorRecords(axisEditorStore?.selectedIds ?? [], { field: 'target', value: checked })"
              @open-observations="openObservationsDrawer"
              @open-target="openTarget"
              @jump-record="jumpToRecord"
            />
          </div>

          <section v-if="result.diagnostics.length" class="library-section shell-diagnostics">
            <h2>条件与诊断</h2>
            <ul aria-label="计算诊断">
              <li v-for="diagnostic in result.diagnostics" :key="`${diagnostic.code}/${diagnostic.path}/${diagnostic.message}`">
                <strong>{{ diagnosticLabel(diagnostic.code) }}</strong>
                <details><summary>技术详情</summary>{{ diagnostic.message }}<code>{{ diagnostic.code }} / {{ diagnostic.path }}</code></details>
              </li>
            </ul>
          </section>
        </section>

        <AccountConfigurations
          v-else-if="page === 'loadouts' || page === 'combinations'"
          ref="accountConfigurations"
          :mode="page === 'loadouts' ? 'characters' : 'artifacts'"
          @edit="editAccountConfiguration"
        />
        <AccountLibrary
          v-else-if="page === 'characters' || page === 'artifacts'"
          ref="accountLibrary"
          :page="page === 'characters' ? 'characters' : 'artifacts'"
          @settings="navigate('account')"
        />

        <AccountSettings v-else-if="page === 'account'" @navigate="navigate" />
        <section v-else class="panel settings-page">
          <LibraryPageSettings />
          <AxisAutosaveSettings />
          <details class="theme-settings">
            <summary>界面配色 · 七元素三阶</summary>
            <ThemePalette />
          </details>
          <details class="settings-about">
            <summary>关于与支持范围</summary>
            <img :src="geoEmblem" alt="" width="40" height="40" class="library-emblem">
            <span class="section-eyebrow">地脉工作台</span>
            <h2>支持范围</h2>
            <div class="settings-grid">
              <div>
                <h3>当前支持</h3>
                <p>普通伤害、候选配装重求值、明确/未知条件、区间效果、记录编辑与目标选择、账号管理、空轴创作、撤销重做、恢复、后台计算及文件保存重开；首批真实角色配装验算、莫娜圣遗物导入与 Enka UID 公开展柜预览导入；属性转换、来源修订、属性捕获、历史累计与计数。</p>
              </div>
              <div>
                <h3>后续能力</h3>
                <p>米游社／HoYoLAB 全账号导入、视频、概率和配装搜索。</p>
              </div>
            </div>
            <button class="ui-action soft" data-accent="anemo" @click="creditsOpen = true">开源许可与鸣谢</button>
            <p>原神游戏内容 © miHoYo / HoYoverse。</p>
          </details>
        </section>
      </template>

      <CharacterDetailDialog v-if="activeConfiguration" ref="configurationEditor" v-bind="activeConfiguration" configuration-detail @close="activeConfiguration = undefined" />
      <component
        :is="ReferenceDetail"
        v-for="layer in referenceLayers"
        :key="layer.id"
        :target="layer.target"
        @close="closeReference(layer.id)"
        @account-changed="invalidateReferences"
      />
      <WorkbenchDialog v-if="creditsOpen" title="开源许可与鸣谢" @close="creditsOpen = false"><ThirdPartyCredits /></WorkbenchDialog>
    </div>
  </div>
</template>

<style scoped>
.workspace-design {
  display: grid;
  grid-template-columns: 218px minmax(0, 1fr);
  min-height: 100vh;
  color: var(--ink);
  font-family: var(--font-ui);
  background: var(--surface);
  font-size: var(--font-body);
}

.workspace-design *,
.workspace-design *::before,
.workspace-design *::after {
  box-sizing: border-box;
}

.design-sidebar {
  display: flex;
  flex-direction: column;
  position: fixed;
  width: 218px;
  height: 100vh;
  inset: 0 auto 0 0;
  padding: 25px 15px 16px;
  background: var(--neutral-canvas);
  border-right: 1px solid var(--neutral-line);
  z-index: 20;
}

.nav-groups {
  flex: 1;
  overflow-y: auto;
}

.nav-group {
  margin-bottom: 24px;
}

.nav-group > p {
  color: var(--element-cryo-deep);
  padding: 0 14px;
  font-size: var(--font-body);
  margin: 0 0 9px;
}

.nav-group > button {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  border: 1px solid transparent;
  background: transparent;
  color: var(--neutral-muted);
  padding: 11px 14px;
  margin: 3px 0;
  font-size: var(--font-body);
  text-align: left;
}

.nav-group svg {
  width: 17px;
  height: 17px;
  flex-shrink: 0;
}

.nav-group > button.active {
  background: var(--neutral-line);
  color: var(--element-anemo-deep);
  border-color: var(--neutral-line);
  font-weight: 600;
}

.workspace-body {
  grid-column: 2;
  min-width: 0;
}

.design-topbar {
  padding: 0 30px;
  height: 65px;
  border-bottom: 1px solid var(--line);
  background: var(--neutral-surface);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 15px;
}

.section-eyebrow {
  font-size: var(--font-body);
  color: var(--neutral-muted);
  letter-spacing: 1.5px;
  font-weight: 600;
}

.workspace-design .timeline-main {
  padding: 0;
  overflow: hidden;
}

.timeline-view-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.timeline-view-bar :deep(.choice-group) {
  width: min(100%, 240px);
}

.workspace-design .settings-page {
  margin: 0 30px;
}

.candidate-form {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 20px;
}

.candidate-form label {
  font-size: var(--font-body);
  color: var(--element-dendro-deep);
}

.candidate-form input,
.candidate-form select {
  font-size: var(--font-body);
  padding: 11px 12px;
  background: var(--neutral-surface);
}

.settings-page > h2 {
  font-size: 21px;
  margin: 18px 0;
}

.settings-page > p {
  font-size: var(--font-body);
  color: var(--element-cryo-deep);
  line-height: 2;
  max-width: 650px;
}

.settings-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 25px;
  margin: 30px 0;
}

.settings-grid > div {
  background: var(--neutral-canvas);
  border: 1px solid var(--element-dendro-light);
  padding: 20px;
  border-radius: 7px;
}

.settings-grid h3 {
  margin-bottom: 13px;
  color: var(--element-dendro-deep);
}

.settings-grid p {
  font-size: var(--font-body);
  color: var(--element-cryo-deep);
  line-height: 2;
}

.mobile-menu,
.drawer-shade {
  display: none;
}

@media (max-width: 700px) {
  .workspace-design,
  .workspace-design.compact {
    grid-template-columns: minmax(0, 1fr);
  }

  .workspace-body {
    grid-column: 1;
  }

  .design-sidebar {
    transform: translateX(-100%);
    width: 218px;
    padding-inline: 15px;
    transition: transform .18s;
  }

  .mobile-open .design-sidebar {
    transform: translateX(0);
  }

  .mobile-open .drawer-shade {
    display: block;
    position: fixed;
    inset: 0;
    background: color-mix(in srgb, var(--neutral-ink) 27.06%, transparent);
    z-index: 19;
    border: 0;
    border-radius: 0;
  }

  .workspace-design .mobile-menu {
    display: block;
    border: 0;
    background: transparent;
    padding: 5px 4px 5px 0;
    font-size: 17px;
    color: var(--neutral-muted);
  }

  .design-topbar {
    height: 59px;
    padding-inline: 16px;
    gap: 5px;
  }

  .workspace-design .settings-page {
    margin-inline: 15px;
  }

  .workspace-design .panel {
    padding: 18px;
  }

  .workspace-design .timeline-main {
    padding: 0;
  }

  .candidate-form {
    grid-template-columns: minmax(0, 1fr);
  }

  .settings-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
<style scoped src="../styles/workspace-fantasy.css"></style>
<style scoped src="../styles/sidebar.css"></style>
<style scoped src="../styles/workspace-layout.css"></style>
