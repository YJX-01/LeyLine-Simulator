<script setup lang="ts">
import { onMounted, shallowRef, ref } from 'vue';
import '../../../styles/domain-account.css';
import CatalogBrowser from '../../library/CatalogBrowser.vue';
import WorkbenchDialog from '../../ui/WorkbenchDialog.vue';
import { loadAccountGameData } from '../../../domain/account/account-presentation';
import { useErrorToast } from '../../../composables/ui/use-error-toast';

defineProps<{ name: string }>();
const emit = defineEmits<{ select: [name: string] }>();
const characters = shallowRef<{ id: string; name: string; element: string }[]>([]);
const open = ref(false);
const error = ref('');
useErrorToast(() => (open.value ? error.value : ''), { onDismiss: () => { error.value = ''; } });

onMounted(async () => {
  try {
    characters.value = (await loadAccountGameData()).catalog.characters
      .filter(entry => !['aether', 'lumine'].includes(entry.id));
  } catch {
    error.value = '角色目录加载失败，请重新打开。';
  }
});

function clear() {
  emit('select', '');
  open.value = false;
}

function select(id: string) {
  emit('select', characters.value.find(entry => entry.id === id)?.name ?? '');
  open.value = false;
}
</script>

<template>
  <div class="effective-reference">
    <span>参考角色</span>
    <button class="ui-action soft" data-accent="hydro" @click="open = true">{{ name || '选择参考角色' }}</button>
    <WorkbenchDialog v-if="open" center-title title="选择参考角色" @close="open = false">
      <template #header-leading>
        <button class="ui-action soft" data-size="md" data-width="short" aria-label="不选参考角色" @click="clear">
          不选
        </button>
      </template>
      <CatalogBrowser
        :options="characters"
        kind="characters"
        label="参考角色"
        :selected-id="characters.find(character => character.name === name)?.id"
        @select="select"
      />
    </WorkbenchDialog>
  </div>
</template>
