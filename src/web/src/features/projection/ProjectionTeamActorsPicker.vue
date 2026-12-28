<script setup lang="ts">
import SingleSelectPicker from '../../shared/workbench/SingleSelectPicker.vue';
import UiCard from '../../shared/ui/UiCard.vue';
import UiField from '../../shared/ui/UiField.vue';
import type { TeamActorLocalState, TeamActorOptionInput } from './projection-options';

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
  <UiField :label="label" :label-title="labelTitle">
    <div class="ui-auto-grid" data-gap="md" style="--grid-min: 240px">
      <UiCard
        v-for="actor in actors"
        :key="actor.actorId"
        surface="raised"
        padding="sm"
        class="team-actor-card"
        :class="{ 'is-inactive': !actor.state.included }"
        :tone="actor.state.included ? 'primary' : undefined"
        :selected="actor.state.included"
      >
        <label class="team-actor-check" title="勾选后将该队员计入全队伤害统计与圣遗物分配">
          <input type="checkbox" :checked="actor.state.included" :disabled="disabled" @change="onCheck(actor.actorId, $event)">
          <span class="ui-truncate">{{ actor.actorName }}</span>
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
      </UiCard>
    </div>
  </UiField>
</template>
