<script setup lang="ts">
import { ref } from 'vue';
import LibraryNavIcon from '../entities/account/library/LibraryNavIcon.vue';
import { workspaceNavigationGroups, workspacePageTitles, type WorkspacePage } from './routes';

defineProps<{
  page: WorkspacePage;
  navPage: WorkspacePage;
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

const groups = workspaceNavigationGroups;

const icons: Record<string, string> = {
  calculator: 'M5 3h14v18H5Z M8 6h8v4H8Z M8 13h2 M14 13h2 M8 17h2 M14 17h2',
  timeline: 'M3 6h18 M3 12h18 M3 18h18 M7 3v6 M16 9v6 M10 15v6',
  chart: 'M4 3v18h17 M9 17v-5 M14 17V7 M19 17v-8',
  optimizer: 'M12 3l2.2 6.8L21 12l-6.8 2.2L12 21l-2.2-6.8L3 12l6.8-2.2Z M19 3v4 M17 5h4',
  projection: 'M4 19h16 M5 15l4-4 3 2 7-7 M15 6h4v4',
  reverse: 'M11 4a7 7 0 1 0 4.95 11.95L20 20 M11 8v3l2 2 M8 11h6',
  compendium: 'M3 5h6a3 3 0 0 1 3 3v12a2 2 0 0 0-2-2H3Z M21 5h-6a3 3 0 0 0-3 3v12a2 2 0 0 1 2-2h7Z',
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
    <div v-if="narrow" class="sidebar-top">
      <button
        class="sidebar-control sidebar-toggle"
        data-testid="sidebar-toggle"
        aria-label="关闭导航"
        title="关闭导航"
        :aria-expanded="mobileOpen"
        aria-controls="workspace-navigation"
        @click="emit('toggle-sidebar')"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="icons.collapse" /></svg>
        <span class="nav-label">关闭导航</span>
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
          :aria-label="`导航 ${workspacePageTitles[item.id]}`"
          :data-testid="`workspace-nav-${item.id}`"
          :title="workspacePageTitles[item.id]"
          @click="emit('navigate', item.id)"
        >
          <LibraryNavIcon v-if="group.domain === 'account'" :kind="item.icon" />
          <svg v-else viewBox="0 0 24 24" aria-hidden="true"><path :d="icons[item.icon]" /></svg>
          <span class="nav-label">{{ workspacePageTitles[item.id] }}</span>
        </button>
      </div>
    </div>
    <div class="nav-utilities">
      <button
        class="sidebar-control"
        :class="{ active: page === 'compendium' }"
        :aria-label="`导航 ${workspacePageTitles.compendium}`"
        data-testid="workspace-nav-compendium"
        :title="workspacePageTitles.compendium"
        :aria-current="page === 'compendium' ? 'page' : undefined"
        @click="emit('navigate', 'compendium')"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="icons.compendium" /></svg>
        <span class="nav-label">图鉴</span>
      </button>
      <button
        class="sidebar-control"
        :class="{ active: page === 'account' }"
        :aria-label="`导航 ${workspacePageTitles.account}`"
        data-testid="workspace-nav-account"
        :title="workspacePageTitles.account"
        :aria-current="page === 'account' ? 'page' : undefined"
        @click="emit('navigate', 'account')"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM5 21v-2a7 7 0 0 1 14 0v2" /></svg>
        <span class="nav-label">账号</span>
      </button>
      <button
        class="sidebar-control"
        :class="{ active: page === 'settings' }"
        :aria-label="`导航 ${workspacePageTitles.settings}`"
        data-testid="workspace-nav-settings"
        :title="workspacePageTitles.settings"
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
    data-testid="sidebar-toggle"
    :aria-label="collapsed ? '展开侧栏' : '收起侧栏'"
    :title="collapsed ? '展开侧栏' : '收起侧栏'"
    :aria-expanded="!collapsed"
    aria-controls="workspace-navigation"
    @click="emit('toggle-sidebar')"
  >
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5 7 12l8 7Z" /></svg>
  </button>
</template>
