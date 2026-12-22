<script setup lang="ts">
import { computed } from 'vue';
import { useArtifactCombinationsStore } from '../../../stores/library/artifact-combinations';
import { useToastStore } from '../../../stores/workspace/toast';
import FavoriteControl from '../../library/FavoriteControl.vue';

const props = defineProps<{ accountId: string; itemId: string }>();
const store = useArtifactCombinationsStore();
const toast = useToastStore();
const level = computed(() => store.artifactFavoriteLevel(props.accountId, props.itemId));
function change(value: number) {
  try { store.setArtifactFavorite(props.accountId, props.itemId, value); }
  catch { toast.show('收藏未保存，请检查本地存储。'); }
}
</script>
<template><span class="artifact-favorite"><FavoriteControl :level="level" label="设置圣遗物收藏" @change="change" /></span></template>
<style scoped>.artifact-favorite {
  display: flex;
  align-items: center;
  gap: 8px;
}</style>
