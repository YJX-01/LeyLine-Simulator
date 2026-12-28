<script setup lang="ts">
import { onMounted, shallowRef, ref } from 'vue';
import CatalogBrowser from '../library/CatalogBrowser.vue';
import OverlayDialog from '../../../shared/overlays/OverlayDialog.vue';
import { loadAccountGameData } from '../../../shared/lib/catalog-release';
import { useErrorToast } from '../../../shared/overlays/use-error-toast';
import UiButton from '../../../shared/ui/UiButton.vue';

defineProps<{ name: string }>();
const emit = defineEmits<{ select: [name: string] }>();
const characters = shallowRef<{ id: string; name: string; element: string }[]>([]);
const open = ref(false);
const error = ref('');
useErrorToast(() => (open.value ? error.value : ''), { onDismiss: () => { error.value = ''; } });

onMounted(async () => {
  try {
    characters.value = (await loadAccountGameData()).catalog.characters
      .filter(entry => !['aether', 'lumine', 'manekin', 'manekina'].includes(entry.id));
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
  <div class="ui-cluster effective-reference" data-gap="lg">
    <span>参考角色</span>
    <UiButton tone="info" variant="soft" @click="open = true">{{ name || '选择参考角色' }}</UiButton>
    <OverlayDialog v-if="open" center-title title="选择参考角色" @close="open = false">
      <template #header-leading>
        <UiButton tone="primary" variant="soft" size="md" compact-width aria-label="不选参考角色" @click="clear">
          不选
        </UiButton>
      </template>
      <CatalogBrowser
        :options="characters"
        kind="characters"
        label="参考角色"
        :selected-id="characters.find(character => character.name === name)?.id"
        @select="select"
      />
    </OverlayDialog>
  </div>
</template>
