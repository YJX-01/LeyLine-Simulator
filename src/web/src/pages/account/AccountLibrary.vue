<script setup lang="ts">
import { defineAsyncComponent, ref, watch } from 'vue';
import WorkspacePageLayout from '../../components/layout/WorkspacePageLayout.vue';
import CharacterLibraryPanel from '../../components/account/characters/CharacterLibraryPanel.vue';
import ArtifactBrowser from '../../components/account/artifacts/ArtifactBrowser.vue';
import ArtifactForm from '../../components/account/artifacts/ArtifactForm.vue';
import LibraryImportActions from '../../components/library/LibraryImportActions.vue';
import ImportActions from '../../components/ui/ImportActions.vue';
import WorkbenchDialog from '../../components/ui/WorkbenchDialog.vue';
import { useAccountStore } from '../../stores/account/account';
import { useErrorToast } from '../../composables/ui/use-error-toast';
import { useLibraryScroll } from '../../composables/ui/use-library-scroll';
import { loadAccountGameData } from '../../domain/account/account-presentation';
import { localDataErrorLabel } from '../../domain/shared/workbench-labels';
import type { TeamMember } from '../../domain/account/team-members';
import { previewMonaSetRepairs, confirmMonaImport, type MonaImportPreview } from '../../domain/imports/mona-import';

const EnkaImport = defineAsyncComponent(() => import('../../components/account/import/EnkaImport.vue'));
const MonaImport = defineAsyncComponent(() => import('../../components/account/import/MonaImport.vue'));

const props = defineProps<{
  page: 'characters' | 'artifacts';
  pick?: boolean;
  selectedId?: string;
  pickMembers?: readonly TeamMember[];
  pickShowcase?: boolean;
}>();
const emit = defineEmits<{ settings: []; select: [id: string] }>();

const store = useAccountStore();
useLibraryScroll(() => props.page, !props.pick);
useErrorToast(() => store.error, { key: 'account-store-error', format: localDataErrorLabel });

const characterPanel = ref<InstanceType<typeof CharacterLibraryPanel>>();
const inventoryBrowser = ref<InstanceType<typeof ArtifactBrowser>>();
const enkaImport = ref<InstanceType<typeof EnkaImport>>();
const monaImport = ref<InstanceType<typeof MonaImport>>();
const modal = ref<'import' | 'artifact' | 'repair' | 'network' | ''>('');
const repairPreview = ref<MonaImportPreview>();
const checkingSets = ref(false);

watch([() => store.account.id, () => props.page], () => {
  modal.value = '';
});

function requestLeave(action: () => void) {
  const current = characterPanel.value ?? inventoryBrowser.value;
  if (current) current.requestLeave(action);
  else action();
}

function handleCharacterImported(id: string) {
  modal.value = '';
  characterPanel.value?.showImportedCharacter(id);
}

async function inspectSets() {
  if (checkingSets.value) return;
  checkingSets.value = true;
  const owner = store.account;
  try {
    const data = await loadAccountGameData();
    const preview = await previewMonaSetRepairs(owner, data.catalog.sets);
    if (owner !== store.account) return;
    repairPreview.value = preview;
    modal.value = 'repair';
  } catch (cause) {
    store.error = String(cause);
  } finally {
    checkingSets.value = false;
  }
}

function repairSets() {
  if (!repairPreview.value) return;
  try {
    confirmMonaImport(store.account, repairPreview.value, true);
    store.notice = `已补全 ${repairPreview.value.updates.length} 件圣遗物的套装身份，词条和装备归属不变。`;
    modal.value = '';
  } catch (cause) {
    store.error = String(cause);
  }
}

defineExpose({ requestLeave });
</script>

<template>
  <WorkspacePageLayout
    variant="library"
    :bare="Boolean(props.pick)"
    class="account-library"
    :class="{ 'pick-mode': props.pick }"
    :label="page === 'characters' ? '角色' : '圣遗物'"
  >
    <CharacterLibraryPanel
      v-if="page === 'characters'"
      ref="characterPanel"
      :pick="pick"
      :selected-id="selectedId"
      :pick-members="pickMembers"
      :pick-showcase="pickShowcase"
      @select="emit('select', $event)"
      @showcase="modal = 'network'"
    />
    <template v-else>
      <WorkbenchDialog v-if="modal === 'repair' && repairPreview" title="核对已导入套装" @close="modal = ''">
        <p>根据莫娜 7.2.02 核实套装身份，仅补全未经手动修改的物品，不改变词条或穿戴关系。</p>
        <p v-for="update in repairPreview.updates" :key="update.item.id">
          {{ update.item.mona?.sourceSetName }} → {{ update.item.name }}
        </p>
        <p v-for="message in repairPreview.skipped" :key="message">{{ message }}</p>
        <p v-if="!repairPreview.updates.length">没有可以直接补全的物品。</p>
        <button :disabled="!repairPreview.updates.length" @click="repairSets">
          确认补全 {{ repairPreview.updates.length }} 件套装身份
        </button>
      </WorkbenchDialog>
      <ArtifactBrowser ref="inventoryBrowser" @create="modal = 'artifact'">
        <template #actions>
          <LibraryImportActions
            create-label="手动添加圣遗物"
            @mona="modal = 'import'"
            @create="modal = 'artifact'"
          />
          <button
            v-if="store.account.artifacts.some(item => item.mona?.setIdentityPending)"
            class="ui-muted-button"
            :disabled="checkingSets"
            @click="inspectSets"
          >
            核对已导入套装
          </button>
        </template>
      </ArtifactBrowser>
      <WorkbenchDialog
        v-if="modal === 'artifact'"
        class="manual-artifact-dialog"
        title="手动添加圣遗物"
        @close="modal = ''"
      >
        <ArtifactForm @close="modal = ''" />
      </WorkbenchDialog>
    </template>
    <WorkbenchDialog v-if="modal === 'network'" title="从角色展柜导入" sticky-footer @close="modal = ''">
      <EnkaImport ref="enkaImport" @imported="handleCharacterImported" @close="modal = ''" />
      <template #footer>
        <ImportActions
          tone="electro"
          :label="enkaImport?.confirmLabel"
          :ready="enkaImport?.canConfirm"
          :show-confirm="!!enkaImport?.hasPreview"
          :busy="enkaImport?.busy"
          @cancel="modal = ''"
          @confirm="enkaImport?.confirm()"
        />
      </template>
    </WorkbenchDialog>
    <WorkbenchDialog v-if="modal === 'import'" title="导入莫娜圣遗物" sticky-footer @close="modal = ''">
      <MonaImport ref="monaImport" automatic @imported="modal = ''" />
      <template #footer>
        <ImportActions
          tone="hydro"
          :label="monaImport?.confirmLabel"
          :ready="monaImport?.canConfirm"
          :show-confirm="!!monaImport?.hasPreview"
          :busy="monaImport?.busy"
          @cancel="modal = ''"
          @confirm="monaImport?.confirm()"
        />
      </template>
    </WorkbenchDialog>
  </WorkspacePageLayout>
</template>
