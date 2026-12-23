<script setup lang="ts">
import { defineAsyncComponent, h, onBeforeUnmount } from 'vue';
import CelticTooltip from './components/ui/CelticTooltip.vue';
import ToastViewport from './components/ui/ToastViewport.vue';

function normalizeLocation() {
  if (window.location.hash && window.location.hash !== '#axis') {
    history.replaceState(null, '', window.location.pathname + window.location.search);
  }
}

normalizeLocation();
window.addEventListener('hashchange', normalizeLocation);
onBeforeUnmount(() => window.removeEventListener('hashchange', normalizeLocation));

const ViewLoadError = {
  render: () => h('main', [
    h('h1', '页面未能加载'),
    h('p', { role: 'alert' }, '页面资源加载失败，可能是网络中断或版本已更新。请恢复网络后重新加载页面。'),
    h('button', { type: 'button', onClick: () => window.location.reload() }, '重新加载页面'),
  ]),
};

const WorkspaceShell = defineAsyncComponent({
  loader: () => import('./pages/WorkspaceShell.vue'),
  errorComponent: ViewLoadError,
  timeout: 15000,
  loadingComponent: { render: () => h('main', { role: 'status' }, '正在加载页面…') },
});
</script>
<template>
  <WorkspaceShell />
  <CelticTooltip />
  <ToastViewport />
</template>
