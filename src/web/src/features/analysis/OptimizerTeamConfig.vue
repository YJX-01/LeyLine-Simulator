<script setup lang="ts">
import { computed } from 'vue';
import { inferFixedSetConstraint } from '@leyline/engine';
import type { Build, Project } from '@leyline/schema';
import ChoiceGroup from '../../components/ui/ChoiceGroup.vue';
import {
  countActiveStatConstraints,
  createEmptyStatConstraintInputs,
  formatFixedSetConstraintSummary,
  setOptionLabel,
  statConstraintFields,
  type ConstraintFieldKey,
  type SetChoiceOption,
} from './optimizer-view-model';

const props = defineProps<{
  actors: readonly Project['candidate']['actors'][number][];
  optimizationMode: 'single' | 'team';
  selectedTimelineActorId: string;
  selectedTeamActorIds: readonly string[];
  fixExistingTeamSets: boolean;
  customTeamSet4ByActor: Readonly<Record<string, string>>;
  teamStatInputsByActor: Readonly<Record<string, Record<ConstraintFieldKey, string>>>;
  activeTeamConstraintActorId: string;
  fourPieceSetChoices: readonly SetChoiceOption[];
  setNameMap: ReadonlyMap<string, string>;
}>();

const emit = defineEmits<{
  'update:optimizationMode': [value: 'single' | 'team'];
  'update:selectedTimelineActorId': [value: string];
  'update:fixExistingTeamSets': [value: boolean];
  'update:activeTeamConstraintActorId': [value: string];
  'toggle-team-actor': [actorId: string, checked: boolean];
  'update-team-set4': [actorId: string, value: string];
  'update-team-stat-constraint': [actorId: string, key: ConstraintFieldKey, value: string];
}>();

const optimizationModeOptions = computed(() => [
  { value: 'single', label: '单角色优化' },
  { value: 'team', label: '队伍联合优化', disabled: props.actors.length < 2 },
]);

const timelineActorChoiceOptions = computed(() =>
  props.actors.map(actor => ({
    value: actor.id,
    label: actor.name ?? actor.build?.character.identity.name ?? actor.id,
  })),
);

const teamActorConstraintTabOptions = computed(() =>
  props.actors
    .filter(actor => props.selectedTeamActorIds.includes(actor.id))
    .map(actor => {
      const name = actor.name ?? actor.build?.character.identity.name ?? actor.id;
      const count = countActiveStatConstraints(props.teamStatInputsByActor[actor.id]);
      return {
        value: actor.id,
        label: count > 0 ? `${name}（${count}项）` : name,
      };
    }),
);

const activeTeamConstraintInputs = computed(() =>
  props.teamStatInputsByActor[props.activeTeamConstraintActorId] ?? createEmptyStatConstraintInputs(),
);

function actorFixedSetLabel(build: Build | undefined): string {
  if (!build) return '无配装';
  return formatFixedSetConstraintSummary(inferFixedSetConstraint(build), props.setNameMap);
}

function readInputValue(event: Event): string {
  return (event.target as HTMLInputElement).value;
}

function readSelectValue(event: Event): string {
  return (event.target as HTMLSelectElement).value;
}

function readChecked(event: Event): boolean {
  return (event.target as HTMLInputElement).checked;
}
</script>

<template>
  <section class="ui-panel-section config-block" aria-label="时间轴优化方式">
    <div class="ui-panel-head config-block-head">
      <h3>优化方式</h3>
      <ChoiceGroup
        joined
        small
        tone="anemo"
        label="优化方式"
        :model-value="optimizationMode"
        :options="optimizationModeOptions"
        @update:model-value="emit('update:optimizationMode', $event as 'single' | 'team')"
      />
    </div>

    <div v-if="optimizationMode === 'single'" class="ui-control-row timeline-single-actor-row">
      <span class="field-label">目标优化角色</span>
      <ChoiceGroup
        joined
        small
        tone="hydro"
        label="目标优化角色"
        :model-value="selectedTimelineActorId"
        :options="timelineActorChoiceOptions"
        @update:model-value="emit('update:selectedTimelineActorId', String($event))"
      />
    </div>

    <div v-else class="team-joint-config">
      <div class="ui-control-row team-preset-row">
        <label class="toggle-item" title="推荐：节省算力且保持时间轴套装增益一致">
          <input
            :checked="fixExistingTeamSets"
            type="checkbox"
            @change="emit('update:fixExistingTeamSets', readChecked($event))"
          >
          <span>按现有配队固定 2/4 件套</span>
        </label>
      </div>

      <div class="team-members-grid" role="group" aria-label="参与联合优化的队员">
        <div
          v-for="actor in actors"
          :key="actor.id"
          class="team-member-card"
          :class="{ 'is-checked': selectedTeamActorIds.includes(actor.id) }"
          :data-tone="selectedTeamActorIds.includes(actor.id) ? 'anemo' : undefined"
        >
          <label class="team-member-check">
            <input
              type="checkbox"
              :checked="selectedTeamActorIds.includes(actor.id)"
              :disabled="selectedTeamActorIds.includes(actor.id) && selectedTeamActorIds.length <= 1"
              @change="emit('toggle-team-actor', actor.id, readChecked($event))"
            >
            <strong>{{ actor.name ?? actor.build?.character.identity.name ?? actor.id }}</strong>
          </label>

          <span v-if="fixExistingTeamSets" class="fixed-set-pill">
            {{ actorFixedSetLabel(actor.build) }}
          </span>
          <select
            v-else
            :value="customTeamSet4ByActor[actor.id] ?? '__fixed__'"
            class="ui-control team-set-select"
            :aria-label="`${actor.name ?? actor.id} 套装限定`"
            @change="emit('update-team-set4', actor.id, readSelectValue($event))"
          >
            <option value="__fixed__">保持现有（{{ actorFixedSetLabel(actor.build) }}）</option>
            <option value="__any__">不限套装（散件）</option>
            <option
              v-for="choice in fourPieceSetChoices"
              :key="choice.id"
              :value="choice.id"
            >{{ setOptionLabel(choice) }} 4件套</option>
          </select>
        </div>
      </div>
    </div>
  </section>

  <section
    v-if="optimizationMode === 'team' && teamActorConstraintTabOptions.length"
    class="ui-panel-section config-block"
    aria-label="队员静态面板下限"
  >
    <div class="ui-panel-head config-block-head">
      <h3>静态面板下限（不含临时增益）</h3>
      <ChoiceGroup
        joined
        small
        tone="hydro"
        label="切换配置下限的队员"
        :model-value="activeTeamConstraintActorId"
        :options="teamActorConstraintTabOptions"
        @update:model-value="emit('update:activeTeamConstraintActorId', String($event))"
      />
    </div>

    <div class="stat-constraints-grid">
      <label
        v-for="field in statConstraintFields"
        :key="field.key"
        class="ui-field-group constraint-field"
      >
        <span class="constraint-label">{{ field.label }}</span>
        <span class="constraint-input-box ui-control">
          <input
            :value="activeTeamConstraintInputs[field.key]"
            type="number"
            min="0"
            step="any"
            placeholder="不限"
            autocomplete="off"
            :aria-label="`${field.label}下限`"
            @input="emit('update-team-stat-constraint', activeTeamConstraintActorId, field.key, readInputValue($event))"
          >
          <b v-if="field.unit" class="constraint-unit" aria-hidden="true">{{ field.unit }}</b>
        </span>
      </label>
    </div>
  </section>
</template>
