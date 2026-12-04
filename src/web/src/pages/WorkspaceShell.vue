<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, provide, ref, shallowRef, watch, type Component } from 'vue';
import { getActivePinia } from 'pinia';
import { elements } from '@leyline/schema';
import AxisAnalysisView from '../components/AxisAnalysisView.vue';
import AxisRecordInspector from '../components/AxisRecordInspector.vue';
import ChoiceGroup from '../components/ChoiceGroup.vue';
import LibraryCornerOrnaments from '../components/LibraryCornerOrnaments.vue';
import LibraryNavIcon from '../components/LibraryNavIcon.vue';
import LibraryPageSettings from '../components/LibraryPageSettings.vue';
import WorkbenchDialog from '../components/WorkbenchDialog.vue';
import { artifactReferenceNavigation, useArtifactReferenceNavigation } from '../composables/use-artifact-reference-navigation';
import type { ArtifactReferenceTarget } from '../domain/account/artifact-references';
import { defaultEnemy, removeTimelineRecord, setDamageSelected } from '../domain/workbench/axis-input';
import { downloadJsonText } from '../domain/shared/download';
import { getDamagePresentation } from '../domain/workbench/workbench-display';
import { diagnosticLabel, errorLabel, realElementLabel, recordLabel } from '../domain/shared/workbench-labels';
import type { useAxisWorkspaceStore } from '../stores/axis-workspace';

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
const accountLibrary = ref<{ requestLeave: (action: () => void) => void }>();
const configurationEditor = ref<{ requestLeave: (action: () => void) => void }>();
const accountConfigurations = ref<{ requestLeave: (action: () => void) => void }>();
const activeConfiguration = ref<{ characterId: string; presetId: string }>();
const calculator = ref<{ requestLeave: (action: () => void) => void }>();

const pinia = getActivePinia()!;
const axisStore = shallowRef<ReturnType<typeof useAxisWorkspaceStore>>();
const axisLoadError = ref('');
// These computed fields are consumed inside the loaded axis view.
const project = computed(() => axisStore.value!.project);
const result = computed(() => axisStore.value!.result);
const selectedId = computed({ get: () => axisStore.value!.selectedId, set: id => { axisStore.value!.selectedId = id; } });

type Page = 'characters' | 'artifacts' | 'loadouts' | 'combinations' | 'team' | 'team-library' | 'timeline' | 'analysis' | 'account' | 'settings' | 'calculator';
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
const navPage = computed(() => visiblePage.value === 'team-library' ? 'team' : visiblePage.value);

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

const targetOpen = ref(false);
function openTarget() { if (!project.value.enemy) axisStore.value!.command(draft => { draft.enemy = defaultEnemy(); }); targetOpen.value = true; }
const fileInput = ref<HTMLInputElement>();
const timelineView = ref<'editor' | 'summary'>('editor');
const isAxisPage = computed(() => page.value === 'timeline');
const needsAxis = computed(() => isAxisPage.value || page.value === 'team');
watch(page, current => {
  if (needsAxis.value || current === 'calculator' || current === 'analysis') window.scrollTo(0, 0);
}, { flush: 'post' });
watch(page, async () => {
  if (!needsAxis.value || axisStore.value) return;
  try {
    axisLoadError.value = '';
    axisStore.value = (await import('../stores/axis-workspace')).useAxisWorkspaceStore(pinia);
  } catch { axisLoadError.value = '轴项目未能加载，请重新打开该页面。'; }
}, { immediate: true });

