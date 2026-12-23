<script setup lang="ts">
import { ref } from 'vue';
import type { StatKey } from '@leyline/schema';
import '../../../styles/domain-account.css';
import type { AccountArtifact, AccountSlot, LocalAccount } from '../../../domain/account/account';
import { accountSlotLabels } from '../../../domain/account/account';
import WorkbenchDialog from '../../ui/WorkbenchDialog.vue';
import ArtifactBrowser from './ArtifactBrowser.vue';

defineProps<{
  slot: AccountSlot;
  account: LocalAccount;
  current?: AccountArtifact;
  effectiveStats?: readonly StatKey[];
}>();
const emit = defineEmits<{ close: []; select: [item: AccountArtifact]; remove: [] }>();
const browser = ref<InstanceType<typeof ArtifactBrowser>>();

function close() {
  if (browser.value) browser.value.requestLeave(() => emit('close'));
  else emit('close');
}
</script>

<template>
  <WorkbenchDialog center-title class="artifact-picker-dialog" :title="`选择${accountSlotLabels[slot]}`" @close="close">
    <template #header-leading>
      <button
        v-if="current"
        class="ui-action soft picker-remove"
        data-accent="pyro"
        data-size="md"
        data-width="short"
        @click="emit('remove')"
      >
        卸下
      </button>
    </template>
    <ArtifactBrowser
      ref="browser"
      inline
      pick
      :account="account"
      density="compact"
      :slot="slot"
      :effective-stats="effectiveStats"
      @select="emit('select', $event)"
    />
  </WorkbenchDialog>
</template>
