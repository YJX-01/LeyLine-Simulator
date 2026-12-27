<script setup lang="ts">
import { computed } from 'vue';
import type { ProjectionProgress } from '@leyline/engine';
import UiBanner from '../../shared/ui/UiBanner.vue';
import { computeProgressPercent } from './projection-options';

const props = withDefaults(defineProps<{
  progress: ProjectionProgress | null;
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
  <UiBanner tone="info" variant="status" as="section" :aria-label="label">
    <div class="ui-stack progress-body" data-gap="md">
      <div class="ui-split" data-gap="md">
        <strong role="status">{{ phaseLabel }}</strong>
        <strong class="ui-tabular ui-cluster" data-gap="md">
          <template v-if="variant === 'banner'">
            <span v-if="progress && progress.total > 0">{{ progress.completed }} / {{ progress.total }}</span>
            <span>{{ percent }}%</span>
          </template>
          <template v-else>
            <span>{{ percent }}%</span>
            <span v-if="progress && progress.total > 0">{{ progress.completed }}/{{ progress.total }}</span>
          </template>
        </strong>
      </div>
      <div class="progress-track" role="progressbar" :aria-valuenow="percent" aria-valuemin="0" aria-valuemax="100">
        <i :style="{ width: `${percent}%` }" />
      </div>
    </div>
  </UiBanner>
</template>
