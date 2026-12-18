<script setup lang="ts">
import { ref } from 'vue';
import LibraryNavIcon from '../library/LibraryNavIcon.vue';

export type WorkspacePage =
  | 'characters'
  | 'artifacts'
  | 'loadouts'
  | 'combinations'
  | 'team'
  | 'timeline'
  | 'calculator'
  | 'analysis'
  | 'optimizer'
  | 'projection'
  | 'reverse'
  | 'account'
  | 'settings';

defineProps<{
  page: WorkspacePage;
  navPage: WorkspacePage;
  titles: Record<WorkspacePage, string>;
  collapsed: boolean;
  narrow: boolean;
  mobileOpen: boolean;
}>();

const emit = defineEmits<{
  navigate: [target: WorkspacePage];
  'toggle-sidebar': [];
  'close-navigation': [];
}>();

const sidebar = ref<HTMLElement>();

const groups: { title: string; domain: string; items: { id: WorkspacePage; icon: string }[] }[] = [
  {
    title: '库',
    domain: 'account',
    items: [
      { id: 'characters', icon: 'person' },
      { id: 'loadouts', icon: 'equipment' },
      { id: 'artifacts', icon: 'diamond' },
      { id: 'combinations', icon: 'pieces' },
      { id: 'team', icon: 'team' },
    ],
  },
  {
    title: '项目',
    domain: 'project',
    items: [
      { id: 'timeline', icon: 'timeline' },
      { id: 'calculator', icon: 'calculator' },
      { id: 'analysis', icon: 'chart' },
      { id: 'optimizer', icon: 'optimizer' },
      { id: 'projection', icon: 'projection' },
      { id: 'reverse', icon: 'reverse' },
    ],
  },
];

const icons: Record<string, string> = {
  calculator: 'M5 3h14v18H5Z M8 6h8v4H8Z M8 13h2 M14 13h2 M8 17h2 M14 17h2',
  timeline: 'M3 6h18 M3 12h18 M3 18h18 M7 3v6 M16 9v6 M10 15v6',
  chart: 'M4 3v18h17 M9 17v-5 M14 17V7 M19 17v-8',
  optimizer: 'M12 3l2.2 6.8L21 12l-6.8 2.2L12 21l-2.2-6.8L3 12l6.8-2.2Z M19 3v4 M17 5h4',
  projection: 'M4 19h16 M5 15l4-4 3 2 7-7 M15 6h4v4',
  reverse: 'M11 4a7 7 0 1 0 4.95 11.95L20 20 M11 8v3l2 2 M8 11h6',
  settings: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8 M9 3h6l1 3 3 1 2 5-2 5-3 1-1 3H9l-1-3-3-1-2-5 2-5 3-1 1-3',
  collapse: 'm14 6-6 6 6 6',
};

function focusFirstNav() {
  sidebar.value?.querySelector<HTMLButtonElement>('[aria-current="page"], .nav-group button')?.focus();
}

defineExpose({ focusFirstNav });
</script>

<template>
  <button v-if="mobileOpen" class="drawer-shade" aria-label="关闭导航遮罩" @click="emit('close-navigation')"></button>
  <nav
    id="workspace-navigation"
    ref="sidebar"
    class="design-sidebar"
    aria-label="工作台功能导航"
    :inert="narrow && !mobileOpen"
    @keydown.esc.prevent="emit('close-navigation')"
  >
    <div class="sidebar-top">
      <button
        class="sidebar-control sidebar-toggle"
        :aria-label="narrow ? '关闭导航' : collapsed ? '展开侧栏' : '收起侧栏'"
        :title="narrow ? '关闭导航' : collapsed ? '展开侧栏' : '收起侧栏'"
        :aria-expanded="narrow ? mobileOpen : !collapsed"
        aria-controls="workspace-navigation"
        @click="emit('toggle-sidebar')"
      >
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
          @click="emit('navigate', item.id)"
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
        @click="emit('navigate', 'account')"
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
        @click="emit('navigate', 'settings')"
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
    @click="emit('toggle-sidebar')"
  >
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5 7 12l8 7Z" /></svg>
  </button>
</template>

<style scoped>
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

.drawer-shade {
  display: none;
}

@media (max-width: 700px) {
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
}
</style>
<style scoped src="../../styles/workspace-fantasy.css"></style>
<style scoped src="../../styles/sidebar.css"></style>
<style scoped src="../../styles/workspace-layout.css"></style>
