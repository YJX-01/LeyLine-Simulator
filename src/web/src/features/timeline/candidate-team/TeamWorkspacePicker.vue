<script setup lang="ts">
import { onUnmounted, ref } from 'vue';
import type { Build, Project } from '@leyline/schema';
import TeamMemberPicker, { type TeamMemberSource } from '../../../entities/project/teams/TeamMemberPicker.vue';
import { prepareTeamMember, type TeamConfigurationRef } from '../../../entities/account/model/team-members';
import { localDataErrorLabel } from '../../../shared/lib/workbench-labels';
import { useAccountStore } from '../../../entities/account/stores/account';
import { useCharacterLoadoutsStore } from '../../../entities/account/stores/character-loadouts';

type ProjectActor = Project['candidate']['actors'][number];

export interface TeamPickedMember {
  index: number;
  build: Build;
  name: string;
  configuration?: TeamConfigurationRef;
}

const props = defineProps<{
  slotIndex: number;
  occupiedName?: string;
  characterId?: string;
  otherOccupiedCharacterIds: readonly string[];
  otherActors: readonly ProjectActor[];
  draftToken: unknown;
  applyMember: (payload: TeamPickedMember) => Promise<void>;
}>();

const emit = defineEmits<{
  close: [];
  remove: [index: number];
  'busy-change': [busy: boolean];
}>();

const accounts = useAccountStore();
const loadouts = useCharacterLoadoutsStore();

const pickerRef = ref<InstanceType<typeof TeamMemberPicker>>();
const adding = ref(false);
const pickError = ref('');
let active = true;

onUnmounted(() => {
  active = false;
  if (adding.value) emit('busy-change', false);
});

async function selectMember(characterId: string, presetId = '', sourceAtSelection?: TeamMemberSource) {
  if (adding.value) return;
  const draftAtStart = props.draftToken;
  const slotIndex = props.slotIndex;
  const account = accounts.account;
  const preset = presetId
    ? loadouts.loadouts.find(item => item.id === presetId && item.accountId === account.id && item.characterId === characterId)
    : undefined;
  adding.value = true;
  emit('busy-change', true);
  pickError.value = '';
  try {
    if (presetId && !preset) throw new Error('配置已变化，请重新选择。');
    const source = preset?.snapshot ?? account;
    const member = await prepareTeamMember(props.otherActors, account, characterId, source);
    if (!active || props.slotIndex !== slotIndex || pickerRef.value?.currentSource() !== sourceAtSelection) return;
    if (accounts.account !== account || props.draftToken !== draftAtStart || (preset && !loadouts.loadouts.includes(preset))) {
      throw new Error('账号或队伍已变化，请重新选择。');
    }
    await props.applyMember({
      index: slotIndex,
      build: member.build,
      name: member.name,
      configuration: {
        accountId: account.id,
        characterId,
        presetId,
      },
    });
  } catch (cause) {
    if (active && props.slotIndex === slotIndex && pickerRef.value?.currentSource() === sourceAtSelection) {
      pickError.value = cause instanceof Error ? localDataErrorLabel(cause.message) : '队员未能添加，请重试。';
    }
  } finally {
    adding.value = false;
    emit('busy-change', false);
  }
}

async function selectDetachedMember(build: Build, memberName: string) {
  await props.applyMember({
    index: props.slotIndex,
    build,
    name: memberName,
  });
}
</script>

<template>
  <TeamMemberPicker
    ref="pickerRef"
    detached-catalog
    :occupied-name="occupiedName"
    :character-id="characterId"
    :occupied-character-ids="[...otherOccupiedCharacterIds]"
    :error="pickError"
    @select="selectMember"
    @select-detached="selectDetachedMember"
    @remove="emit('remove', slotIndex)"
    @close="emit('close')"
    @clear-error="pickError = ''"
  />
</template>
