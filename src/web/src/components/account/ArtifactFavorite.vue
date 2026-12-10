<script setup lang="ts">
import { computed } from 'vue';
import { useArtifactFavoritesStore } from '../../stores/artifact-favorites';
import { useToastStore } from '../../stores/toast';
import FavoriteControl from '../library/FavoriteControl.vue';

const props = defineProps<{ accountId: string; itemId: string }>();
const store = useArtifactFavoritesStore();
const toast = useToastStore();
const level = computed(() => store.level(props.accountId, props.itemId));
function change(value: number) {
  try { store.set(props.accountId, props.itemId, value); }
  catch { toast.show('收藏未保存，请检查本地存储。'); }
}
</script>
<template><span class="artifact-favorite"><FavoriteControl :level="level" label="设置圣遗物收藏" @change="change" /></span></template>
<style scoped>.artifact-favorite { display:flex; align-items:center; gap:8px; }</style>
