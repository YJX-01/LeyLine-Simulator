<script setup lang="ts">
import { ref, watch } from 'vue';
import type { Project } from '@leyline/schema';
import { observedReactionNames, realElementLabel } from '../../domain/shared/workbench-labels';

const props = defineProps<{ project: Project; actor: string; timeMs: number; before?: string }>();
type CrystalElement = NonNullable<Project['timeline'][number]['crystalElement']>;
const crystalElements: CrystalElement[] = ['pyro', 'hydro', 'electro', 'cryo'];
const crystal = ref<CrystalElement | ''>('');
const emit = defineEmits<{ reaction: [actor: string, reaction: keyof typeof observedReactionNames, crystalElement?: CrystalElement] }>();
const owner = ref(props.actor);
const reaction = ref<keyof typeof observedReactionNames>('quicken');
watch(() => props.actor, id => { owner.value = id; });
</script>

<template>
  <div class="reaction-record">
    <label>
      记录队员
      <select v-model="owner">
        <option v-for="m in project.candidate.actors.filter(member => member.build)" :key="m.id" :value="m.id">
          {{ m.name ?? m.id }}
        </option>
      </select>
    </label>
    <label>
      反应
      <select v-model="reaction">
        <option v-for="(label, id) in observedReactionNames" :key="id" :value="id">{{ label }}</option>
      </select>
    </label>
    <label v-if="reaction === 'crystallize'">
      结晶元素
      <select v-model="crystal">
        <option value="">未知</option>
        <option v-for="element in crystalElements" :key="element" :value="element">{{ realElementLabel(element) }}</option>
      </select>
    </label>
    <button
      class="ui-action"
      type="button"
      @click="emit('reaction', owner, reaction, (reaction === 'crystallize' && crystal) || undefined)"
    >
      记录触发
    </button>
  </div>
</template>

<style scoped>
.reaction-record {
  display: flex;
  align-items: end;
  flex-wrap: wrap;
  gap: 10px;
}

.reaction-record > label {
  flex: 1 1 160px;
  min-width: 0;
  display: grid;
  gap: 6px;
}
</style>
