<script setup lang="ts">
import { ref } from 'vue';
import EditorActions from '../../../shared/workbench/EditorActions.vue';
import UiButton from '../../../shared/ui/UiButton.vue';

defineProps<{
  detached?: boolean;
  detachedLinked?: boolean;
  catalogCharacter?: boolean;
  selectOnSave?: boolean;
  useCurrent?: boolean;
  complete?: boolean;
  hasBuild?: boolean;
  hasShowcase?: boolean;
  equipmentView: 'local' | 'showcase';
  dirty: boolean;
  busy: boolean;
  formCanSave: boolean;
}>();

const emit = defineEmits<{
  'update:equipmentView': [view: 'local' | 'showcase'];
  back: [];
  save: [];
  'save-catalog': [];
  'save-as': [];
  restore: [];
  stage: [];
  clear: [];
}>();

const localViewTab = ref<HTMLButtonElement>();

function focusLocalViewTab() {
  localViewTab.value?.focus();
}

defineExpose({ focusLocalViewTab });
</script>

<template>
  <div v-if="detached" class="ui-cluster character-header-tools" data-gap="md">
    <UiButton v-if="catalogCharacter" variant="soft" size="md" aria-label="返回角色列表" @click="emit('back')">返回</UiButton>
    <EditorActions
      :dirty="dirty"
      :busy="busy"
      allow-save-as
      allow-stage
      save-label="保存到本地"
      save-as-label="另存到本地"
      stage-label="暂存"
      :can-save="formCanSave && (!detachedLinked || dirty || !hasBuild)"
      :can-save-as="formCanSave"
      :can-stage="formCanSave && (dirty || !hasBuild || !!catalogCharacter)"
      @save="emit('save')"
      @save-as="emit('save-as')"
      @restore="emit('restore')"
      @stage="emit('stage')"
    />
  </div>
  <div v-else-if="catalogCharacter" class="ui-cluster character-header-tools" data-gap="md">
    <UiButton variant="soft" size="md" aria-label="返回角色列表" @click="emit('back')">返回</UiButton>
    <EditorActions
      :dirty="dirty"
      :busy="busy"
      :can-save="formCanSave"
      :save-label="selectOnSave && useCurrent ? '选用当前配置' : '保存'"
      @save="emit('save-catalog')"
      @restore="emit('restore')"
    />
  </div>
  <div v-else class="ui-cluster character-header-tools" data-gap="md">
    <div class="equipment-view-tabs" role="group" aria-label="角色资料来源">
      <button
        ref="localViewTab"
        type="button"
        data-view="local"
        :aria-pressed="equipmentView === 'local'"
        :class="{ active: equipmentView === 'local' }"
        @click="emit('update:equipmentView', 'local')"
      >本地</button>
      <button
        v-if="hasShowcase"
        type="button"
        data-view="showcase"
        :aria-pressed="equipmentView === 'showcase'"
        :class="{ active: equipmentView === 'showcase' }"
        @click="emit('update:equipmentView', 'showcase')"
      >展柜</button>
    </div>
    <EditorActions
      v-if="equipmentView === 'local'"
      :dirty="dirty"
      :busy="busy"
      :can-save="complete && !hasBuild ? formCanSave : undefined"
      allow-save-as
      @save="emit('save')"
      @save-as="emit('save-as')"
      @restore="emit('restore')"
    />
    <UiButton class="clear-showcase" variant="soft" size="md" tone="danger" @click="emit('clear')">删除</UiButton>
  </div>
</template>
