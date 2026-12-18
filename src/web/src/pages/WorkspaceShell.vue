<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, provide, ref, shallowRef, watch, type Component } from 'vue';
import { getActivePinia } from 'pinia';
import WorkbenchDialog from '../components/ui/WorkbenchDialog.vue';
import WorkspaceSidebar, { type WorkspacePage } from '../components/ui/WorkspaceSidebar.vue';
import { artifactReferenceNavigation, useArtifactReferenceNavigation } from '../composables/use-artifact-reference-navigation';
import { useErrorToast } from '../composables/use-error-toast';
import { useCalculatorSessionStore, type TimelineAnalysisScope } from '../stores/calculator-session';
import type { DamageCalculatorDocument } from '@leyline/schema';
import type { ArtifactReferenceTarget } from '../domain/account/artifact-references';
import type { useAxisEditorStore } from '../stores/axis-editor';
import type { useAxisWorkspaceStore } from '../stores/axis-workspace';
import type { WorkspaceAxisHelpers } from './timeline/TimelineAxisWorkspace.vue';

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

const isAxisPage = computed(() => page.value === 'timeline');
const needsAxis = computed(() => isAxisPage.value);
useErrorToast(() => (needsAxis.value && !axisStore.value ? axisLoadError.value : ''), {
  onDismiss: () => { axisLoadError.value = ''; },
});

watch(page, current => {
  if (needsAxis.value || current === 'calculator' || current === 'analysis' || current === 'optimizer' || current === 'projection' || current === 'reverse') window.scrollTo(0, 0);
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

const activeDomain = computed(() =>
  ['timeline', 'calculator', 'analysis', 'optimizer', 'projection', 'reverse'].includes(visiblePage.value)
    ? 'project'
    : visiblePage.value === 'settings' ? 'settings' : 'account',
);

const titles: Record<WorkspacePage, string> = {
  characters: '角色',
  loadouts: '角色配置',
  artifacts: '圣遗物',
  combinations: '圣遗物组合',
  team: '队伍',
  timeline: '时间轴',
  calculator: '伤害计算',
  analysis: '伤害分析',
  optimizer: '圣遗物优化',
  projection: '圣遗物推演',
  reverse: '伤害反推',
  account: '账号',
  settings: '设置',
};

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
  if (configurationEditor.value && target !== page.value) configurationEditor.value.requestLeave(apply);
  else if (accountLibrary.value && target !== page.value) accountLibrary.value.requestLeave(apply);
  else if (accountConfigurations.value) accountConfigurations.value.requestLeave(apply);
  else if (teamWorkspace.value && target !== page.value) teamWorkspace.value.requestLeave(apply);
  else if (calculator.value && target !== page.value) calculator.value.requestLeave(apply);
  else apply();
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
  if (isAxisPage.value && !button.closest('dialog, [role="menu"]')) return;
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
      :titles="titles"
      :collapsed="collapsed"
      :narrow="narrow"
      :mobile-open="mobileOpen"
      @navigate="navigate"
      @toggle-sidebar="toggleSidebar"
      @close-navigation="closeNavigation"
    />

    <div id="workspace-main" class="workspace-body" role="main" tabindex="-1" :aria-label="titles[visiblePage]" :inert="narrow && mobileOpen">
      <header v-if="narrow" class="design-topbar">
        <button ref="menuButton" class="mobile-menu" aria-label="打开功能导航" :aria-expanded="mobileOpen" aria-controls="workspace-navigation" @click="toggleNavigation">☰</button>
        <span class="mobile-page-label">{{ titles[visiblePage] }}</span>
      </header>
      <h1 class="page-accessible-title">{{ titles[visiblePage] }}</h1>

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
      <template v-if="page !== 'calculator' && page !== 'analysis' && page !== 'optimizer' && page !== 'projection' && page !== 'reverse' && (axisStore || !needsAxis)">
        <TeamLibrary v-if="page === 'team'" ref="teamWorkspace" @inspect="inspectTeamConfiguration" />

        <TimelineAxisWorkspace
          v-else-if="axisStore && axisEditorStore && axisHelpers && isAxisPage"
          :key="`${page}:${activeAccountId}`"
          ref="axisHost"
          :axis-store="axisStore"
          :axis-editor-store="axisEditorStore"
          :axis-helpers="axisHelpers"
          :narrow="narrow"
          :title="titles[page]"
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

.mobile-menu {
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