const activeDomain = computed(() => ['timeline', 'analysis', 'calculator'].includes(visiblePage.value) ? 'project' : visiblePage.value === 'settings' ? 'settings' : 'account');
const titles: Record<Page, string> = {
  characters: '角色', loadouts: '角色配置', artifacts: '圣遗物', combinations: '圣遗物组合', team: '队伍', 'team-library': '队伍',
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

const sortedRecords = computed(() => [...project.value.timeline].sort((a, b) => a.timeMs - b.timeMs || a.order - b.order || a.id.localeCompare(b.id)));
const damageRecords = computed(() => sortedRecords.value.filter(r => r.kind === 'damage'));
const actions = computed(() => sortedRecords.value.filter(r => r.kind === 'action' || r.kind === 'state-change'));
const recordTimes = computed(() => new Map(project.value.timeline.map(record => [record.id, record.timeMs])));
const axisName = computed({
  get: () => project.value.name ?? '',
  set: (name: string) => { project.value.name = name.trim() ? name : undefined; },
});
const axisMenu = ref<HTMLDetailsElement>();
const selected = computed(() => project.value.timeline.find(r => r.id === selectedId.value));
const selectedResult = computed(() => result.value.points.find(p => p.id === selectedId.value));
const presentation = computed(() => getDamagePresentation(project.value, selectedId.value));
const selectedTarget = computed(() => !project.value.objective.damageIds || project.value.objective.damageIds.includes(selectedId.value));
const formatNumber = (value: number | null | undefined) => value === null || value === undefined || !Number.isFinite(value)
  ? '待确认'
  : value.toLocaleString('zh-CN', { useGrouping: false, maximumFractionDigits: 4 });
const damageNumber = (value: number | null | undefined, subtotal?: number) => value == null && subtotal !== undefined ? '已知小计 ' + formatNumber(subtotal) : formatNumber(value);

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
    activeConfiguration.value = undefined;
    if (target === 'timeline') timelineView.value = 'editor';
    page.value = target;
    mobileOpen.value = false;
    if (after) void nextTick(after);
  };
  if (configurationEditor.value && target !== page.value) configurationEditor.value.requestLeave(apply);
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
function openPoint(id: string) {
  selectedId.value = id;
  timelineView.value = 'editor';
  if (page.value !== 'timeline') navigate('timeline');
}
function toggleDamageSelection(id: string, checked: boolean) {
  axisStore.value!.command(draft => setDamageSelected(draft, id, checked));
}
function toggleSelectedTarget(checked: boolean) {
  if (selected.value?.kind === 'damage') toggleDamageSelection(selectedId.value, checked);
}
function closeAxisMenu() {
  if (!axisMenu.value?.open) return;
  axisMenu.value.open = false;
  axisMenu.value.querySelector('summary')?.focus({ preventScroll: true });
}
function newAxis() {
  closeAxisMenu();
  timelineView.value = 'editor';
  axisStore.value!.createProject();
  navigate('team');
}
function removeRecord(id: string) {
  axisStore.value!.command(draft => removeTimelineRecord(draft, id));
  if (selectedId.value === id) selectedId.value = project.value.timeline[0]?.id ?? '';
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
            @click="navigate(item.id === 'team' ? 'team-library' : item.id)"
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
        <TeamLibrary v-if="page === 'team-library'" ref="teamWorkspace" @inspect="inspectTeamConfiguration" />
        <TeamWorkspace v-else-if="page === 'team'" ref="teamWorkspace" @timeline="navigate('timeline')" @account="navigate('characters')" />

        <section v-else-if="axisStore && isAxisPage" :key="page" class="panel library-page axis-page" :aria-label="titles[page]">
          <LibraryCornerOrnaments />
          <header class="library-page-toolbar">
            <input
              v-model="axisName"
              class="axis-name-input"
              aria-label="轴名称"
              name="axis-name"
              autocomplete="off"
              maxlength="160"
              placeholder="未命名轴项目"
            >
            <span class="library-page-status">{{ axisStore.dirty ? '未保存' : '已保存' }}</span>
            <span v-if="axisStore.runState === '计算中'" class="library-page-status" role="status">计算中…</span>
            <span v-else-if="axisStore.runState === '已取消'" class="library-page-status" role="status">计算已取消</span>
            <div class="library-page-actions">
              <button v-if="!narrow" class="ui-action soft" :disabled="!axisStore.canUndo" @click="axisStore.undo()">撤销</button>
              <button v-if="!narrow" class="ui-action soft" :disabled="!axisStore.canRedo" @click="axisStore.redo()">重做</button>
              <button v-if="axisStore.runState === '计算中'" class="ui-action soft" @click="axisStore.cancelRun()">取消计算</button>
              <button class="ui-action soft" :disabled="axisStore.busy" @click="openProject">打开轴</button>
              <button class="ui-action" :disabled="axisStore.busy" @click="axisStore.saveProject()">保存轴</button>
              <details ref="axisMenu" class="axis-menu" @keydown.esc.stop="closeAxisMenu">
                <summary>更多</summary>
                <div class="axis-menu-actions">
                  <template v-if="narrow">
                    <button class="ui-action soft" data-size="md" :disabled="!axisStore.canUndo" @click="closeAxisMenu(); axisStore.undo()">撤销</button>
                    <button class="ui-action soft" data-size="md" :disabled="!axisStore.canRedo" @click="closeAxisMenu(); axisStore.redo()">重做</button>
                  </template>
                  <button class="ui-action soft" data-size="md" :disabled="axisStore.busy" @click="newAxis">新建空轴</button>
                  <button class="ui-action soft" data-size="md" @click="closeAxisMenu(); axisStore.run()">重新计算</button>
                  <button class="ui-action soft" data-size="md" :disabled="!axisStore.recoveryAvailable" @click="closeAxisMenu(); axisStore.recover()">恢复上次编辑</button>
                </div>
              </details>
            </div>
          </header>
          <div class="timeline-view-bar">
            <ChoiceGroup
              joined
              small
              label="时间轴视图"
              tone="hydro"
              :model-value="timelineView"
              :options="[{ value: 'editor', label: '轴编辑' }, { value: 'summary', label: '伤害构成' }]"
              @update:model-value="timelineView = $event as 'editor' | 'summary'"
            />
          </div>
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

          <div v-if="timelineView === 'editor'" class="axis-timeline">
            <section class="timeline-main library-section" aria-label="时间轴记录">
              <div class="library-page-toolbar axis-tools">
                <span class="library-page-status">{{ damageRecords.length }} 个伤害点 / {{ actions.length }} 个动作</span>
                <div class="library-page-actions">
                  <button v-if="!project.candidate.actors.length" class="ui-action soft" data-size="md" @click="navigate('team')">前往队伍</button>
                  <button class="ui-action soft" data-size="md" @click="openTarget">目标条件</button>
                </div>
              </div>
              <WorkbenchDialog v-if="targetOpen && project.enemy" title="目标与计算条件" @close="targetOpen = false">
                <p>以下是手动输入条件，默认值不是游戏观测。请按实际目标核对等级、抗性与减防。</p>
                <div class="candidate-form">
                  <label>目标等级<input v-model.number="project.enemy.level" aria-label="目标等级" type="number" min="1" max="200"></label>
                  <label>减防比例<input v-model.number="project.enemy.defenseReduction" aria-label="减防比例" type="number" min="0" max="1" step="0.01"></label>
                  <label>无视防御比例<input v-model.number="project.enemy.defenseIgnore" aria-label="无视防御比例" type="number" min="0" max="1" step="0.01"></label>
                  <label v-for="element in elements" :key="element">
                    {{ realElementLabel(element) }}抗性
                    <input v-model.number="project.enemy.resistances[element]" :aria-label="`${realElementLabel(element)}抗性`" type="number" step="0.01">
                  </label>
                </div>
                <p>比例 0.1 表示 10%。每个伤害点的暴击和反应在右侧检查面板确认。</p>
              </WorkbenchDialog>
              <TimelineEditor />

              <div class="axis-summary">
                <dl class="axis-totals">
                  <div><dt>全轴总伤害</dt><dd data-testid="workspace-total">{{ damageNumber(result.totalValue, result.knownSubtotal) }}</dd></div>
                  <div><dt>所选目标伤害</dt><dd>{{ damageNumber(result.objectiveValue, result.objectiveKnownSubtotal) }}</dd></div>
                </dl>
                <button class="ui-action soft" data-size="md" @click="timelineView = 'summary'">查看伤害构成</button>
              </div>
              <details v-if="sortedRecords.length" class="shell-record-list">
                <summary>记录列表（{{ sortedRecords.length }}）</summary>
                <div v-for="record in sortedRecords" :key="record.id" class="shell-record-row">
                  <button class="ui-action soft" data-size="md" @click="selectedId = record.id">
                    <span>{{ recordLabel(project, record.id) }} / {{ record.kind === 'damage' ? '伤害' : '动作' }} / {{ record.timeMs }} 毫秒</span>
                  </button>
                  <button
                    class="ui-action soft"
                    data-accent="pyro"
                    data-size="md"
                    :aria-label="`删除记录 ${recordLabel(project, record.id)}`"
                    @click="removeRecord(record.id)"
                  >移除</button>
                </div>
              </details>
            </section>
            <AxisRecordInspector
              :project="project"
              :selected="selected"
              :selected-result="selectedResult"
              :presentation="presentation"
              :selected-target="selectedTarget"
              @toggle-target="toggleSelectedTarget"
              @remove="removeRecord"
            />
          </div>

          <AxisAnalysisView
            v-else
            :project="project"
            :result="result"
            :record-times="recordTimes"
            @navigate-team="navigate('team')"
            @navigate-timeline="timelineView = 'editor'"
            @open-point="openPoint"
            @toggle-damage="toggleDamageSelection"
          />

          <section v-if="result.diagnostics.length" class="library-section shell-diagnostics">
            <h2>条件与诊断</h2>
            <ul aria-label="计算诊断">
              <li v-for="diagnostic in result.diagnostics" :key="`${diagnostic.code}/${diagnostic.path}/${diagnostic.message}`">
                <strong>{{ diagnosticLabel(diagnostic.code) }}</strong>
                <details><summary>技术详情</summary>{{ diagnostic.message }}<code>{{ diagnostic.code }} / {{ diagnostic.path }}</code></details>
              </li>
            </ul>
          </section>
          <details class="axis-technical">
            <summary>项目原始数据</summary>
            <pre>{{ JSON.stringify(project, null, 2) }}</pre>
          </details>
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
  align-items: center;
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
