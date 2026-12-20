<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, provide, ref, shallowRef, watch, type Component } from 'vue';
import { getActivePinia } from 'pinia';
import WorkbenchDialog from '../components/ui/WorkbenchDialog.vue';
import WorkspaceSidebar from '../components/ui/WorkspaceSidebar.vue';
import { workspacePageDefinition, workspacePageTitles, type WorkspacePage } from './workspace/workspace-pages';
import { artifactReferenceNavigation, useArtifactReferenceNavigation } from '../composables/use-artifact-reference-navigation';
import { useErrorToast } from '../composables/use-error-toast';
import { useCalculatorSessionStore, type TimelineAnalysisScope } from '../stores/calculator-session';
import type { DamageCalculatorDocument } from '@leyline/schema';
import type { ArtifactReferenceTarget } from '../domain/account/artifact-references';
import type { useAxisEditorStore } from '../stores/axis-editor';
import type { useAxisWorkspaceStore } from '../stores/axis-workspace';
import type { WorkspaceAxisHelpers } from './timeline/TimelineAxisWorkspace.vue';

type LeaveGuard = { requestLeave: (action: () => void) => void };

const AxisAutosaveSettings = defineAsyncComponent(() => import('../components/timeline/AxisAutosaveSettings.vue'));
const TimelineShortcutSettings = defineAsyncComponent(() => import('../components/timeline/TimelineShortcutSettings.vue'));
const LibraryPageSettings = defineAsyncComponent(() => import('../components/library/LibraryPageSettings.vue'));
const ThirdPartyCredits = defineAsyncComponent(() => import('./settings/ThirdPartyCredits.vue'));
const ThemePalette = defineAsyncComponent(() => import('./settings/ThemePalette.vue'));
const AccountSettings = defineAsyncComponent(() => import('./account/AccountSettings.vue'));
const AccountConfigurations = defineAsyncComponent(() => import('./account/AccountConfigurations.vue'));
const CharacterDetailDialog = defineAsyncComponent(() => import('./characters/CharacterDetailDialog.vue'));
const AccountLibrary = defineAsyncComponent(() => import('./account/AccountLibrary.vue'));
const DamageAnalysis = defineAsyncComponent(() => import('./analysis/DamageAnalysis.vue'));
const ArtifactProjection = defineAsyncComponent(() => import('./projection/ArtifactProjection.vue'));
const DamageCalculator = defineAsyncComponent(() => import('./calculator/DamageCalculator.vue'));
const DamageReverse = defineAsyncComponent(() => import('./analysis/DamageReverse.vue'));
const TimelineAxisWorkspace = defineAsyncComponent(() => import('./timeline/TimelineAxisWorkspace.vue'));
const TeamLibrary = defineAsyncComponent(() => import('./teams/TeamLibrary.vue'));

const geoEmblem = `${import.meta.env.BASE_URL}assets/game/elements/geo.webp`;
const creditsOpen = ref(false);
function focusMainContent() { document.getElementById('workspace-main')?.focus(); }

const teamWorkspace = ref<{ requestLeave: (action: () => void) => void }>();
const axisHost = ref<{ requestLeave: (action: () => void) => boolean; closeCandidateTeam: () => void }>();
const accountLibrary = ref<{ requestLeave: (action: () => void) => void }>();
const configurationEditor = ref<{ requestLeave: (action: () => void) => void }>();
const accountConfigurations = ref<{ requestLeave: (action: () => void) => void }>();
const activeConfiguration = ref<{ characterId: string; presetId: string }>();
const calculator = ref<{ requestLeave: (action: () => void) => void }>();

const pinia = getActivePinia()!;
const calculatorSession = useCalculatorSessionStore(pinia);
const activeAccountId = computed(() => calculatorSession.activeAccountId);
const projectSessionKey = computed(() =>
  `${calculatorSession.clearedAllSeq}:${activeAccountId.value}:${calculatorSession.epochFor(activeAccountId.value)}`,
);
const axisStore = shallowRef<ReturnType<typeof useAxisWorkspaceStore>>();
const axisEditorStore = shallowRef<ReturnType<typeof useAxisEditorStore>>();
const axisHelpers = shallowRef<WorkspaceAxisHelpers>();
const axisLoadError = ref('');

const page = ref<WorkspacePage>(window.location.hash === '#axis' ? 'timeline' : 'characters');
const { layers: referenceLayers, follow, back: closeReference, clear: clearReferences } = useArtifactReferenceNavigation();
const ReferenceDetail = shallowRef<Component>();
let referenceRequest = 0;

