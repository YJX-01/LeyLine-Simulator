<script setup lang="ts">
import { computed } from 'vue';
import type { ProjectionProgressPayload } from '../../domain/projection/types';
import { computeProgressPercent } from './projection-options';

const props = withDefaults(defineProps<{
  progress: ProjectionProgressPayload | null;
  phaseLabel: string;
  label?: string;
  variant?: 'card' | 'banner';
}>(), {
  label: '推演计算进度',
  variant: 'card',
});

const percent = computed(() => computeProgressPercent(props.progress?.ratio));
</script>

<template>
  <section :class="variant === 'banner' ? 'progress-banner' : 'progress-card'" :aria-label="label">
    <div class="progress-head">
      <span class="progress-phase" role="status">{{ phaseLabel }}</span>
      <strong class="progress-percent">
        <template v-if="variant === 'banner'">
          <span v-if="progress && progress.total > 0" class="progress-count">{{ progress.completed }} / {{ progress.total }} </span>
          {{ percent }}%
        </template>
        <template v-else>
          {{ percent }}%
          <span v-if="progress && progress.total > 0" class="progress-count">{{ progress.completed }}/{{ progress.total }}</span>
        </template>
      </strong>
    </div>
    <div class="progress-track" role="progressbar" :aria-valuenow="percent" aria-valuemin="0" aria-valuemax="100">
      <i :style="{ width: `${percent}%` }" />
    </div>
  </section>
</template>

<style scoped src="./projection-shared.css"></style>
