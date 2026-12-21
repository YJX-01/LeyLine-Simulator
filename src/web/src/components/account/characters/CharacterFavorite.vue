<script setup lang="ts">
import { computed } from 'vue';
import { useCharacterLoadoutsStore } from '../../../stores/library/character-loadouts';
import { useToastStore } from '../../../stores/workspace/toast';
import FavoriteControl from '../../library/FavoriteControl.vue';

const props = defineProps<{ accountId: string; characterId: string; name: string; presetId?: string }>();
const store = useCharacterLoadoutsStore();
const toast = useToastStore();
const level = computed(() => store.favoriteLevel(props.accountId, props.characterId, props.presetId));
function cycle(value: number) {
  try { store.setFavorite(props.accountId, props.characterId, value, props.presetId); }
  catch { toast.show('收藏未能保存。'); }
}
</script>
<template><div class="character-favorite"><FavoriteControl :level="level" :label="presetId === undefined ? `设置${name}收藏` : '设置配置收藏'" @change="cycle" /></div></template>
<style scoped>.character-favorite { display:flex; align-items:center; }</style>