const visiblePage = computed<WorkspacePage>(() => {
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
const sidebarRef = ref<InstanceType<typeof WorkspaceSidebar>>();
const menuButton = ref<HTMLButtonElement>();

function updateViewport(event: MediaQueryListEvent) {
  narrow.value = event.matches;
  mobileOpen.value = false;
}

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
    stopAccountIdWatch = watch(() => accountStore.account.id, () => {
      invalidateReferences();
    });
    await accountVault.hydrate();
  } catch { /* Keep shell interactive even if vault bootstrap is delayed. */ }
});

onBeforeUnmount(() => {
  disposed = true;
  stopAccountIdWatch?.();
  mobileQuery.removeEventListener('change', updateViewport);
});

function closeNavigation() {
  mobileOpen.value = false;
  if (narrow.value) nextTick(() => menuButton.value?.focus());
}

function toggleSidebar() {
  if (narrow.value) closeNavigation();
  else collapsed.value = !collapsed.value;
}

function toggleNavigation() {
  mobileOpen.value = !mobileOpen.value;
  if (mobileOpen.value) nextTick(() => sidebarRef.value?.focusFirstNav());
}

const currentPageDefinition = computed(() => workspacePageDefinition(page.value));
const visiblePageDefinition = computed(() => workspacePageDefinition(visiblePage.value));
const needsAxis = computed(() => currentPageDefinition.value.requiresAxis);
useErrorToast(() => (needsAxis.value && !axisStore.value ? axisLoadError.value : ''), {
  onDismiss: () => { axisLoadError.value = ''; },
});

watch(page, current => {
  if (workspacePageDefinition(current).scrollToTop) window.scrollTo(0, 0);
}, { flush: 'post' });

let axisLoadPromise: Promise<void> | undefined;
async function ensureAxisLoaded() {
  if (axisStore.value && axisEditorStore.value && axisHelpers.value) return;
  if (axisLoadPromise) return axisLoadPromise;
  axisLoadPromise = (async () => {
    try {
      axisLoadError.value = '';
      const [{ useAxisWorkspaceStore }, { useAxisEditorStore }, timelineDomain] = await Promise.all([
        import('../stores/axis-workspace'),
        import('../stores/axis-editor'),
        import('../domain/timeline'),
      ]);
      axisHelpers.value = {
        editProjectBuff: timelineDomain.editProjectBuff,
        editTimelineRecord: timelineDomain.editTimelineRecord,
        isRecordOnLockedLayer: timelineDomain.isRecordOnLockedLayer,
        runBatchCloneSelection: timelineDomain.runBatchCloneSelection,
        runBatchDeleteSelection: timelineDomain.runBatchDeleteSelection,
        runBatchShiftSelection: timelineDomain.runBatchShiftSelection,
        runDeleteRecord: timelineDomain.runDeleteRecord,
        runMoveRecord: timelineDomain.runMoveRecord,
        projectTimelineView: timelineDomain.projectTimelineView,
      };
      axisStore.value = useAxisWorkspaceStore(pinia);
      axisEditorStore.value = useAxisEditorStore(pinia);
    } catch {
      axisLoadError.value = '轴项目未能加载，请重新打开该页面。';
    } finally {
      axisLoadPromise = undefined;
    }
  })();
  return axisLoadPromise;
}

watch(page, async () => {
  if (!needsAxis.value || axisStore.value) return;
  await ensureAxisLoaded();
}, { immediate: true });

const activeDomain = computed(() => visiblePageDefinition.value.domain);

