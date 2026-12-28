<script setup lang="ts">
import { ref } from 'vue';
import type { StatKey } from '@leyline/schema';
import type { AccountArtifact, AccountSlot, LocalAccount } from '../model/account';
import { accountSlotLabels } from '../model/account';
import WorkbenchDialog from '../../../shared/ui/WorkbenchDialog.vue';
import ArtifactBrowser from './ArtifactBrowser.vue';
import UiButton from '../../../shared/ui/UiButton.vue';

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
      <UiButton
        v-if="current"
        tone="danger"
        variant="soft"
        size="md"
        compact-width
        class="picker-remove"
        @click="emit('remove')"
      >
        卸下
      </UiButton>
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
