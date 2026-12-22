<script setup lang="ts">
import SingleSelectPicker from '../ui/SingleSelectPicker.vue';
import type { TeamActorLocalState, TeamActorOptionInput } from './projection-charts';

defineProps<{
  actors: readonly (TeamActorOptionInput & { state: TeamActorLocalState })[];
  setOptions: readonly { id: string; name: string }[];
  disabled?: boolean;
  label: string;
  labelTitle: string;
}>();

const emit = defineEmits<{
  'toggle-included': [actorId: string, included: boolean];
  'update-set': [actorId: string, setId: string];
}>();

function onCheck(actorId: string, event: Event) {
  emit('toggle-included', actorId, (event.target as HTMLInputElement).checked);
}
</script>

<template>
  <div class="team-actors-block">
    <span class="field-label" :title="labelTitle">{{ label }}</span>
    <div class="team-actors-grid">
      <div
        v-for="actor in actors"
        :key="actor.actorId"
        class="team-actor-card"
        :class="actor.state.included ? 'is-active' : 'is-inactive'"
      >
        <label class="team-actor-check" title="勾选后将该队员计入全队伤害统计与圣遗物分配">
          <input type="checkbox" :checked="actor.state.included" :disabled="disabled" @change="onCheck(actor.actorId, $event)">
          <span class="team-actor-name">{{ actor.actorName }}</span>
        </label>
        <SingleSelectPicker
          :model-value="actor.state.targetSetId"
          :options="[...setOptions]"
          :label="`${actor.actorName} 目标套装`"
          allow-empty
          empty-label="不限套装"
          image-kind="artifacts"
          :disabled="disabled || !actor.state.included || setOptions.length === 0"
          @update:model-value="emit('update-set', actor.actorId, $event)"
          @clear="emit('update-set', actor.actorId, '')"
        />
      </div>
    </div>
  </div>
</template>

<style scoped src="./projection-shared.css"></style>
