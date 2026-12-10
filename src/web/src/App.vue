<script setup lang="ts">
import { defineAsyncComponent, onBeforeUnmount, h } from 'vue';
import CelticTooltip from './components/ui/CelticTooltip.vue';
import ToastViewport from './components/ui/ToastViewport.vue';
import ViewLoadError from './components/ui/ViewLoadError.vue';
function normalizeLocation() {
  if(window.location.hash && window.location.hash!=='#axis') history.replaceState(null,'',window.location.pathname+window.location.search);
}
normalizeLocation();
window.addEventListener('hashchange',normalizeLocation);
onBeforeUnmount(()=>window.removeEventListener('hashchange',normalizeLocation));
const WorkspaceShell=defineAsyncComponent({loader:()=>import('./pages/WorkspaceShell.vue'),errorComponent:ViewLoadError,timeout:15000,loadingComponent:{render:()=>h('main',{role:'status'},'正在加载页面…')}});
</script>
<template><WorkspaceShell /><CelticTooltip /><ToastViewport /></template>