async function openReference(target: ArtifactReferenceTarget, keepPage = false) {
  const source = Array.from(document.querySelectorAll<HTMLDialogElement>('dialog[open]')).at(-1);
  const request = ++referenceRequest;
  try {
    if (!ReferenceDetail.value) ReferenceDetail.value = (await import('./characters/ReferenceDetail.vue')).default;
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

function navigate(target: WorkspacePage, after?: () => void) {
  const apply = () => {
    referenceRequest++;
    clearReferences();
    creditsOpen.value = false;
    axisHost.value?.closeCandidateTeam();
    activeConfiguration.value = undefined;
    page.value = target;
    mobileOpen.value = false;
    if (after) void nextTick(after);
  };
  if (axisHost.value?.requestLeave(apply)) return;
  const guards: Array<LeaveGuard | undefined> = target === page.value
    ? [accountConfigurations.value]
    : [configurationEditor.value, accountLibrary.value, accountConfigurations.value, teamWorkspace.value, calculator.value];
  const guard = guards.find((entry): entry is LeaveGuard => Boolean(entry));
  if (guard) {
    guard.requestLeave(apply);
    return;
  }
  apply();
}

function editAccountConfiguration(characterId: string, presetId: string) {
  activeConfiguration.value = { characterId, presetId };
}

function openShortcutSettings() {
  navigate('settings', () => {
    document.getElementById('timeline-shortcut-settings')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
}

function openReverseInCalculator(doc: DamageCalculatorDocument) {
  if (activeAccountId.value) {
    calculatorSession.requestImport(activeAccountId.value, doc);
  }
  navigate('calculator');
}

function openTimelineAnalysis(
  target: 'analysis' | 'optimizer',
  payload: { scope: TimelineAnalysisScope; recordIds?: string[]; timeRange?: { startMs: number; endMs: number } },
) {
  if (activeAccountId.value) {
    calculatorSession.requestTimelineAnalysis(activeAccountId.value, payload);
  }
  navigate(target);
}

function focusClickedControl(event: MouseEvent) {
  const button = (event.target as Element).closest<HTMLButtonElement>('button');
  if (!button) return;
  if (needsAxis.value && !button.closest('dialog, [role="menu"]')) return;
  button.focus({ preventScroll: true });
}
</script>

<template>
  <div class="workspace-design" :data-domain="activeDomain" :class="{ compact: sidebarCompact, 'mobile-open': mobileOpen }" @click.capture="focusClickedControl">
    <a class="skip-link" tabindex="0" href="#workspace-main" @click.prevent="focusMainContent">跳至主要内容</a>
    <WorkspaceSidebar
      ref="sidebarRef"
      :page="page"
      :nav-page="navPage"
      :collapsed="collapsed"
      :narrow="narrow"
      :mobile-open="mobileOpen"
      @navigate="navigate"
      @toggle-sidebar="toggleSidebar"
      @close-navigation="closeNavigation"
    />

    <div id="workspace-main" class="workspace-body" role="main" tabindex="-1" :aria-label="workspacePageTitles[visiblePage]" :inert="narrow && mobileOpen">
      <header v-if="narrow" class="design-topbar">
        <button ref="menuButton" class="mobile-menu" aria-label="打开功能导航" :aria-expanded="mobileOpen" aria-controls="workspace-navigation" @click="toggleNavigation">☰</button>
        <span class="mobile-page-label">{{ workspacePageTitles[visiblePage] }}</span>
      </header>
      <h1 class="page-accessible-title">{{ workspacePageTitles[visiblePage] }}</h1>

      <KeepAlive :max="8">
        <DamageCalculator
          v-if="page === 'calculator' && activeAccountId"
          :key="`calculator:${projectSessionKey}`"
          ref="calculator"
          :account-id="activeAccountId"
        />
      </KeepAlive>
      <KeepAlive :max="8">
        <DamageAnalysis
          v-if="(page === 'analysis' || page === 'optimizer') && activeAccountId"
          :key="`analysis:${projectSessionKey}`"
          :account-id="activeAccountId"
          :mode="page === 'optimizer' ? 'optimizer' : 'visualization'"
          :axis-store="axisStore"
          :axis-editor-store="axisEditorStore"
          @navigate-calculator="navigate('calculator')"
          @navigate-analysis="navigate('analysis')"
          @navigate-timeline="navigate('timeline')"
          @request-axis="ensureAxisLoaded"
        />
      </KeepAlive>
      <KeepAlive :max="8">
        <ArtifactProjection
          v-if="page === 'projection' && activeAccountId"
          :key="`projection:${projectSessionKey}`"
          :account-id="activeAccountId"
          :axis-store="axisStore"
          :axis-editor-store="axisEditorStore"
          @navigate-calculator="navigate('calculator')"
          @navigate-timeline="navigate('timeline')"
          @request-axis="ensureAxisLoaded"
        />
      </KeepAlive>
      <KeepAlive :max="8">
        <DamageReverse
          v-if="page === 'reverse' && activeAccountId"
          :key="`reverse:${projectSessionKey}`"
          :account-id="activeAccountId"
          @open-in-calculator="openReverseInCalculator"
        />
      </KeepAlive>
      <template v-if="!currentPageDefinition.keepAlive && (axisStore || !needsAxis)">
        <TeamLibrary v-if="page === 'team'" ref="teamWorkspace" @inspect="inspectTeamConfiguration" />

        <TimelineAxisWorkspace
          v-else-if="axisStore && axisEditorStore && axisHelpers && needsAxis"
          :key="`${page}:${activeAccountId}`"
          ref="axisHost"
          :axis-store="axisStore"
          :axis-editor-store="axisEditorStore"
          :axis-helpers="axisHelpers"
          :narrow="narrow"
          :title="workspacePageTitles[page]"
          @navigate-team="navigate('team')"
          @navigate-settings="openShortcutSettings"
          @open-analysis="openTimelineAnalysis"
        />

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
          <TimelineShortcutSettings />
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
