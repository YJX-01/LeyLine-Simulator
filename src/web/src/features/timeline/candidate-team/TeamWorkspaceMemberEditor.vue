<script setup lang="ts">
import { defineAsyncComponent, onUnmounted, ref } from 'vue';
import type { Build, StatKey } from '@leyline/schema';
import type { LocalAccount } from '../../../entities/account/model/account';
import {
  hasLocalConfiguration,
  calculatorSnapshotDraft,
  readCalculatorSource,
  resolveSnapshotDraftBuild,
} from '../../../entities/account/model/loadouts';
import type { TeamConfigurationRef } from '../../../entities/account/model/team-members';
import { localDataErrorLabel } from '../../../shared/lib/workbench-labels';
import { useAccountStore } from '../../../entities/account/stores/account';
import { useCharacterLoadoutsStore } from '../../../entities/account/stores/character-loadouts';
import type { TeamPickedMember } from '../../../entities/project/teams/use-team-draft';

const CharacterDetailDialog = defineAsyncComponent(() => import('../../../entities/account/characters/CharacterDetailDialog.vue'));

const props = defineProps<{
  slotIndex: number;
  build: Build;
  configuration?: TeamConfigurationRef;
  effectiveStats: readonly StatKey[];
  draftToken: unknown;
  applyBuild: (payload: TeamPickedMember) => Promise<boolean>;
}>();

const emit = defineEmits<{
  close: [];
  error: [message: string];
}>();

const accounts = useAccountStore();
const loadouts = useCharacterLoadoutsStore();
const dialogRef = ref<InstanceType<typeof CharacterDetailDialog>>();
let active = true;

onUnmounted(() => {
  active = false;
});

function configurationAccount(link: TeamConfigurationRef) {
  if (link.accountId !== accounts.account.id) return undefined;
  return link.presetId
    ? loadouts.loadouts.find(entry =>
        entry.id === link.presetId
        && entry.accountId === link.accountId
        && entry.characterId === link.characterId,
      )?.snapshot
    : accounts.account;
}

const linked = props.configuration;
const linkedAccount = linked ? configurationAccount(linked) : undefined;
const hasLinkedLocal = Boolean(
  linked
  && linkedAccount?.characters.some(item => item.id === linked.characterId && item.build && hasLocalConfiguration(item)),
);
const snapshotDraft = calculatorSnapshotDraft(
  accounts.account,
  props.build,
  hasLinkedLocal ? linked!.characterId : undefined,
);

const session = {
  index: props.slotIndex,
  characterId: snapshotDraft.character.id,
  presetId: hasLinkedLocal && linked!.presetId ? linked!.presetId : undefined,
  snapshot: snapshotDraft.account,
  linked: hasLinkedLocal,
  effectiveStats: props.effectiveStats,
};

async function applyMemberSnapshotDraft(nextDraft: LocalAccount, _stats: readonly StatKey[]) {
  const owner = accounts.account;
  const build = await resolveSnapshotDraftBuild(nextDraft, session.snapshot, session.characterId, owner);
  if (!active || owner !== accounts.account) {
    throw new Error('编辑对象已变化，未保存。');
  }
  const applied = await props.applyBuild({
    index: session.index,
    build,
    name: build.character.identity.name,
  });
  if (applied) emit('close');
}

async function handleMemberSavedLocal(characterId: string, presetId: string) {
  const draftAtStart = props.draftToken;
  const link: TeamConfigurationRef = { accountId: accounts.account.id, characterId, presetId };
  const source = configurationAccount(link);
  if (!source) return;
  try {
    const { character: resolved } = await readCalculatorSource(source, characterId, 'local');
    if (!active || props.draftToken !== draftAtStart || !resolved.build) return;
    await props.applyBuild({
      index: session.index,
      build: resolved.build,
      name: resolved.build.character.identity.name,
      configuration: link,
    });
  } catch (cause) {
    emit('error', cause instanceof Error ? localDataErrorLabel(cause.message) : '角色配装同步失败。');
  }
}

function requestLeave(action: () => void) {
  if (dialogRef.value) {
    dialogRef.value.requestLeave(action);
    return;
  }
  action();
}

defineExpose({ requestLeave });
</script>

<template>
  <CharacterDetailDialog
    ref="dialogRef"
    :key="`${session.index}-${session.characterId}`"
    :character-id="session.characterId"
    :preset-id="session.presetId"
    :detached="{
      account: session.snapshot,
      effectiveStats: session.effectiveStats,
      linked: session.linked,
      apply: applyMemberSnapshotDraft,
    }"
    @close="emit('close')"
    @configuration-saved="handleMemberSavedLocal"
  />
</template>
