<script setup lang="ts">
import { ref } from 'vue';
import EditorActions from '../../ui/EditorActions.vue';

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
  <div v-if="detached" class="character-header-tools">
    <button v-if="catalogCharacter" type="button" class="ui-action soft" data-size="md" aria-label="返回角色列表" @click="emit('back')">返回</button>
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
  <div v-else-if="catalogCharacter" class="character-header-tools">
    <button type="button" class="ui-action soft" data-size="md" aria-label="返回角色列表" @click="emit('back')">返回</button>
    <EditorActions
      :dirty="dirty"
      :busy="busy"
      :can-save="formCanSave"
      :save-label="selectOnSave && useCurrent ? '选用当前配置' : '保存'"
      @save="emit('save-catalog')"
      @restore="emit('restore')"
    />
  </div>
  <div v-else class="character-header-tools">
    <div class="equipment-view-tabs" role="group" aria-label="角色资料来源">
      <button
        ref="localViewTab"
        data-view="local"
        :aria-pressed="equipmentView === 'local'"
        :class="{ active: equipmentView === 'local' }"
        @click="emit('update:equipmentView', 'local')"
      >本地</button>
      <button
        v-if="hasShowcase"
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
    <button class="clear-showcase ui-action soft" data-size="md" data-accent="pyro" @click="emit('clear')">删除</button>
  </div>
</template>

<style scoped>
.character-header-tools {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
}
.equipment-view-tabs {
  display: flex;
  flex: none;
  padding: 2px;
  box-sizing: border-box;
  height: var(--control-height-md);
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--neutral-canvas);
}
.equipment-view-tabs button {
  height: 26px;
  min-height: 26px;
  padding: 0 8px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--muted);
  font-size: var(--font-control);
  font-weight: 700;
}
.equipment-view-tabs button.active[data-view=local] {
  background: var(--element-hydro-light);
  color: var(--element-hydro-deep);
  box-shadow: 0 1px 3px #283a3620;
}
.equipment-view-tabs button.active[data-view=showcase] {
  background: var(--element-electro-light);
  color: var(--element-electro-deep);
  box-shadow: 0 1px 3px #283a3620;
}
.equipment-view-tabs button:focus-visible { outline:2px solid var(--element-hydro-deep); outline-offset:1px; }
@media(max-width:400px) { .character-header-tools { gap:5px; } }
</style>
